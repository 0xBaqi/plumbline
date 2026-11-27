/**
 * AI evidence check — the core logic, independent of Vercel/Supabase/Solana so it
 * can be tested with fakes.
 *
 * Flow: read the milestone from the chain -> download the evidence file ->
 * recompute SHA-256 and compare with the on-chain hash -> ask a vision model
 * whether the evidence supports the claimed construction stage -> store report.
 *
 * The result is ADVISORY. It is shown to the inspector and never moves funds.
 */

export type Verdict = "supported" | "unclear" | "mismatch" | "integrity_failed";

export interface OnchainMilestone {
  status: string; // pending | submitted | approved | rejected | released | cancelled
  evidenceHash: string; // hex
  evidenceUri: string;
  amount: number;
}

export interface OnchainJob {
  status: string;
  milestones: OnchainMilestone[];
}

export interface JobMeta {
  title: string;
  site?: string | null;
  milestones: { label: string; boq?: string }[];
}

export interface VisionInput {
  prompt: string;
  file: { bytes: Uint8Array; mime: string };
}

export interface VisionOutput {
  verdict: "supported" | "unclear" | "mismatch";
  confidence: number;
  observed_stage: string;
  reasons: string[];
}

export interface CheckRecord {
  job: string;
  milestone: number;
  evidence_hash: string;
  hash_verified: boolean;
  verdict: Verdict;
  confidence: number | null;
  observed_stage: string | null;
  reasons: string[];
  model: string | null;
  created_at?: string;
}

/** A forced re-run is refused until the last check on the same file is this old. */
export const RERUN_COOLDOWN_MS = 10 * 60 * 1000;
/** Model calls allowed per milestone in any 24 hours (protects the AI quota from spam). */
export const DAILY_RUNS_PER_MILESTONE = 5;

export interface Deps {
  loadJob(job: string): Promise<OnchainJob | null>;
  loadMeta(job: string): Promise<JobMeta | null>;
  findCached(job: string, milestone: number, hash: string): Promise<CheckRecord | null>;
  download(path: string): Promise<{ bytes: Uint8Array; mime: string }>;
  sha256Hex(bytes: Uint8Array): Promise<string>;
  vision(input: VisionInput): Promise<VisionOutput>;
  modelName: string;
  save(rec: CheckRecord): Promise<void>;
  /** How many checks were saved for this milestone since `sinceIso`. */
  countSince?(job: string, milestone: number, sinceIso: string): Promise<number>;
  now?(): number;
}

export class CheckError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_BYTES = 8 * 1024 * 1024;
const CHECKABLE = new Set(["submitted", "approved", "rejected"]);

/** Evidence URIs written by the app look like `sb:<job>/<index>/<hash16>.<ext>`. */
export function evidencePath(uri: string, job: string, index: number): string {
  if (!uri.startsWith("sb:")) throw new CheckError(422, "Evidence isn't stored in the app's evidence bucket");
  const path = uri.slice(3);
  if (!path.startsWith(`${job}/${index}/`) || path.includes("..")) {
    throw new CheckError(422, "Evidence path doesn't belong to this milestone");
  }
  return path;
}

export function buildPrompt(meta: JobMeta | null, index: number, total: number): string {
  const m = meta?.milestones?.[index];
  const label = m?.label || `Milestone ${index + 1}`;
  const plan = (meta?.milestones ?? [])
    .map((x, i) => `${i + 1}. ${x.label}${i === index ? "   <-- being claimed now" : ""}`)
    .join("\n");

  return `You are assisting a registered civil engineer who inspects building sites before a client's
escrowed payment is released to a contractor. You review ONE piece of evidence (a site photo or a
document) submitted by the contractor and judge whether it supports the milestone being claimed.

Project: ${meta?.title ?? "Untitled building project"}
Site: ${meta?.site || "not stated"}
Milestone ${index + 1} of ${total}: "${label}"
Bill of quantities / scope for this milestone: ${m?.boq?.trim() || "not provided"}
${plan ? `Full milestone plan:\n${plan}` : ""}

Typical sequence for a Nigerian building project, for reference: site clearing and setting out ->
foundation excavation -> blinding -> foundation footing (concrete) -> foundation blockwork to DPC ->
hardcore filling and oversite concrete (German floor) -> blockwork to lintel level -> lintel ->
blockwork to wall plate / roof beam -> roofing (trusses, then roof covering) -> plastering, screeding,
doors and windows -> finishes and services.

Judge strictly:
- "supported": the evidence clearly shows the claimed stage is complete (or the scope described is done).
- "mismatch": the evidence shows an EARLIER stage, a different site element, unrelated content, or
  signs it's not genuine site evidence (stock photo, rendering, screenshot of another project).
- "unclear": you can't tell (too dark, too close, partial view, missing scale, document unreadable).
Point out concrete things you can see (e.g. "trench excavated but no concrete poured", "blockwork
stops about 6 courses up, no lintel visible"). You cannot confirm location, dates or quantities from a
photo; say so if relevant. Mention anything the inspector should check in person.

Rules for "observed_stage" and "reasons":
- Describe ONLY what is visible in the evidence. The project title, site and scope above tell you what
  is CLAIMED; never repeat them back as if you saw them. Do not state the building type, number of rooms,
  wall thickness, mix or location unless it is plainly readable in the evidence itself.
- Use correct construction terms, and fall back to a plain description when unsure. Bars projecting from
  blockwork or a footing are starter bars or dowels (not stirrups; stirrups are the links inside a beam
  or column cage).
- When the evidence supports the claim, say which visible features support it; when something required
  by the scope is not visible, say so plainly rather than assuming it.

Respond with ONLY a JSON object:
{"verdict": "supported" | "unclear" | "mismatch",
 "confidence": number between 0 and 1,
 "observed_stage": short description of what stage the evidence actually shows,
 "reasons": [2 to 5 short, specific observations]}`;
}

export function normalizeVision(raw: unknown): VisionOutput {
  let o: any = raw;
  if (typeof raw === "string") {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) throw new CheckError(502, "Model did not return JSON");
    o = JSON.parse(match[0]);
  }
  const verdict = ["supported", "unclear", "mismatch"].includes(o?.verdict) ? o.verdict : "unclear";
  const c = Number(o?.confidence);
  return {
    verdict,
    confidence: Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : 0.5,
    observed_stage: String(o?.observed_stage ?? "").slice(0, 200),
    reasons: (Array.isArray(o?.reasons) ? o.reasons : []).slice(0, 6).map((r: unknown) => String(r).slice(0, 300)),
  };
}

export async function runCheck(
  input: { job: unknown; index: unknown; force?: unknown },
  deps: Deps
): Promise<CheckRecord & { cached: boolean }> {
  const job = String(input.job ?? "");
  const index = Number(input.index);
  if (!BASE58.test(job)) throw new CheckError(400, "Invalid job address");
  if (!Number.isInteger(index) || index < 0 || index > 5) throw new CheckError(400, "Invalid milestone index");

  const onchain = await deps.loadJob(job);
  if (!onchain) throw new CheckError(404, "Job not found on-chain");
  const m = onchain.milestones[index];
  if (!m) throw new CheckError(400, "Milestone index out of range");
  if (!CHECKABLE.has(m.status)) throw new CheckError(409, `Milestone is ${m.status}; nothing to check`);

  const now = deps.now?.() ?? Date.now();
  const cached = await deps.findCached(job, index, m.evidenceHash);
  if (cached) {
    if (!input.force) return { ...cached, cached: true };
    const age = cached.created_at ? now - Date.parse(cached.created_at) : Infinity;
    if (age < RERUN_COOLDOWN_MS) {
      const wait = Math.ceil((RERUN_COOLDOWN_MS - age) / 60000);
      throw new CheckError(429, `This photo was checked moments ago. You can re-run the check in ${wait} min.`);
    }
  }
  if (deps.countSince) {
    const runs = await deps.countSince(job, index, new Date(now - 24 * 3600 * 1000).toISOString());
    if (runs >= DAILY_RUNS_PER_MILESTONE) {
      if (cached) return { ...cached, cached: true };
      throw new CheckError(429, "This milestone reached its daily limit of AI checks. Try again tomorrow.");
    }
  }

  const path = evidencePath(m.evidenceUri, job, index);
  const file = await deps.download(path);
  if (file.bytes.byteLength > MAX_BYTES) throw new CheckError(413, "Evidence file is too large");

  const actual = await deps.sha256Hex(file.bytes);
  const base = { job, milestone: index, evidence_hash: m.evidenceHash, model: null as string | null };

  if (actual !== m.evidenceHash.toLowerCase()) {
    const rec: CheckRecord = {
      ...base,
      hash_verified: false,
      verdict: "integrity_failed",
      confidence: 1,
      observed_stage: null,
      reasons: [
        "The stored file does not match the SHA-256 hash the contractor committed on-chain.",
        "The evidence may have been replaced after submission. Ask for a resubmission.",
      ],
    };
    await deps.save(rec);
    return { ...rec, cached: false };
  }

  const meta = await deps.loadMeta(job);
  const out = normalizeVision(
    await deps.vision({ prompt: buildPrompt(meta, index, onchain.milestones.length), file })
  );
  const rec: CheckRecord = {
    ...base,
    hash_verified: true,
    verdict: out.verdict,
    confidence: out.confidence,
    observed_stage: out.observed_stage,
    reasons: out.reasons,
    model: deps.modelName,
  };
  await deps.save(rec);
  return { ...rec, cached: false };
}
