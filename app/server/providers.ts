/** Real implementations of the evidence-check dependencies (Solana RPC, Supabase, vision models). */
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import type { CheckRecord, Deps, JobMeta, OnchainJob, VisionInput } from "./evidenceCheck.js";
import { CheckError } from "./evidenceCheck.js";
import { fetchJob } from "./jobAccount.js";

/** Must match declare_id! in the program. */
export const PROGRAM_ID = "3FtDNgwtU5EktEUDVgFx9wx1vmse2tLuCXRM3bvcX5Vo";

const env = (k: string) => process.env[k];
const required = (k: string) => {
  const v = env(k);
  if (!v) throw new CheckError(500, `Server is missing ${k}`);
  return v;
};

const toBase64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

/** Retries model calls on overload/rate-limit responses (429, 500, 503) with backoff. */
async function fetchWithRetry(url: string, init: RequestInit, label: string): Promise<Response> {
  const delays = [1500, 4000, 8000];
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, init);
    if (r.ok || ![429, 500, 503].includes(r.status) || attempt >= delays.length) {
      if (!r.ok) {
        const busy = [429, 503].includes(r.status);
        throw new CheckError(
          busy ? 503 : 502,
          busy ? `${label} is busy right now. Try the check again in a minute.` : `${label} error ${r.status}: ${(await r.text()).slice(0, 200)}`
        );
      }
      return r;
    }
    await new Promise((res) => setTimeout(res, delays[attempt]));
  }
}

async function gemini(input: VisionInput, key: string, model: string) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
  const r = await fetchWithRetry(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: input.prompt },
            { inline_data: { mime_type: input.file.mime, data: toBase64(input.file.bytes) } },
          ],
        },
      ],
      generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
    }),
  }, "The AI model");
  const j: any = await r.json();
  return j?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
}

async function anthropic(input: VisionInput, key: string, model: string) {
  const media =
    input.file.mime === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: toBase64(input.file.bytes) } }
      : { type: "image", source: { type: "base64", media_type: input.file.mime, data: toBase64(input.file.bytes) } };
  const r = await fetchWithRetry("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model,
      max_tokens: 800,
      temperature: 0.2,
      messages: [{ role: "user", content: [media, { type: "text", text: input.prompt }] }],
    }),
  }, "The AI model");
  const j: any = await r.json();
  return j?.content?.map((c: any) => c.text ?? "").join("") ?? "";
}

export function realDeps(): Deps {
  const supabase = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false },
  });
  const rpcUrl = env("SOLANA_RPC_URL") || "https://api.devnet.solana.com";

  const geminiKey = env("GEMINI_API_KEY");
  const anthropicKey = env("ANTHROPIC_API_KEY");
  if (!geminiKey && !anthropicKey) throw new CheckError(500, "Server has no GEMINI_API_KEY or ANTHROPIC_API_KEY");
  const modelName = geminiKey
    ? env("GEMINI_MODEL") || "gemini-3.8-flash"
    : env("ANTHROPIC_MODEL") || "claude-haiku-5-5";

  return {
    modelName,

    async loadJob(job): Promise<OnchainJob | null> {
      return fetchJob(rpcUrl, PROGRAM_ID, job);
    },


    async loadMeta(job): Promise<JobMeta | null> {
      const { data } = await supabase.from("job_meta").select("title, site, milestones").eq("job", job).maybeSingle();
      return (data as JobMeta) ?? null;
    },

    async findCached(job, milestone, hash): Promise<CheckRecord | null> {
      const { data } = await supabase
        .from("ai_checks")
        .select("job, milestone, evidence_hash, hash_verified, verdict, confidence, observed_stage, reasons, model")
        .eq("job", job)
        .eq("milestone", milestone)
        .eq("evidence_hash", hash)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return (data as CheckRecord) ?? null;
    },

    async download(path) {
      const { data, error } = await supabase.storage.from("evidence").download(path);
      if (error || !data) throw new CheckError(404, "Evidence file not found in storage");
      const mime = data.type || (path.endsWith(".pdf") ? "application/pdf" : "image/jpeg");
      if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(mime)) throw new CheckError(415, `Unsupported file type ${mime}`);
      return { bytes: new Uint8Array(await data.arrayBuffer()), mime };
    },

    async sha256Hex(bytes) {
      return createHash("sha256").update(bytes).digest("hex");
    },

    async vision(input) {
      return geminiKey
        ? gemini(input, geminiKey, modelName)
        : anthropic(input, anthropicKey!, modelName);
    },

    async save(rec) {
      const { error } = await supabase.from("ai_checks").insert(rec);
      if (error) console.error("ai_checks insert failed", error);
    },
  } as Deps;
}
