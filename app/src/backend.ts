/** Off-chain pieces: evidence storage, job descriptions and AI check reports (Supabase + /api). */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const ANON = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const supabase: SupabaseClient | null = URL && ANON ? createClient(URL, ANON) : null;
export const backendReady = !!supabase;

export interface MilestoneMeta {
  label: string;
  boq?: string;
}
export interface JobMeta {
  title: string;
  site?: string | null;
  milestones: MilestoneMeta[];
}

export interface AiCheck {
  verdict: "supported" | "unclear" | "mismatch" | "integrity_failed";
  hash_verified: boolean;
  confidence: number | null;
  observed_stage: string | null;
  reasons: string[];
  model: string | null;
  evidence_hash: string;
  cached?: boolean;
}

// ---- job descriptions --------------------------------------------------------

const localKey = (job: string) => `escrow-meta:${job}`;

export async function saveMeta(job: string, client: string, meta: JobMeta) {
  try {
    localStorage.setItem(localKey(job), JSON.stringify(meta));
  } catch {
    /* ignore */
  }
  if (!supabase) return;
  const { error } = await supabase.from("job_meta").insert({ job, client, ...meta });
  if (error) console.error("job_meta insert failed", error);
}

/** `client` is checked so a stranger can't pre-register misleading descriptions for a job. */
export async function loadMeta(job: string, client: string): Promise<JobMeta | null> {
  if (supabase) {
    const { data } = await supabase.from("job_meta").select("client, title, site, milestones").eq("job", job).maybeSingle();
    if (data && data.client === client) return data as JobMeta;
  }
  try {
    const raw = localStorage.getItem(localKey(job));
    return raw ? (JSON.parse(raw) as JobMeta) : null;
  } catch {
    return null;
  }
}

// ---- evidence files ----------------------------------------------------------

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};
export const ACCEPTED_EVIDENCE = Object.keys(EXT).join(",");

/** Uploads the file and returns the short URI stored on-chain: `sb:<job>/<index>/<hash16>.<ext>`. */
export async function uploadEvidence(job: string, index: number, file: File, hashHex: string): Promise<string> {
  if (!supabase) throw new Error("Evidence storage isn't configured");
  const ext = EXT[file.type];
  if (!ext) throw new Error("Use a JPG, PNG, WebP or PDF file");
  if (file.size > 8 * 1024 * 1024) throw new Error("File is larger than 8 MB");
  const path = `${job}/${index}/${hashHex.slice(0, 16)}.${ext}`;
  const { error } = await supabase.storage.from("evidence").upload(path, file, { contentType: file.type, upsert: false });
  // Same hash = same file already uploaded (e.g. retrying after a failed transaction).
  if (error && !/exists|duplicate/i.test(error.message)) throw new Error(`Upload failed: ${error.message}`);
  return `sb:${path}`;
}

export function evidenceUrl(uri: string): string | null {
  if (uri.startsWith("sb:") && supabase) {
    return supabase.storage.from("evidence").getPublicUrl(uri.slice(3)).data.publicUrl;
  }
  return /^https?:\/\//.test(uri) ? uri : null;
}

// ---- AI checks ---------------------------------------------------------------

export async function latestCheck(job: string, index: number, hash: string): Promise<AiCheck | null> {
  if (!supabase) return null;
  const { data } = await supabase
    .from("ai_checks")
    .select("verdict, hash_verified, confidence, observed_stage, reasons, model, evidence_hash")
    .eq("job", job)
    .eq("milestone", index)
    .eq("evidence_hash", hash)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as AiCheck) ?? null;
}

export async function runAiCheck(job: string, index: number, force = false): Promise<AiCheck> {
  const r = await fetch("/api/check-evidence", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ job, index, force }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Check failed (${r.status})`);
  return body as AiCheck;
}
