// End-to-end test of the "Release payment" Blink against the LIVE stack.
// Sets up a job whose milestones are inspector-approved and client-signed, then pays
// milestone 1 exactly the way a Blink client does: GET the action, POST an account,
// sign the returned transaction, send it. Milestone 2 is left payable for a live demo.
//
// Usage: same env as scripts/live-e2e.ts
import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo, getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { createClient } from "@supabase/supabase-js";
import { createHash } from "crypto";
import * as fs from "fs";
import idl from "../target/idl/milestone_escrow.json";

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`missing ${k}`);
  return v;
};
const pause = (ms = 2500) => new Promise((r) => setTimeout(r, ms));
const tx = (s: string) => `https://explorer.solana.com/tx/${s}?cluster=devnet`;

async function main() {
  const APP = env("APP_URL");
  const connection = new Connection(env("RPC_URL"), "confirmed");
  const wallet = new anchor.Wallet(
    Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(env("ANCHOR_WALLET"), "utf8"))))
  );
  const provider = new anchor.AnchorProvider(connection, wallet, { commitment: "confirmed" });
  const program = new Program(idl as anchor.Idl, provider);
  const supabase = createClient(env("SUPABASE_URL"), env("SUPABASE_KEY"));
  const client = wallet.payer;
  const contractor = Keypair.generate();
  const inspector = Keypair.generate();

  const photo = new Uint8Array(await (await fetch(env("IMAGE_URL"), { headers: { "user-agent": "plumbline-e2e/1.0" } })).arrayBuffer());
  const hash = Array.from(createHash("sha256").update(photo).digest());
  const hashHex = Buffer.from(hash).toString("hex");

  await provider.sendAndConfirm(
    new Transaction().add(
      SystemProgram.transfer({ fromPubkey: client.publicKey, toPubkey: contractor.publicKey, lamports: 0.03 * LAMPORTS_PER_SOL }),
      SystemProgram.transfer({ fromPubkey: client.publicKey, toPubkey: inspector.publicKey, lamports: 0.03 * LAMPORTS_PER_SOL })
    )
  );
  const mint = await createMint(connection, client, client.publicKey, null, 6);
  const clientToken = (await getOrCreateAssociatedTokenAccount(connection, client, mint, client.publicKey)).address;
  await mintTo(connection, client, mint, clientToken, client, 10_000_000);

  const jobId = new BN(Date.now());
  const [job] = PublicKey.findProgramAddressSync(
    [Buffer.from("job"), client.publicKey.toBuffer(), jobId.toArrayLike(Buffer, "le", 8)],
    program.programId
  );
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), job.toBuffer()], program.programId);
  const amounts = [1_200_000, 2_000_000, 1_800_000];
  await program.methods
    .createJob(jobId, contractor.publicKey, inspector.publicKey, amounts.map((a) => new BN(a)), new BN(3600), new BN(Math.floor(Date.now() / 1000) + 30 * 86400))
    .accountsPartial({ client: client.publicKey, mint, job, vault })
    .rpc();
  const meta = await supabase.from("job_meta").insert({
    job: job.toBase58(),
    client: client.publicKey.toBase58(),
    title: "Office block, Yaba",
    site: "Yaba, Lagos",
    milestones: [
      { label: "Ground-floor column & beam reinforcement", boq: "Fix and tie high-yield steel reinforcement for ground-floor columns and beams per bending schedule" },
      { label: "First-floor column & beam reinforcement", boq: "Fix and tie high-yield steel reinforcement for first-floor columns and beams per bending schedule" },
      { label: "Roofing", boq: "Timber trusses, longspan aluminium roofing sheets, fascia boards" },
    ],
  });
  if (meta.error) throw new Error(`job_meta: ${meta.error.message}`);
  await pause();
  await program.methods.fundJob().accountsPartial({ client: client.publicKey, job, vault, clientToken }).rpc();
  console.log("job               ", `${APP}/#/job/${job.toBase58()}`);

  const blinkUrl = `${APP}/api/actions/release?job=${job.toBase58()}`;

  // Make milestone `i` payable: evidence, AI check, inspector approval, client sign-off.
  const makePayable = async (i: number) => {
    const path = `${job.toBase58()}/${i}/${hashHex.slice(0, 16)}.jpg`;
    const up = await supabase.storage.from("evidence").upload(path, photo, { contentType: "image/jpeg", upsert: false });
    if (up.error) throw new Error(`upload: ${up.error.message}`);
    await pause();
    await program.methods.submitMilestone(i, hash, `sb:${path}`).accountsPartial({ contractor: contractor.publicKey, job }).signers([contractor]).rpc();
    await pause(4000);
    const ai: any = await (await fetch(`${APP}/api/check-evidence`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ job: job.toBase58(), index: i }),
    })).json();
    console.log(`milestone ${i + 1} AI    `, ai.verdict, ai.confidence);
    await program.methods.attestMilestone(i, true).accountsPartial({ inspector: inspector.publicKey, job }).signers([inspector]).rpc();
    await pause();
    await program.methods.approveMilestone(i).accountsPartial({ client: client.publicKey, job }).rpc();
    await pause();
  };

  // Before anything is approved the Blink must be disabled.
  const early: any = await (await fetch(blinkUrl)).json();
  console.log("GET (nothing due)  ", early.disabled === true ? "disabled ✓" : "NOT DISABLED ✗", "-", early.error?.message);

  await makePayable(0);
  const get = await fetch(blinkUrl);
  const action: any = await get.json();
  console.log("GET                ", get.status, get.headers.get("x-action-version"), get.headers.get("access-control-allow-origin"));
  console.log("  title            ", action.title);
  console.log("  buttons          ", action.links.actions.map((a: any) => a.label));

  // Pay as a third party (not client/contractor/inspector), like a stranger clicking the Blink.
  const stranger = Keypair.generate();
  await provider.sendAndConfirm(
    new Transaction().add(SystemProgram.transfer({ fromPubkey: client.publicKey, toPubkey: stranger.publicKey, lamports: 0.01 * LAMPORTS_PER_SOL }))
  );
  const post = await fetch(new URL(action.links.actions[0].href, APP), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ account: stranger.publicKey.toBase58() }),
  });
  const res: any = await post.json();
  if (!post.ok) throw new Error(`POST failed: ${JSON.stringify(res)}`);
  const t = Transaction.from(Buffer.from(res.transaction, "base64"));
  t.partialSign(stranger);
  const sig = await connection.sendRawTransaction(t.serialize());
  await connection.confirmTransaction(sig, "confirmed");
  console.log("Blink release      ", tx(sig));
  const bal = Number((await getAccount(connection, getAssociatedTokenAddressSync(mint, contractor.publicKey))).amount) / 1e6;
  console.log("contractor balance ", bal, bal === 1.2 ? "✓" : "✗");

  await makePayable(1);
  console.log("left payable        milestone 2 (for the live demo)");
  console.log("blink              ", blinkUrl);
  console.log("dial.to            ", `https://dial.to/?action=solana-action:${encodeURIComponent(blinkUrl)}&cluster=devnet`);
}

main().catch((e) => {
  console.error("FAILED:", e?.message ?? e);
  process.exit(1);
});
