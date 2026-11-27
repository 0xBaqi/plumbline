// Creates contractor and inspector test keypairs (once) and tops them up with devnet SOL from the client wallet.
import { Connection, Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import fs from "node:fs";
import { loadKey } from "./lib.mjs";

const conn = new Connection("https://api.devnet.solana.com", "confirmed");
const client = loadKey(process.env.CLIENT_KEY || `${process.env.HOME}/.config/solana/id.json`);
fs.mkdirSync("keys", { recursive: true });
for (const role of ["contractor", "inspector"]) {
  const f = `keys/${role}.json`;
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(Array.from(Keypair.generate().secretKey)));
  const kp = loadKey(f);
  const bal = await conn.getBalance(kp.publicKey);
  if (bal < 0.03 * LAMPORTS_PER_SOL) {
    const tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: client.publicKey, toPubkey: kp.publicKey, lamports: 0.06 * LAMPORTS_PER_SOL })
    );
    await sendAndConfirmTransaction(conn, tx, [client]);
  }
  console.log(role, kp.publicKey.toBase58(), (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL, "SOL");
}
console.log("client", client.publicKey.toBase58(), (await conn.getBalance(client.publicKey)) / LAMPORTS_PER_SOL, "SOL");
