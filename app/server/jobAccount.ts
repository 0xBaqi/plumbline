/**
 * Minimal reader for the on-chain Job account, with no Solana SDK.
 *
 * The API only needs one account, so it calls the RPC directly and decodes the
 * Borsh layout by hand. This keeps the serverless function small and avoids
 * web3.js's CommonJS/ESM packaging problems on Vercel.
 *
 * Layout (programs/milestone_escrow/src/state.rs):
 *   [8]  discriminator
 *   [32] client  [32] contractor  [32] inspector  [32] mint
 *   u64 job_id  u64 total  u64 released  u64 refunded  i64 review_window  i64 deadline
 *   u8 milestone_count  u8 status  u8 bump  u8 vault_bump
 *   6 x Milestone { u64 amount, u8 status, bool client_approved, [u8;32] hash,
 *                   string uri (u32 len + bytes), i64 submitted_at, i64 attested_at }
 */
import type { OnchainJob } from "./evidenceCheck.js";

export const JOB_DISCRIMINATOR = [75, 124, 80, 203, 161, 180, 202, 80];
const JOB_STATUS = ["created", "active", "completed"];
const MILESTONE_STATUS = ["pending", "submitted", "approved", "rejected", "released", "cancelled"];
const MAX_MILESTONES = 6;

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export interface FullMilestone {
  amount: number;
  status: string;
  clientApproved: boolean;
  evidenceHash: string;
  evidenceUri: string;
  submittedAt: number;
  attestedAt: number;
}

export interface FullJob {
  client: Uint8Array;
  contractor: Uint8Array;
  inspector: Uint8Array;
  mint: Uint8Array;
  jobId: bigint;
  total: number;
  released: number;
  refunded: number;
  reviewWindow: number;
  deadline: number;
  status: string;
  bump: number;
  vaultBump: number;
  milestones: FullMilestone[];
}

/** Decodes every field of the Job account. */
export function decodeJobFull(data: Uint8Array): FullJob {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 0;
  const need = (n: number) => {
    if (o + n > data.length) throw new Error("Job account data is truncated");
  };
  const u8 = () => (need(1), data[o++]);
  const bytes = (n: number) => (need(n), (o += n), data.slice(o - n, o));
  const u64 = () => (need(8), (o += 8), view.getBigUint64(o - 8, true));
  const i64 = () => (need(8), (o += 8), Number(view.getBigInt64(o - 8, true)));

  for (let i = 0; i < 8; i++) {
    if (u8() !== JOB_DISCRIMINATOR[i]) throw new Error("Not a Plumbline job account");
  }
  const client = bytes(32), contractor = bytes(32), inspector = bytes(32), mint = bytes(32);
  const jobId = u64();
  const total = Number(u64()), released = Number(u64()), refunded = Number(u64());
  const reviewWindow = i64(), deadline = i64();
  const count = u8();
  const status = JOB_STATUS[u8()] ?? "unknown";
  const bump = u8(), vaultBump = u8();
  if (count < 1 || count > MAX_MILESTONES) throw new Error("Invalid milestone count");

  const milestones: FullMilestone[] = [];
  for (let i = 0; i < MAX_MILESTONES; i++) {
    const amount = Number(u64());
    const mStatus = MILESTONE_STATUS[u8()] ?? "unknown";
    const clientApproved = u8() === 1;
    const hash = bytes(32);
    need(4);
    const len = view.getUint32(o, true);
    o += 4;
    const uri = new TextDecoder().decode(bytes(len));
    const submittedAt = i64(), attestedAt = i64();
    if (i < count)
      milestones.push({ amount, status: mStatus, clientApproved, evidenceHash: toHex(hash), evidenceUri: uri, submittedAt, attestedAt });
  }
  return { client, contractor, inspector, mint, jobId, total, released, refunded, reviewWindow, deadline, status, bump, vaultBump, milestones };
}

export function decodeJob(data: Uint8Array): OnchainJob {
  const j = decodeJobFull(data);
  return {
    status: j.status,
    milestones: j.milestones.map((m) => ({
      status: m.status,
      evidenceHash: m.evidenceHash,
      evidenceUri: m.evidenceUri,
      amount: m.amount,
    })),
  };
}

/** Fetches and decodes a job via JSON-RPC. Returns null if it doesn't exist or isn't owned by the program. */
export async function fetchJob(rpcUrl: string, programId: string, job: string): Promise<OnchainJob | null> {
  const r = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getAccountInfo",
      params: [job, { encoding: "base64", commitment: "confirmed" }],
    }),
  });
  if (!r.ok) throw new Error(`RPC error ${r.status}`);
  const body: any = await r.json();
  if (body.error) throw new Error(`RPC error: ${body.error.message ?? "unknown"}`);
  const value = body.result?.value;
  if (!value || value.owner !== programId) return null;
  return decodeJob(new Uint8Array(Buffer.from(value.data[0], "base64")));
}
