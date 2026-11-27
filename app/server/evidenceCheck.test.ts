// Run: npx tsx --test server/evidenceCheck.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as anchorNs from "@coral-xyz/anchor";
import type { Idl } from "@coral-xyz/anchor";
const { Program, BN } = ((anchorNs as any).default ?? anchorNs) as typeof anchorNs;
import { PublicKey } from "@solana/web3.js";
import idl from "../src/idl.json";
import { decodeJob, JOB_DISCRIMINATOR } from "./jobAccount";
import { PROGRAM_ID } from "./providers";
import { Connection } from "@solana/web3.js";
import { buildPrompt, CheckError, normalizeVision, runCheck, type CheckRecord, type Deps } from "./evidenceCheck";

const JOB = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const photo = new TextEncoder().encode("fake jpeg bytes of a roof");
const hashOf = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function fakeDeps(over: Partial<Deps> = {}, stored = photo) {
  const saved: CheckRecord[] = [];
  let visionCalls = 0;
  const deps: Deps = {
    modelName: "fake-model",
    loadJob: async () => ({
      status: "active",
      milestones: [
        { status: "released", evidenceHash: "aa", evidenceUri: "", amount: 1 },
        { status: "submitted", evidenceHash: hashOf(photo), evidenceUri: `sb:${JOB}/1/abc.jpg`, amount: 2 },
      ],
    }),
    loadMeta: async () => ({ title: "Duplex, Ikorodu", site: "Ikorodu", milestones: [{ label: "Foundation" }, { label: "Roofing", boq: "Timber trusses + longspan aluminium sheets" }] }),
    findCached: async () => null,
    download: async () => ({ bytes: stored, mime: "image/jpeg" }),
    sha256Hex: async (b) => hashOf(b),
    vision: async () => {
      visionCalls++;
      return { verdict: "mismatch", confidence: 0.8, observed_stage: "blockwork to lintel", reasons: ["no roof visible"] };
    },
    save: async (r) => void saved.push(r),
    ...over,
  };
  return { deps, saved, calls: () => visionCalls };
}

test("valid evidence goes to the model and the report is saved", async () => {
  const { deps, saved, calls } = fakeDeps();
  const r = await runCheck({ job: JOB, index: 1 }, deps);
  assert.equal(r.hash_verified, true);
  assert.equal(r.verdict, "mismatch");
  assert.equal(r.observed_stage, "blockwork to lintel");
  assert.equal(calls(), 1);
  assert.equal(saved.length, 1);
});

test("a swapped file fails integrity and never reaches the model", async () => {
  const { deps, saved, calls } = fakeDeps({}, new TextEncoder().encode("a different photo"));
  const r = await runCheck({ job: JOB, index: 1 }, deps);
  assert.equal(r.verdict, "integrity_failed");
  assert.equal(r.hash_verified, false);
  assert.equal(calls(), 0);
  assert.equal(saved[0].verdict, "integrity_failed");
});

test("cached result is returned without calling the model", async () => {
  const cached: CheckRecord = {
    job: JOB, milestone: 1, evidence_hash: hashOf(photo), hash_verified: true, verdict: "supported",
    confidence: 0.9, observed_stage: "roof", reasons: [], model: "fake-model",
  };
  const { deps, calls } = fakeDeps({ findCached: async () => cached });
  const r = await runCheck({ job: JOB, index: 1 }, deps);
  assert.equal(r.cached, true);
  assert.equal(calls(), 0);
});

test("rejects bad input, wrong status and foreign evidence paths", async () => {
  const { deps } = fakeDeps();
  await assert.rejects(runCheck({ job: "nope", index: 1 }, deps), (e: CheckError) => e.status === 400);
  await assert.rejects(runCheck({ job: JOB, index: 9 }, deps), (e: CheckError) => e.status === 400);
  await assert.rejects(runCheck({ job: JOB, index: 0 }, deps), (e: CheckError) => e.status === 409);
  const { deps: d2 } = fakeDeps({
    loadJob: async () => ({
      status: "active",
      milestones: [{ status: "submitted", evidenceHash: hashOf(photo), evidenceUri: "sb:OtherJob/0/x.jpg", amount: 1 }],
    }),
  });
  await assert.rejects(runCheck({ job: JOB, index: 0 }, d2), (e: CheckError) => e.status === 422);
});

test("model output is normalized defensively", () => {
  const o = normalizeVision('Sure! {"verdict":"banana","confidence":7,"reasons":"x"}');
  assert.equal(o.verdict, "unclear");
  assert.equal(o.confidence, 1);
  assert.deepEqual(o.reasons, []);
});

test("prompt names the claimed milestone and its BOQ scope", () => {
  const p = buildPrompt({ title: "Duplex", milestones: [{ label: "Foundation" }, { label: "Roofing", boq: "longspan sheets" }] }, 1, 2);
  assert.match(p, /Milestone 2 of 2: "Roofing"/);
  assert.match(p, /longspan sheets/);
  assert.match(p, /Roofing {3}<-- being claimed now/);
});

test("hand-written decoder matches Anchor's encoding of a Job account", async () => {
  const program = new Program(idl as Idl, { connection: new Connection("http://127.0.0.1:1") } as any);
  const coder = program.coder.accounts;
  const empty: any = { amount: new BN(0), status: { pending: {} }, clientApproved: false, evidenceHash: new Array(32).fill(0), evidenceUri: "", submittedAt: new BN(0), attestedAt: new BN(0) };
  const ms = Array.from({ length: 6 }, () => ({ ...empty }));
  const h = Array.from(createHash("sha256").update("roof").digest());
  ms[0] = { ...empty, amount: new BN(2_000_000), status: { released: {} }, evidenceHash: h, evidenceUri: `sb:${JOB}/0/abc.jpg`, submittedAt: new BN(5), attestedAt: new BN(6) };
  ms[1] = { ...empty, amount: new BN(3_000_000), status: { submitted: {} }, clientApproved: true, evidenceUri: "sb:x/1/" + "y".repeat(80) };
  ms[2] = { ...empty, amount: new BN(1), status: { pending: {} } };
  const k = PublicKey.default;
  const buf = await coder.encode("job", {
    client: k, contractor: k, inspector: k, mint: k, jobId: new BN(7), totalAmount: new BN(5_000_001),
    releasedAmount: new BN(2_000_000), refundedAmount: new BN(0), reviewWindow: new BN(3600), deadline: new BN(99),
    milestoneCount: 3, status: { active: {} }, bump: 255, vaultBump: 254, milestones: ms,
  });
  assert.deepEqual(Array.from(buf.subarray(0, 8)), JOB_DISCRIMINATOR);
  const j = decodeJob(new Uint8Array(buf));
  assert.equal(j.status, "active");
  assert.equal(j.milestones.length, 3);
  assert.deepEqual(j.milestones[0], { status: "released", evidenceHash: hashOf(new TextEncoder().encode("roof")), evidenceUri: `sb:${JOB}/0/abc.jpg`, amount: 2_000_000 });
  assert.equal(j.milestones[1].status, "submitted");
  assert.equal(j.milestones[1].evidenceUri.length, 87);
  assert.equal(j.milestones[2].amount, 1);
  assert.throws(() => decodeJob(new Uint8Array(buf.subarray(0, 100))), /truncated/);
  const wrong = new Uint8Array(buf); wrong[0] ^= 1;
  assert.throws(() => decodeJob(wrong), /Not a Plumbline job/);
});

test("server program ID matches the deployed IDL", () => {
  assert.equal(PROGRAM_ID, (idl as any).address);
});

test("Gemini falls back to another available Flash model when the configured one stays busy", async () => {
  const { gemini } = await import("./providers");
  const realFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: any) => {
    const u = String(url);
    calls.push(u.replace(/\?key=.*/, ""));
    if (u.includes("/models?key=")) {
      return new Response(JSON.stringify({ models: [
        { name: "models/gemini-9-flash", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-9-flash-image", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-9-pro", supportedGenerationMethods: ["generateContent"] },
        { name: "models/busy-flash", supportedGenerationMethods: ["generateContent"] },
      ] }));
    }
    if (u.includes("busy-flash:generateContent")) return new Response("overloaded", { status: 503 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"verdict":"supported"}' }] } }] }));
  }) as any;
  try {
    const used = { model: "busy-flash" };
    const out = await gemini({ prompt: "p", file: { bytes: new Uint8Array([1]), mime: "image/jpeg" } }, "k", "busy-flash", used);
    assert.match(out, /supported/);
    assert.equal(used.model, "gemini-9-flash");
    assert.ok(!calls.some((c) => c.includes("image:generateContent") || c.includes("pro:generateContent")));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("OpenAI-compatible provider sends the photo as a data URL and returns the text", async () => {
  const { openaiCompatible } = await import("./providers");
  const realFetch = globalThis.fetch;
  let sent: any = null;
  globalThis.fetch = (async (url: any, init: any) => {
    sent = { url: String(url), body: JSON.parse(init.body), auth: init.headers.authorization };
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"verdict":"mismatch"}' } }] }));
  }) as any;
  try {
    const out = await openaiCompatible({ prompt: "check", file: { bytes: new Uint8Array([255, 216]), mime: "image/jpeg" } }, "https://api.groq.com/openai/v1/", "gsk_x", "qwen/qwen3.8-27b");
    assert.match(out, /mismatch/);
    assert.equal(sent.url, "https://api.groq.com/openai/v1/chat/completions");
    assert.equal(sent.auth, "Bearer gsk_x");
    assert.equal(sent.body.model, "qwen/qwen3.8-27b");
    assert.match(sent.body.messages[0].content[1].image_url.url, /^data:image\/jpeg;base64,/);
    await assert.rejects(
      openaiCompatible({ prompt: "x", file: { bytes: new Uint8Array([1]), mime: "application/pdf" } }, "https://a", "k", "m"),
      (e: any) => e.status === 415
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("forced re-run is refused inside the cooldown, allowed after it", async () => {
  const now = Date.parse("2026-11-27T12:00:00Z");
  const recent = { job: JOB, milestone: 1, evidence_hash: hashOf(photo), hash_verified: true, verdict: "supported" as const,
    confidence: 0.9, observed_stage: "x", reasons: [], model: "m", created_at: "2026-11-27T11:55:00Z" };
  const a = fakeDeps({ findCached: async () => recent, now: () => now });
  await assert.rejects(runCheck({ job: JOB, index: 1, force: true }, a.deps), (e: CheckError) => e.status === 429);
  assert.equal(a.calls(), 0);

  const old = { ...recent, created_at: "2026-11-27T11:40:00Z" };
  const b = fakeDeps({ findCached: async () => old, now: () => now });
  const r = await runCheck({ job: JOB, index: 1, force: true }, b.deps);
  assert.equal(r.cached, false);
  assert.equal(b.calls(), 1);
});

test("daily cap: returns the last report instead of calling the model again", async () => {
  const last = { job: JOB, milestone: 1, evidence_hash: hashOf(photo), hash_verified: true, verdict: "unclear" as const,
    confidence: 0.4, observed_stage: "x", reasons: [], model: "m", created_at: "2026-11-26T00:00:00Z" };
  const a = fakeDeps({ findCached: async () => last, countSince: async () => 5 });
  const r = await runCheck({ job: JOB, index: 1, force: true }, a.deps);
  assert.equal(r.cached, true);
  assert.equal(a.calls(), 0);

  const b = fakeDeps({ countSince: async () => 5 });
  await assert.rejects(runCheck({ job: JOB, index: 1 }, b.deps), (e: CheckError) => e.status === 429);
  assert.equal(b.calls(), 0);
});

test("prompt forbids echoing claimed job details as observations", () => {
  const p = buildPrompt(
    { title: "2-bedroom bungalow", site: "Ikeja", milestones: [{ label: "Foundation to DPC", boq: "9\" blockwork to DPC" }] } as any,
    0,
    1
  );
  assert.match(p, /Describe ONLY what is visible/);
  assert.match(p, /never repeat them back as if you saw them/);
  assert.match(p, /starter bars or dowels \(not stirrups/);
});
