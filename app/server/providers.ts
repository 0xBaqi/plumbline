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
  const delays = [1000, 3000];
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try {
      r = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    } catch (err) {
      console.warn(`[ai] ${label} request failed (attempt ${attempt + 1}): ${(err as Error)?.name} ${(err as Error)?.message}`);
      // Treat a hung request like an overload so the caller can fall back.
      if (attempt >= delays.length) throw new CheckError(503, `${label} is busy right now. Try the check again in a minute.`);
      await new Promise((res) => setTimeout(res, delays[attempt]));
      continue;
    }
    if (!r.ok) {
      const body = (await r.clone().text()).replace(/\s+/g, " ").slice(0, 400);
      console.warn(`[ai] ${url.replace(/\?key=.*/, "")} -> ${r.status} (attempt ${attempt + 1}): ${body}`);
    }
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

async function geminiOnce(input: VisionInput, key: string, model: string) {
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

/** Other Flash models this key can use, newest first (asks Google rather than hard-coding names). */
async function fallbackGeminiModels(key: string, exclude: string): Promise<string[]> {
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${key}&pageSize=200`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!r.ok) {
      console.warn(`[ai] listing models failed: ${r.status}`);
      return [];
    }
    const j: any = await r.json();
    return (j.models ?? [])
      .filter((m: any) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
      .map((m: any) => String(m.name).replace(/^models\//, ""))
      .filter((n: string) => /flash/.test(n) && !/(image|tts|audio|live|embed|thinking|preview|exp)/.test(n) && n !== exclude)
      .sort((a: string, b: string) => b.localeCompare(a, undefined, { numeric: true }))
      .slice(0, 2);
  } catch {
    return [];
  }
}

/** Tries the configured model, then up to two other available Flash models if it's overloaded or retired. */
export async function gemini(input: VisionInput, key: string, model: string, used: { model: string }) {
  try {
    return await geminiOnce(input, key, model);
  } catch (e) {
    const retryable = e instanceof CheckError && (e.status === 503 || /error 404/.test(e.message));
    if (!retryable) throw e;
    const alts = await fallbackGeminiModels(key, model);
    console.warn(`[ai] ${model} unavailable (${(e as Error).message}); fallbacks: ${alts.join(", ") || "none"}`);
    for (const alt of alts) {
      try {
        const out = await geminiOnce(input, key, alt);
        used.model = alt;
        return out;
      } catch {
        /* try the next one */
      }
    }
    throw e;
  }
}

/** Any OpenAI-compatible chat endpoint with vision (Groq by default). */
export async function openaiCompatible(input: VisionInput, baseUrl: string, key: string, model: string) {
  if (!input.file.mime.startsWith("image/")) {
    throw new CheckError(415, "The current AI provider can only read photos. Upload the evidence as a JPG, PNG or WebP image.");
  }
  const r = await fetchWithRetry(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 800,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: input.prompt },
            { type: "image_url", image_url: { url: `data:${input.file.mime};base64,${toBase64(input.file.bytes)}` } },
          ],
        },
      ],
    }),
  }, "The AI model");
  const j: any = await r.json();
  return String(j?.choices?.[0]?.message?.content ?? "");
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

  // Provider priority: Groq (free, no card) > any OpenAI-compatible endpoint > Gemini > Anthropic.
  const groqKey = env("GROQ_API_KEY");
  const compatKey = groqKey || env("OPENAI_COMPAT_API_KEY");
  const compatBase = groqKey ? "https://api.groq.com/openai/v1" : env("OPENAI_COMPAT_BASE_URL");
  const geminiKey = env("GEMINI_API_KEY");
  const anthropicKey = env("ANTHROPIC_API_KEY");
  const provider = compatKey && compatBase ? "compat" : geminiKey ? "gemini" : anthropicKey ? "anthropic" : null;
  if (!provider) throw new CheckError(500, "Server has no AI provider key (GROQ_API_KEY, GEMINI_API_KEY or ANTHROPIC_API_KEY)");
  const modelName =
    provider === "compat"
      ? env("GROQ_MODEL") || env("OPENAI_COMPAT_MODEL") || "qwen/qwen3.8-27b"
      : provider === "gemini"
        ? env("GEMINI_MODEL") || "gemini-3.8-flash"
        : env("ANTHROPIC_MODEL") || "claude-haiku-5-5";

  const deps: Deps = {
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
        .select("job, milestone, evidence_hash, hash_verified, verdict, confidence, observed_stage, reasons, model, created_at")
        .eq("job", job)
        .eq("milestone", milestone)
        .eq("evidence_hash", hash)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return (data as CheckRecord) ?? null;
    },

    async countSince(job, milestone, sinceIso) {
      const { count, error } = await supabase
        .from("ai_checks")
        .select("id", { count: "exact", head: true })
        .eq("job", job)
        .eq("milestone", milestone)
        .gte("created_at", sinceIso);
      if (error) throw new Error(`ai_checks count failed: ${error.message}`);
      return count ?? 0;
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
      if (provider === "compat") return openaiCompatible(input, compatBase!, compatKey!, modelName);
      if (provider === "anthropic") return anthropic(input, anthropicKey!, modelName);
      const used = { model: modelName };
      const out = await gemini(input, geminiKey!, modelName, used);
      deps.modelName = used.model; // record which model actually answered
      return out;
    },

    async save(rec) {
      const { error } = await supabase.from("ai_checks").insert(rec);
      if (error) console.error("ai_checks insert failed", error);
    },
  };
  return deps;
}
