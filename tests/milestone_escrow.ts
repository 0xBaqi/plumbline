import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import { Keypair, PublicKey, LAMPORTS_PER_SOL } from "@solana/web3.js";
import {
  createMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  getAccount,
} from "@solana/spl-token";
import { createHash } from "crypto";
import { expect } from "chai";
import { MilestoneEscrow } from "../target/types/milestone_escrow";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (s: string) => Array.from(createHash("sha256").update(s).digest());

describe("milestone_escrow", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.milestoneEscrow as Program<MilestoneEscrow>;
  const client = (provider.wallet as anchor.Wallet).payer;

  const contractor = Keypair.generate();
  const inspector = Keypair.generate();
  const stranger = Keypair.generate();

  let mint: PublicKey;
  let clientToken: PublicKey;
  let contractorToken: PublicKey;

  const REVIEW_WINDOW = 3; // seconds, short so the auto-release path is testable

  const pdas = (jobId: BN) => {
    const [job] = PublicKey.findProgramAddressSync(
      [Buffer.from("job"), client.publicKey.toBuffer(), jobId.toArrayLike(Buffer, "le", 8)],
      program.programId
    );
    const [vault] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault"), job.toBuffer()],
      program.programId
    );
    return { job, vault };
  };

  const expectErr = async (p: Promise<unknown>, code: string) => {
    try {
      await p;
    } catch (e: any) {
      const got = e?.error?.errorCode?.code ?? e?.message;
      expect(String(got)).to.contain(code);
      return;
    }
    expect.fail(`expected error ${code}`);
  };

  const bal = async (acc: PublicKey) => Number((await getAccount(provider.connection, acc)).amount);

  const createJob = async (jobId: BN, amounts: number[], deadlineSecs = 3600, inspectorKey = inspector.publicKey) => {
    const { job, vault } = pdas(jobId);
    const deadline = new BN(Math.floor(Date.now() / 1000) + deadlineSecs);
    await program.methods
      .createJob(jobId, contractor.publicKey, inspectorKey, amounts.map((a) => new BN(a)), new BN(REVIEW_WINDOW), deadline)
      .accountsPartial({ client: client.publicKey, mint, job, vault })
      .rpc();
    return { job, vault };
  };

  const fund = (job: PublicKey, vault: PublicKey) =>
    program.methods.fundJob().accountsPartial({ client: client.publicKey, job, vault, clientToken }).rpc();

  const submit = (job: PublicKey, i: number, tag: string, signer: Keypair = contractor) =>
    program.methods
      .submitMilestone(i, sha(tag), `ipfs://evidence/${tag}`)
      .accountsPartial({ contractor: signer.publicKey, job })
      .signers([signer])
      .rpc();

  const attest = (job: PublicKey, i: number, approve: boolean, signer: Keypair = inspector) =>
    program.methods
      .attestMilestone(i, approve)
      .accountsPartial({ inspector: signer.publicKey, job })
      .signers([signer])
      .rpc();

  const approve = (job: PublicKey, i: number) =>
    program.methods.approveMilestone(i).accountsPartial({ client: client.publicKey, job }).rpc();

  const release = (job: PublicKey, vault: PublicKey, i: number) =>
    program.methods
      .releaseMilestone(i)
      .accountsPartial({ caller: client.publicKey, job, vault, contractorToken })
      .rpc();

  before(async () => {
    for (const kp of [contractor, inspector, stranger]) {
      const sig = await provider.connection.requestAirdrop(kp.publicKey, 2 * LAMPORTS_PER_SOL);
      await provider.connection.confirmTransaction(sig, "confirmed");
    }
    mint = await createMint(provider.connection, client, client.publicKey, null, 6);
    clientToken = (await getOrCreateAssociatedTokenAccount(provider.connection, client, mint, client.publicKey)).address;
    contractorToken = (
      await getOrCreateAssociatedTokenAccount(provider.connection, client, mint, contractor.publicKey)
    ).address;
    await mintTo(provider.connection, client, mint, clientToken, client, 10_000_000);
  });

  it("rejects a job where one wallet holds two roles", async () => {
    const jobId = new BN(Date.now());
    await expectErr(createJob(jobId, [100], 3600, client.publicKey), "RolesMustBeDistinct");
  });

  const jobId = new BN(Date.now() + 1);
  let job: PublicKey;
  let vault: PublicKey;

  it("creates and funds a 3-milestone job", async () => {
    ({ job, vault } = await createJob(jobId, [1_000_000, 2_000_000, 3_000_000]));
    const state = await program.account.job.fetch(job);
    expect(state.totalAmount.toNumber()).to.equal(6_000_000);
    expect(state.milestoneCount).to.equal(3);

    await fund(job, vault);
    expect(await bal(vault)).to.equal(6_000_000);
    await expectErr(fund(job, vault), "InvalidJobStatus"); // can't fund twice
  });

  it("only the contractor can submit, and only in order", async () => {
    await expectErr(submit(job, 0, "x", stranger), "Unauthorized");
    await expectErr(submit(job, 1, "skip"), "OutOfOrder");
    await submit(job, 0, "foundation-v1");
  });

  it("cannot release before the inspector approves", async () => {
    await expectErr(release(job, vault, 0), "NotInspectorApproved");
  });

  it("only the inspector can attest; rejection lets the contractor resubmit", async () => {
    await expectErr(attest(job, 0, true, stranger), "Unauthorized");
    await attest(job, 0, false);
    await submit(job, 0, "foundation-v2");
    await attest(job, 0, true);
  });

  it("holds funds while the review window is open, pays once the client approves", async () => {
    await expectErr(release(job, vault, 0), "ReviewWindowOpen");
    await approve(job, 0);
    await release(job, vault, 0);
    expect(await bal(contractorToken)).to.equal(1_000_000);
    expect(await bal(vault)).to.equal(5_000_000);
    await expectErr(release(job, vault, 0), "NotInspectorApproved"); // no double pay
  });

  it("auto-releases after the review window without client sign-off", async () => {
    await submit(job, 1, "walls");
    await attest(job, 1, true);
    await expectErr(release(job, vault, 1), "ReviewWindowOpen");
    await sleep((REVIEW_WINDOW + 2) * 1000);
    await release(job, vault, 1);
    expect(await bal(contractorToken)).to.equal(3_000_000);
  });

  it("client cannot reclaim before the deadline", async () => {
    await expectErr(
      program.methods
        .reclaimRemaining()
        .accountsPartial({ client: client.publicKey, job, vault, clientToken })
        .rpc(),
      "DeadlineNotReached"
    );
  });

  it("client reclaims unfinished milestones after the deadline", async () => {
    const id2 = new BN(Date.now() + 2);
    const j2 = await createJob(id2, [400_000, 600_000], 4);
    await fund(j2.job, j2.vault);
    const before = await bal(clientToken);
    await sleep(6000);
    await program.methods
      .reclaimRemaining()
      .accountsPartial({ client: client.publicKey, job: j2.job, vault: j2.vault, clientToken })
      .rpc();
    expect((await bal(clientToken)) - before).to.equal(1_000_000);
    expect(await bal(j2.vault)).to.equal(0);
    const s = await program.account.job.fetch(j2.job);
    expect(JSON.stringify(s.status)).to.contain("completed");

    // Settled: the client closes it and gets both rents back.
    await expectErr(
      program.methods.closeJob().accountsPartial({ client: stranger.publicKey, job: j2.job, vault: j2.vault }).signers([stranger]).rpc(),
      "Unauthorized"
    );
    const lamportsBefore = await provider.connection.getBalance(client.publicKey);
    const rent =
      (await provider.connection.getBalance(j2.job)) + (await provider.connection.getBalance(j2.vault));
    await program.methods.closeJob().accountsPartial({ client: client.publicKey, job: j2.job, vault: j2.vault }).rpc();
    expect(await provider.connection.getAccountInfo(j2.job)).to.equal(null);
    expect(await provider.connection.getAccountInfo(j2.vault)).to.equal(null);
    const gained = (await provider.connection.getBalance(client.publicKey)) - lamportsBefore;
    expect(gained).to.be.greaterThan(rent - 20_000); // minus the tx fee
  });

  it("cannot close a funded job that still holds money", async () => {
    await expectErr(
      program.methods.closeJob().accountsPartial({ client: client.publicKey, job, vault }).rpc(),
      "InvalidJobStatus"
    );
  });

  it("client can cancel a job that was never funded", async () => {
    const id3 = new BN(Date.now() + 3);
    const j3 = await createJob(id3, [250_000]);
    await program.methods.closeJob().accountsPartial({ client: client.publicKey, job: j3.job, vault: j3.vault }).rpc();
    expect(await provider.connection.getAccountInfo(j3.job)).to.equal(null);
  });
});
