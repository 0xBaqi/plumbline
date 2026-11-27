// Runs one full job on devnet against the deployed program.
// Usage: ANCHOR_PROVIDER_URL=https://api.devnet.solana.com ANCHOR_WALLET=~/.config/solana/id.json \
//        npx ts-node scripts/devnet-smoke.ts
import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import { Keypair, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo, getAccount } from "@solana/spl-token";
import { createHash } from "crypto";
import idl from "../target/idl/milestone_escrow.json";

const pause = () => new Promise((r) => setTimeout(r, 2500)); // public RPC rate limits
const ex = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new Program(idl as anchor.Idl, provider);
  const conn = provider.connection;
  const client = (provider.wallet as anchor.Wallet).payer;
  const contractor = Keypair.generate();
  const inspector = Keypair.generate();

  // Fund the two test wallets from the client (devnet faucet is rate-limited).
  await provider.sendAndConfirm(
    new Transaction().add(
      SystemProgram.transfer({ fromPubkey: client.publicKey, toPubkey: contractor.publicKey, lamports: 0.02 * LAMPORTS_PER_SOL }),
      SystemProgram.transfer({ fromPubkey: client.publicKey, toPubkey: inspector.publicKey, lamports: 0.02 * LAMPORTS_PER_SOL })
    )
  );

  const mint = await createMint(conn, client, client.publicKey, null, 6);
  const clientToken = (await getOrCreateAssociatedTokenAccount(conn, client, mint, client.publicKey)).address;
  const contractorToken = (await getOrCreateAssociatedTokenAccount(conn, client, mint, contractor.publicKey)).address;
  await mintTo(conn, client, mint, clientToken, client, 5_000_000);

  const jobId = new BN(Date.now());
  const [job] = PublicKey.findProgramAddressSync(
    [Buffer.from("job"), client.publicKey.toBuffer(), jobId.toArrayLike(Buffer, "le", 8)],
    program.programId
  );
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), job.toBuffer()], program.programId);
  const hash = (s: string) => Array.from(createHash("sha256").update(s).digest());
  const deadline = new BN(Math.floor(Date.now() / 1000) + 86400);

  const log = (step: string, sig: string) => console.log(`${step.padEnd(28)} ${ex(sig)}`);

  await pause(); log("create_job", await program.methods
    .createJob(jobId, contractor.publicKey, inspector.publicKey, [new BN(2_000_000), new BN(3_000_000)], new BN(3600), deadline)
    .accountsPartial({ client: client.publicKey, mint, job, vault }).rpc());
  await pause(); log("fund_job", await program.methods.fundJob().accountsPartial({ client: client.publicKey, job, vault, clientToken }).rpc());
  await pause(); log("submit (v1)", await program.methods.submitMilestone(0, hash("v1"), "sb:smoke/0/v1.jpg")
    .accountsPartial({ contractor: contractor.publicKey, job }).signers([contractor]).rpc());
  await pause(); log("inspector rejects", await program.methods.attestMilestone(0, false)
    .accountsPartial({ inspector: inspector.publicKey, job }).signers([inspector]).rpc());
  await pause(); log("submit (v2)", await program.methods.submitMilestone(0, hash("v2"), "sb:smoke/0/v2.jpg")
    .accountsPartial({ contractor: contractor.publicKey, job }).signers([contractor]).rpc());
  await pause(); log("inspector approves", await program.methods.attestMilestone(0, true)
    .accountsPartial({ inspector: inspector.publicKey, job }).signers([inspector]).rpc());
  await pause(); log("client signs off", await program.methods.approveMilestone(0).accountsPartial({ client: client.publicKey, job }).rpc());
  await pause(); log("release", await program.methods.releaseMilestone(0)
    .accountsPartial({ caller: client.publicKey, job, vault, contractorToken }).rpc());

  const paid = Number((await getAccount(conn, contractorToken)).amount);
  const left = Number((await getAccount(conn, vault)).amount);
  console.log(`\njob ${job.toBase58()}\ncontractor received ${paid / 1e6}, vault holds ${left / 1e6}`);
  if (paid !== 2_000_000 || left !== 3_000_000) throw new Error("unexpected balances");
  console.log("SMOKE TEST PASSED");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
