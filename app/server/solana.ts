/**
 * Just enough Solana to build an unsigned legacy transaction on a Vercel function:
 * base58, program-derived addresses and message compilation. Pure TypeScript plus
 * @noble/curves (for the ed25519 on-curve check), so it avoids web3.js's ESM/CommonJS
 * packaging problems on the serverless runtime.
 */
import { createHash } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

export function b58decode(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error("Invalid base58");
    n = n * 58n + BigInt(i);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n % 256n));
    n /= 256n;
  }
  for (const c of s) {
    if (c !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

/** Decodes and validates a 32-byte public key. */
export function pubkey(s: string): Uint8Array {
  const k = b58decode(s);
  if (k.length !== 32) throw new Error("Invalid public key");
  return k;
}

const sha256 = (...parts: Uint8Array[]) => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
};

function isOnCurve(bytes: Uint8Array): boolean {
  try {
    ed25519.ExtendedPoint.fromHex(bytes);
    return true;
  } catch {
    return false;
  }
}

const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");

/** Like Solana's create_program_address: seeds already include the bump. */
export function createPda(seeds: Uint8Array[], programId: Uint8Array): Uint8Array {
  const key = sha256(...seeds, programId, PDA_MARKER);
  if (isOnCurve(key)) throw new Error("Seeds produce an on-curve address");
  return key;
}

/** Like Solana's find_program_address. */
export function findPda(seeds: Uint8Array[], programId: Uint8Array): Uint8Array {
  for (let bump = 255; bump >= 0; bump--) {
    try {
      return createPda([...seeds, Uint8Array.of(bump)], programId);
    } catch {
      /* try the next bump */
    }
  }
  throw new Error("No valid bump");
}

export const TOKEN_PROGRAM = pubkey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM = pubkey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const SYSTEM_PROGRAM = new Uint8Array(32);

export const associatedTokenAddress = (owner: Uint8Array, mint: Uint8Array) =>
  findPda([owner, TOKEN_PROGRAM, mint], ATA_PROGRAM);

export interface Meta {
  key: Uint8Array;
  signer: boolean;
  writable: boolean;
}
export interface Ix {
  programId: Uint8Array;
  keys: Meta[];
  data: Uint8Array;
}

/** Idempotent "create associated token account" (instruction 1 of the ATA program). */
export function createAtaIdempotent(payer: Uint8Array, ata: Uint8Array, owner: Uint8Array, mint: Uint8Array): Ix {
  return {
    programId: ATA_PROGRAM,
    keys: [
      { key: payer, signer: true, writable: true },
      { key: ata, signer: false, writable: true },
      { key: owner, signer: false, writable: false },
      { key: mint, signer: false, writable: false },
      { key: SYSTEM_PROGRAM, signer: false, writable: false },
      { key: TOKEN_PROGRAM, signer: false, writable: false },
    ],
    data: Uint8Array.of(1),
  };
}

function compactU16(n: number): number[] {
  const out: number[] = [];
  for (;;) {
    let b = n & 0x7f;
    n >>= 7;
    if (n) b |= 0x80;
    out.push(b);
    if (!n) return out;
  }
}

const hex = (k: Uint8Array) => Buffer.from(k).toString("hex");

/**
 * Compiles an unsigned legacy transaction with `feePayer` as the only signer slot
 * (every instruction here is signed only by the fee payer). Returns base64.
 */
export function buildUnsignedTx(feePayer: Uint8Array, instructions: Ix[], recentBlockhash: string): string {
  // Merge account metas: a key is a signer/writable if any use of it is.
  const metas = new Map<string, Meta>();
  const add = (m: Meta) => {
    const k = hex(m.key);
    const prev = metas.get(k);
    metas.set(k, prev ? { key: m.key, signer: prev.signer || m.signer, writable: prev.writable || m.writable } : { ...m });
  };
  add({ key: feePayer, signer: true, writable: true });
  for (const ix of instructions) {
    ix.keys.forEach(add);
    add({ key: ix.programId, signer: false, writable: false });
  }
  const payerHex = hex(feePayer);
  const rest = [...metas.values()].filter((m) => hex(m.key) !== payerHex);
  const rank = (m: Meta) => (m.signer ? (m.writable ? 0 : 1) : m.writable ? 2 : 3);
  const ordered = [metas.get(payerHex)!, ...rest.sort((a, b) => rank(a) - rank(b))];

  const signers = ordered.filter((m) => m.signer);
  if (signers.length !== 1) throw new Error("Only the fee payer may sign these transactions");
  const header = [
    signers.length,
    signers.filter((m) => !m.writable).length,
    ordered.filter((m) => !m.signer && !m.writable).length,
  ];
  const index = new Map(ordered.map((m, i) => [hex(m.key), i]));

  const msg: number[] = [...header, ...compactU16(ordered.length)];
  for (const m of ordered) msg.push(...m.key);
  msg.push(...pubkey(recentBlockhash));
  msg.push(...compactU16(instructions.length));
  for (const ix of instructions) {
    msg.push(index.get(hex(ix.programId))!);
    msg.push(...compactU16(ix.keys.length), ...ix.keys.map((k) => index.get(hex(k.key))!));
    msg.push(...compactU16(ix.data.length), ...ix.data);
  }

  const tx = Uint8Array.from([...compactU16(1), ...new Array(64).fill(0), ...msg]);
  return Buffer.from(tx).toString("base64");
}

export async function rpc<T = any>(url: string, method: string, params: unknown[]): Promise<T> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!r.ok) throw new Error(`RPC error ${r.status}`);
  const body: any = await r.json();
  if (body.error) throw new Error(`RPC error: ${body.error.message ?? "unknown"}`);
  return body.result as T;
}
