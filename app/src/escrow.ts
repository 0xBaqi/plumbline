import { AnchorProvider, BN, Program, type Idl } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import idlJson from "./idl.json";

export const IDL = idlJson as Idl;
export const PROGRAM_ID = new PublicKey(idlJson.address);
/** Circle's devnet USDC. Any 6-decimal SPL mint works for testing. */
export const DEVNET_USDC = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
export const DECIMALS = 6;

export type MilestoneStatus = "pending" | "submitted" | "approved" | "rejected" | "released" | "cancelled";
export type JobStatus = "created" | "active" | "completed";
export type Role = "client" | "contractor" | "inspector";

export interface Milestone {
  index: number;
  amount: number; // base units
  status: MilestoneStatus;
  clientApproved: boolean;
  evidenceHash: string; // hex
  evidenceUri: string;
  submittedAt: number;
  attestedAt: number;
}

export interface Job {
  address: PublicKey;
  client: PublicKey;
  contractor: PublicKey;
  inspector: PublicKey;
  mint: PublicKey;
  jobId: BN;
  totalAmount: number;
  releasedAmount: number;
  refundedAmount: number;
  reviewWindow: number;
  deadline: number;
  status: JobStatus;
  milestones: Milestone[];
}

const enumKey = (e: Record<string, unknown>) => Object.keys(e)[0] as any;
const hex = (b: number[]) => b.map((x) => x.toString(16).padStart(2, "0")).join("");

export function getProgram(provider: AnchorProvider) {
  return new Program(IDL, provider);
}

export function jobPda(client: PublicKey, jobId: BN) {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("job"), client.toBuffer(), jobId.toArrayLike(Buffer, "le", 8)],
    PROGRAM_ID
  )[0];
}

export function vaultPda(job: PublicKey) {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode("vault"), job.toBuffer()], PROGRAM_ID)[0];
}

function parseJob(address: PublicKey, a: any): Job {
  const count: number = a.milestoneCount;
  return {
    address,
    client: a.client,
    contractor: a.contractor,
    inspector: a.inspector,
    mint: a.mint,
    jobId: a.jobId,
    totalAmount: a.totalAmount.toNumber(),
    releasedAmount: a.releasedAmount.toNumber(),
    refundedAmount: a.refundedAmount.toNumber(),
    reviewWindow: a.reviewWindow.toNumber(),
    deadline: a.deadline.toNumber(),
    status: enumKey(a.status),
    milestones: a.milestones.slice(0, count).map((m: any, index: number) => ({
      index,
      amount: m.amount.toNumber(),
      status: enumKey(m.status),
      clientApproved: m.clientApproved,
      evidenceHash: hex(m.evidenceHash),
      evidenceUri: m.evidenceUri,
      submittedAt: m.submittedAt.toNumber(),
      attestedAt: m.attestedAt.toNumber(),
    })),
  };
}

export async function fetchJob(program: Program, address: PublicKey): Promise<Job> {
  const a = await (program.account as any).job.fetch(address);
  return parseJob(address, a);
}

/** Jobs where the wallet holds any role. Offsets: 8 discriminator, then client/contractor/inspector pubkeys. */
export async function fetchMyJobs(program: Program, wallet: PublicKey): Promise<Job[]> {
  const offsets = [8, 40, 72];
  const results = await Promise.all(
    offsets.map((offset) =>
      (program.account as any).job.all([{ memcmp: { offset, bytes: wallet.toBase58() } }])
    )
  );
  const seen = new Map<string, Job>();
  results.flat().forEach((r: any) => seen.set(r.publicKey.toBase58(), parseJob(r.publicKey, r.account)));
  return [...seen.values()].sort((a, b) => b.jobId.cmp(a.jobId));
}

export function rolesOf(job: Job, wallet?: PublicKey | null): Role[] {
  if (!wallet) return [];
  const r: Role[] = [];
  if (job.client.equals(wallet)) r.push("client");
  if (job.contractor.equals(wallet)) r.push("contractor");
  if (job.inspector.equals(wallet)) r.push("inspector");
  return r;
}

export async function sha256File(file: File): Promise<number[]> {
  const buf = await file.arrayBuffer();
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", buf)));
}

export const toBase = (usdc: string | number) => Math.round(Number(usdc) * 10 ** DECIMALS);
export const fromBase = (n: number) =>
  (n / 10 ** DECIMALS).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---- instructions ---------------------------------------------------------

export async function createJob(
  program: Program,
  client: PublicKey,
  args: {
    contractor: PublicKey;
    inspector: PublicKey;
    mint: PublicKey;
    amounts: number[];
    reviewWindowSecs: number;
    deadline: number;
  }
) {
  const jobId = new BN(Date.now());
  const job = jobPda(client, jobId);
  const vault = vaultPda(job);
  const sig = await program.methods
    .createJob(
      jobId,
      args.contractor,
      args.inspector,
      args.amounts.map((a) => new BN(a)),
      new BN(args.reviewWindowSecs),
      new BN(args.deadline)
    )
    .accountsPartial({
      client,
      mint: args.mint,
      job,
      vault,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  return { sig, job };
}

export function fundJob(program: Program, job: Job) {
  const clientToken = getAssociatedTokenAddressSync(job.mint, job.client);
  return program.methods
    .fundJob()
    .accountsPartial({ client: job.client, job: job.address, vault: vaultPda(job.address), clientToken, tokenProgram: TOKEN_PROGRAM_ID })
    .rpc();
}

export function submitMilestone(program: Program, job: Job, index: number, hash: number[], uri: string) {
  return program.methods
    .submitMilestone(index, hash, uri)
    .accountsPartial({ contractor: job.contractor, job: job.address })
    .rpc();
}

export function attestMilestone(program: Program, job: Job, index: number, approve: boolean) {
  return program.methods
    .attestMilestone(index, approve)
    .accountsPartial({ inspector: job.inspector, job: job.address })
    .rpc();
}

export function approveMilestone(program: Program, job: Job, index: number) {
  return program.methods
    .approveMilestone(index)
    .accountsPartial({ client: job.client, job: job.address })
    .rpc();
}

/** Permissionless. Creates the contractor's USDC account first if it doesn't exist yet. */
export function releaseMilestone(program: Program, caller: PublicKey, job: Job, index: number) {
  const contractorToken = getAssociatedTokenAddressSync(job.mint, job.contractor);
  const pre: TransactionInstruction[] = [
    createAssociatedTokenAccountIdempotentInstruction(caller, contractorToken, job.contractor, job.mint),
  ];
  return program.methods
    .releaseMilestone(index)
    .accountsPartial({ caller, job: job.address, vault: vaultPda(job.address), contractorToken, tokenProgram: TOKEN_PROGRAM_ID })
    .preInstructions(pre)
    .rpc();
}

export function reclaimRemaining(program: Program, job: Job) {
  const clientToken = getAssociatedTokenAddressSync(job.mint, job.client);
  return program.methods
    .reclaimRemaining()
    .accountsPartial({ client: job.client, job: job.address, vault: vaultPda(job.address), clientToken, tokenProgram: TOKEN_PROGRAM_ID })
    .rpc();
}

/** Close a never-funded or fully settled job; its rent goes back to the client. */
export function closeJob(program: Program, job: Job) {
  return program.methods
    .closeJob()
    .accountsPartial({ client: job.client, job: job.address, vault: vaultPda(job.address), tokenProgram: TOKEN_PROGRAM_ID })
    .rpc();
}

/** True when fetch failed because the account no longer exists (closed). */
export const isMissingAccount = (e: any) => /Account does not exist|has no data/i.test(String(e?.message ?? e));

/** Turns Anchor/wallet errors into one readable line. */
export function errMsg(e: any): string {
  const anchorMsg = e?.error?.errorMessage;
  if (anchorMsg) return anchorMsg;
  const logs: string[] | undefined = e?.logs ?? e?.transactionLogs;
  const line = logs?.find((l) => l.includes("Error Message:"));
  if (line) return line.split("Error Message:")[1].trim();
  const raw = String(e?.message ?? e);
  // Common devnet setup problems, in words a first-time tester can act on.
  if (/no record of a prior credit/i.test(raw))
    return "This wallet has no devnet SOL to pay the network fee. Get some free at faucet.solana.com (choose Devnet), then try again.";
  if (/insufficient funds/i.test(raw) || logs?.some((l) => /insufficient funds/i.test(l)))
    return "Not enough devnet USDC in this wallet. Get some free at faucet.circle.com (Solana Devnet), then try again.";
  if (/user rejected|rejected the request/i.test(raw)) return "You cancelled the transaction in your wallet.";
  return raw;
}

/** Display unit: real devnet USDC, or a stand-in test token minted for automated runs. */
export const unit = (j: { mint: PublicKey }) => (j.mint.equals(DEVNET_USDC) ? "USDC" : "test USDC");
