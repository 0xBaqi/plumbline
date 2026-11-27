// Solana Action (Blink): "Release payment" for a Plumbline milestone.
//
//   GET  /api/actions/release?job=<address>          -> card with one button per payable milestone
//   POST /api/actions/release?job=<address>&index=N  -> unsigned transaction for the visitor's wallet
//
// Releasing is permissionless in the program: once the inspector has approved a
// milestone and the client signed off (or the review window passed), anyone may
// trigger it, and the money can only go to the contractor recorded on the job.
// That makes it safe to share as a link: whoever clicks pays a transaction fee,
// the contractor gets paid.
import { decodeJobFull, type FullJob } from "../../server/jobAccount.js";
import {
  associatedTokenAddress,
  b58encode,
  buildUnsignedTx,
  createAtaIdempotent,
  createPda,
  pubkey,
  rpc,
  TOKEN_PROGRAM,
  type Ix,
} from "../../server/solana.js";

const PROGRAM_ID = "3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo";
const DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const RELEASE_DISCRIMINATOR = [56, 2, 199, 164, 184, 108, 167, 222];
const DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Action-Version, X-Blockchain-Ids",
  "Access-Control-Expose-Headers": "X-Action-Version, X-Blockchain-Ids",
  "X-Action-Version": "2.4",
  "X-Blockchain-Ids": DEVNET,
  "Content-Type": "application/json",
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: HEADERS });
const fail = (status: number, message: string) => json(status, { message });

const rpcUrl = () => process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
const fmt = (base: number) => (base / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });

async function loadJob(address: string): Promise<FullJob | null> {
  const res: any = await rpc(rpcUrl(), "getAccountInfo", [address, { encoding: "base64", commitment: "confirmed" }]);
  const v = res?.value;
  if (!v || v.owner !== PROGRAM_ID) return null;
  return decodeJobFull(new Uint8Array(Buffer.from(v.data[0], "base64")));
}

async function loadMeta(job: string): Promise<{ title?: string; site?: string; milestones?: { label?: string }[] } | null> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  try {
    const r = await fetch(`${url}/rest/v1/job_meta?job=eq.${job}&select=title,site,milestones`, {
      headers: { apikey: key, authorization: `Bearer ${key}` },
    });
    const rows: any[] = await r.json();
    return rows?.[0] ?? null;
  } catch {
    return null;
  }
}

/** Milestones the program would pay right now. */
function payable(job: FullJob, now: number): number[] {
  if (job.status !== "active") return [];
  return job.milestones
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => m.status === "approved" && (m.clientApproved || now >= m.attestedAt + job.reviewWindow))
    .map(({ i }) => i);
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: HEADERS });
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const job = url.searchParams.get("job") ?? "";
  try {
    pubkey(job);
  } catch {
    return fail(400, "Add ?job=<job address> to the link");
  }
  const [state, meta] = await Promise.all([loadJob(job).catch(() => null), loadMeta(job)]);
  if (!state) return fail(404, "No Plumbline job at this address");

  const unit = b58encode(state.mint) === DEVNET_USDC ? "USDC" : "test USDC";
  const now = Math.floor(Date.now() / 1000);
  const ready = payable(state, now);
  const label = (i: number) => meta?.milestones?.[i]?.label || `Milestone ${i + 1}`;
  const paid = state.milestones.filter((m) => m.status === "released").length;

  const waiting = state.milestones.find((m) => m.status === "approved" && !m.clientApproved);
  let why = "";
  if (state.status !== "active") why = state.status === "completed" ? "Every milestone on this job is settled." : "This job isn't funded yet.";
  else if (waiting) why = `Inspector approved; payout opens ${new Date((waiting.attestedAt + state.reviewWindow) * 1000).toUTCString()} unless the client signs off sooner.`;
  else why = "Nothing is payable yet: no milestone has been approved by the inspector.";

  return json(200, {
    type: "action",
    icon: `${url.origin}/blink.png`,
    title: `Pay the contractor · ${meta?.title || "Plumbline job"}`,
    description:
      `${fmt(state.total - state.released - state.refunded)} of ${fmt(state.total)} ${unit} still in escrow on Solana devnet, ${paid}/${state.milestones.length} milestones paid` +
      `${meta?.site ? ` · ${meta.site}` : ""}. An independent inspector approved this work; releasing sends the money ` +
      `straight to the contractor's wallet. Anyone can trigger it, and nobody can redirect it.`,
    label: "Release",
    ...(ready.length === 0 ? { disabled: true, error: { message: why } } : {}),
    links: {
      actions: (ready.length ? ready : [0]).map((i) => ({
        type: "transaction",
        label: ready.length ? `Release ${label(i)} · ${fmt(state.milestones[i].amount)} ${unit}` : "Nothing to release yet",
        href: `/api/actions/release?job=${job}&index=${i}`,
      })),
    },
  });
}

export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const job = url.searchParams.get("job") ?? "";
  const index = Number(url.searchParams.get("index"));
  let account: Uint8Array, jobKey: Uint8Array;
  try {
    jobKey = pubkey(job);
    const body: any = await request.json();
    account = pubkey(String(body?.account ?? ""));
  } catch {
    return fail(400, "Bad request: need ?job=, ?index= and a JSON body with your account");
  }
  if (!Number.isInteger(index) || index < 0 || index > 5) return fail(400, "Bad milestone index");

  try {
    const state = await loadJob(job);
    if (!state) return fail(404, "No Plumbline job at this address");
    if (!payable(state, Math.floor(Date.now() / 1000)).includes(index))
      return fail(422, "This milestone can't be released yet (or was already paid)");

    const programId = pubkey(PROGRAM_ID);
    const vault = createPda([new TextEncoder().encode("vault"), jobKey, Uint8Array.of(state.vaultBump)], programId);
    const contractorToken = associatedTokenAddress(state.contractor, state.mint);

    const release: Ix = {
      programId,
      keys: [
        { key: account, signer: true, writable: false },
        { key: jobKey, signer: false, writable: true },
        { key: vault, signer: false, writable: true },
        { key: contractorToken, signer: false, writable: true },
        { key: TOKEN_PROGRAM, signer: false, writable: false },
      ],
      data: Uint8Array.from([...RELEASE_DISCRIMINATOR, index]),
    };
    const { value } = await rpc<{ value: { blockhash: string } }>(rpcUrl(), "getLatestBlockhash", [{ commitment: "confirmed" }]);
    const transaction = buildUnsignedTx(
      account,
      [createAtaIdempotent(account, contractorToken, state.contractor, state.mint), release],
      value.blockhash
    );
    return json(200, {
      type: "transaction",
      transaction,
      message: `Released ${fmt(state.milestones[index].amount)} to the contractor. Thanks for settling it.`,
    });
  } catch (e) {
    console.error("[blink]", e);
    return fail(500, "Couldn't build the transaction. Try again.");
  }
}
