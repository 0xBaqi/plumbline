/** Real implementations of the evidence-check dependencies (Solana, Supabase, vision models). */
import * as anchorNs from "@coral-xyz/anchor";
import type { Idl } from "@coral-xyz/anchor";
// Anchor ships CommonJS; under Node ESM its named exports live on `default`.
const { Program } = ((anchorNs as any).default ?? anchorNs) as typeof anchorNs;
import { Connection, PublicKey } from "@solana/web3.js";
import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
// Plain JSON imports crash under Node ESM on Vercel; require() is portable and traced by the bundler.
const idl = createRequire(import.meta.url)("../src/idl.json");
import type { CheckRecord, Deps, JobMeta, OnchainJob, VisionInput } from "./evidenceCheck.js";
import { CheckError } from "./evidenceCheck.js";

const env = (k: string) => process.env[k];
const required = (k: string) => {
  const v = env(k);
  if (!v) throw new CheckError(500, `Server is missing ${k}`);
  return v;
};

const toBase64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

async function gemini(input: VisionInput, key: string, model: string) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
  const r = await fetch(url, {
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
  });
  if (!r.ok) throw new CheckError(502, `Gemini error ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j: any = await r.json();
  return j?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
}

async function anthropic(input: VisionInput, key: string, model: string) {
  const media =
    input.file.mime === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: toBase64(input.file.bytes) } }
      : { type: "image", source: { type: "base64", media_type: input.file.mime, data: toBase64(input.file.bytes) } };
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model,
      max_tokens: 800,
      temperature: 0.2,
      messages: [{ role: "user", content: [media, { type: "text", text: input.prompt }] }],
    }),
  });
  if (!r.ok) throw new CheckError(502, `Anthropic error ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j: any = await r.json();
  return j?.content?.map((c: any) => c.text ?? "").join("") ?? "";
}

/** Maps a decoded (camelCase) Job account to what the check needs. */
export function jobFromAccount(a: any): OnchainJob {
  const key = (e: any) => Object.keys(e)[0];
  return {
    status: key(a.status),
    milestones: a.milestones.slice(0, a.milestoneCount).map((m: any) => ({
      status: key(m.status),
      evidenceHash: Buffer.from(m.evidenceHash).toString("hex"),
      evidenceUri: m.evidenceUri,
      amount: Number(m.amount),
    })),
  };
}

export function realDeps(): Deps {
  const supabase = createClient(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false },
  });
  const connection = new Connection(env("SOLANA_RPC_URL") || "https://api.devnet.solana.com", "confirmed");
  // Program (not the raw coder) converts the IDL to camelCase, same as the frontend.
  const program = new Program(idl as Idl, { connection } as any);

  const geminiKey = env("GEMINI_API_KEY");
  const anthropicKey = env("ANTHROPIC_API_KEY");
  if (!geminiKey && !anthropicKey) throw new CheckError(500, "Server has no GEMINI_API_KEY or ANTHROPIC_API_KEY");
  const modelName = geminiKey
    ? env("GEMINI_MODEL") || "gemini-2.5-flash"
    : env("ANTHROPIC_MODEL") || "claude-haiku-5-5";

  return {
    modelName,

    async loadJob(job): Promise<OnchainJob | null> {
      const a: any = await (program.account as any).job.fetchNullable(new PublicKey(job));
      if (!a) return null;
      return jobFromAccount(a);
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
