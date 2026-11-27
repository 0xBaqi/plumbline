// Full end-to-end run against the LIVE stack: devnet program + Supabase + the deployed AI-check API.
// Does exactly what the website does, step by step.
//
// Usage:
//   ANCHOR_WALLET=~/.config/solana/id.json RPC_URL=<devnet rpc> APP_URL=https://plumbline-0x-baqi.vercel.app \
//   SUPABASE_URL=... SUPABASE_KEY=<publishable key> IMAGE_URL=<photo url> npx ts-node scripts/live-e2e.ts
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
  console.log(`photo ${photo.length} bytes, sha256 ${hashHex.slice(0, 16)}…`);

  await provider.sendAndConfirm(
    new Transaction().add(
      SystemProgram.transfer({ fromPubkey: client.publicKey, toPubkey: contractor.publicKey, lamports: 0.03 * LAMPORTS_PER_SOL }),
      SystemProgram.transfer({ fromPubkey: client.publicKey, toPubkey: inspector.publicKey, lamports: 0.03 * LAMPORTS_PER_SOL })
    )
  );
  const mint = await createMint(connection, client, client.publicKey, null, 6);
  const clientToken = (await getOrCreateAssociatedTokenAccount(connection, client, mint, client.publicKey)).address;
  await mintTo(connection, client, mint, clientToken, client, 10_000_000);

  const cases = [
    {
      name: "A (should be supported)",
      title: "Duplex, Lekki Phase 2",
      label: "First-floor column & beam reinforcement",
      boq: "Fix and tie high-yield steel reinforcement for first-floor columns and beams per bending schedule, ready for formwork and concrete pour",
      payout: true,
      extra: [
        { label: "First-floor slab casting", boq: "Formwork, slab reinforcement and 150mm grade C25 concrete slab cast and cured" },
        { label: "Roofing", boq: "Timber trusses, longspan aluminium roofing sheets, fascia boards" },
      ],
      amounts: [1_500_000, 2_500_000, 2_000_000],
    },
    {
      name: "B (should be mismatch)",
      title: "Bungalow, Ikorodu",
      label: "Roofing",
      boq: "Timber roof trusses erected and longspan aluminium roofing sheets fixed, fascia boards installed",
      payout: false,
      extra: [] as { label: string; boq: string }[],
      amounts: [1_000_000],
    },
  ];

  for (const c of cases) {
    console.log(`\n=== Job ${c.name}: "${c.label}" ===`);
    const jobId = new BN(Date.now());
    const [job] = PublicKey.findProgramAddressSync(
      [Buffer.from("job"), client.publicKey.toBuffer(), jobId.toArrayLike(Buffer, "le", 8)],
      program.programId
    );
    const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), job.toBuffer()], program.programId);

    const sigCreate = await program.methods
      .createJob(jobId, contractor.publicKey, inspector.publicKey, c.amounts.map((a) => new BN(a)), new BN(3600), new BN(Math.floor(Date.now() / 1000) + 30 * 86400))
      .accountsPartial({ client: client.publicKey, mint, job, vault })
      .rpc();
    console.log("create_job        ", tx(sigCreate));

    const meta = await supabase.from("job_meta").insert({
      job: job.toBase58(),
      client: client.publicKey.toBase58(),
      title: c.title,
      site: "Lagos",
      milestones: [{ label: c.label, boq: c.boq }, ...c.extra],
    });
    if (meta.error) throw new Error(`job_meta: ${meta.error.message}`);

    await pause();
    console.log("fund_job          ", tx(await program.methods.fundJob().accountsPartial({ client: client.publicKey, job, vault, clientToken }).rpc()));

    const path = `${job.toBase58()}/0/${hashHex.slice(0, 16)}.jpg`;
    const up = await supabase.storage.from("evidence").upload(path, photo, { contentType: "image/jpeg", upsert: false });
    if (up.error) throw new Error(`upload: ${up.error.message}`);
    console.log("evidence uploaded  sb:" + path);

    await pause();
    console.log("submit_milestone  ", tx(await program.methods.submitMilestone(0, hash, `sb:${path}`)
      .accountsPartial({ contractor: contractor.publicKey, job }).signers([contractor]).rpc()));

    await pause(4000);
    const t0 = Date.now();
    const res = await fetch(`${env("APP_URL")}/api/check-evidence`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ job: job.toBase58(), index: 0 }),
    });
    const report: any = await res.json();
    console.log(`AI check [${res.status}, ${((Date.now() - t0) / 1000).toFixed(1)}s]:`, JSON.stringify(report, null, 2));
    if (!res.ok) throw new Error("AI check failed");

    const stored = await supabase.from("ai_checks").select("verdict, hash_verified").eq("job", job.toBase58());
    console.log("ai_checks row     ", JSON.stringify(stored.data));

    if (c.payout) {
      await pause();
      console.log("inspector approves", tx(await program.methods.attestMilestone(0, true)
        .accountsPartial({ inspector: inspector.publicKey, job }).signers([inspector]).rpc()));
      await pause();
      console.log("client signs off  ", tx(await program.methods.approveMilestone(0).accountsPartial({ client: client.publicKey, job }).rpc()));
      await pause();
      const contractorToken = getAssociatedTokenAddressSync(mint, contractor.publicKey);
      const { createAssociatedTokenAccountIdempotentInstruction } = await import("@solana/spl-token");
      console.log("release           ", tx(await program.methods.releaseMilestone(0)
        .accountsPartial({ caller: client.publicKey, job, vault, contractorToken })
        .preInstructions([createAssociatedTokenAccountIdempotentInstruction(client.publicKey, contractorToken, contractor.publicKey, mint)])
        .rpc()));
      await pause();
      console.log("contractor balance", Number((await getAccount(connection, contractorToken)).amount) / 1e6, "USDC-test");
    }
    console.log("job page          ", `${env("APP_URL")}/#/job/${job.toBase58()}`);
  }
}

main().catch((e) => {
  console.error("FAILED:", e?.message ?? e);
  process.exit(1);
});
