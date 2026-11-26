// Run: npx tsx --test server/evidenceCheck.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as anchorNs from "@coral-xyz/anchor";
import type { Idl } from "@coral-xyz/anchor";
const { Program, BN } = ((anchorNs as any).default ?? anchorNs) as typeof anchorNs;
import { PublicKey } from "@solana/web3.js";
import idl from "../src/idl.json";
import { jobFromAccount } from "./providers";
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

test("server can decode a Job account from the IDL", () => {
  const program = new Program(idl as Idl, { connection: new Connection("http://127.0.0.1:1") } as any);
  const coder = program.coder.accounts;
  const empty: any = { amount: new BN(0), status: { pending: {} }, clientApproved: false, evidenceHash: new Array(32).fill(0), evidenceUri: "", submittedAt: new BN(0), attestedAt: new BN(0) };
  const ms = Array.from({ length: 6 }, () => ({ ...empty }));
  ms[0] = { ...empty, amount: new BN(5), status: { submitted: {} }, evidenceUri: `sb:${JOB}/0/x.jpg` };
  const k = PublicKey.default;
  return coder
    .encode("job", {
      client: k, contractor: k, inspector: k, mint: k, jobId: new BN(1), totalAmount: new BN(5),
      releasedAmount: new BN(0), refundedAmount: new BN(0), reviewWindow: new BN(60), deadline: new BN(99),
      milestoneCount: 1, status: { active: {} }, bump: 255, vaultBump: 254, milestones: ms,
    })
    .then((buf) => {
      const j = jobFromAccount(coder.decode("job", buf));
      assert.equal(j.status, "active");
      assert.equal(j.milestones.length, 1);
      assert.equal(j.milestones[0].status, "submitted");
      assert.equal(j.milestones[0].evidenceUri, `sb:${JOB}/0/x.jpg`);
      assert.equal(j.milestones[0].evidenceHash, "00".repeat(32));
    });
});
