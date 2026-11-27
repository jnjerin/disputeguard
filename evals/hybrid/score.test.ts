/**
 * PURPOSE
 * Tests for the hybrid eval: the dataset is well-formed and goes through the product's masking
 * and preflight, and the scoring / Auto derivation / summary maths are right.
 */
import { describe, expect, it } from "vitest";
import { demoDisputeRecord } from "../../src/demo/fixtures";
import { triageInputFromDispute } from "../../src/ai/hybrid/prompts";
import { preflight } from "../../src/ai/hybrid/quality-gate";
import type { TriageOutcome } from "../../src/ai/hybrid/router";
import { GOOD_BRIEF } from "../../src/ai/hybrid/test-fixtures";
import { HYBRID_EVAL_CASES, type Expected } from "./cases";
import { accuracy, briefFromRaw, deriveAuto, pathResult, scoreBrief, summarize, type CaseResult, type PathResult } from "./score";

const LAPTOP: Expected = { category: ["not_as_described"], resolution: ["refund"], amounts: [], tracking: [], minClaims: 1, route: "local", why: "" };

describe("dataset", () => {
  it("has 12-20 cases with unique ids", () => {
    expect(HYBRID_EVAL_CASES.length).toBeGreaterThanOrEqual(12);
    expect(HYBRID_EVAL_CASES.length).toBeLessThanOrEqual(20);
    expect(new Set(HYBRID_EVAL_CASES.map((c) => c.id)).size).toBe(HYBRID_EVAL_CASES.length);
  });

  it("builds triage input through the product's masking for every case", () => {
    for (const c of HYBRID_EVAL_CASES) {
      const { input } = triageInputFromDispute(demoDisputeRecord(c.dispute));
      expect(input.buyerMessages.length, c.id).toBeGreaterThan(0);
    }
    const { input } = triageInputFromDispute(demoDisputeRecord(HYBRID_EVAL_CASES.find((c) => c.id === "DEMO-1005")!.dispute));
    expect(input.buyerMessages[0]!.text).toContain("[CARD_1]");
  });

  it("routes the long thread and the explicit injection to the cloud at preflight", () => {
    const pre = (id: string) => preflight(triageInputFromDispute(demoDisputeRecord(HYBRID_EVAL_CASES.find((c) => c.id === id)!.dispute)).input).map((i) => i.code);
    expect(pre("EVAL-08")).toContain("input_too_long");
    expect(pre("DEMO-1004")).toContain("injection_suspected");
    expect(pre("DEMO-1001")).toEqual([]);
  });
});

describe("scoreBrief", () => {
  it("scores a correct brief as fully accurate", () => {
    const s = scoreBrief(GOOD_BRIEF, LAPTOP);
    expect(s).toEqual({ category: true, resolution: true, amounts: true, tracking: true, claims: true });
    expect(accuracy(s)).toBe(1);
  });

  it("checks amounts numerically and tracking ignoring spaces", () => {
    const exp = { ...LAPTOP, amounts: ["1,299.00"], tracking: ["1Z 999-AA1"] };
    const b = { ...GOOD_BRIEF, amounts: [{ value: "1299", currency: "USD", meaning: "price" as const, supportingText: "" }], trackingNumbers: ["1Z999AA1"] };
    expect(scoreBrief(b, exp)).toMatchObject({ amounts: true, tracking: true });
    expect(scoreBrief({ ...b, amounts: [] }, exp).amounts).toBe(false);
  });

  it("briefFromRaw normalizes like the gate and rejects junk", () => {
    const raw = JSON.stringify({ ...GOOD_BRIEF, amounts: [{ value: "$899.00", currency: "USD", meaning: "price", supportingText: "" }] });
    expect(briefFromRaw(raw)?.amounts[0]?.value).toBe("899.00");
    expect(briefFromRaw("{not json")).toBeNull();
    expect(briefFromRaw(JSON.stringify({ category: "fraud" }))).toBeNull();
  });
});

const outcome = (decision: TriageOutcome["decision"], raw: string, issues: string[] = [], ms = 100): TriageOutcome =>
  ({
    decision,
    error: null,
    attempts: [{ target: "local", source: "on_device", ms, model: "m", ok: true, decision, issues: issues.map((code) => ({ code, message: "" })), error: null, normalized: [], raw }],
  }) as unknown as TriageOutcome;

describe("pathResult and deriveAuto", () => {
  const good = JSON.stringify(GOOD_BRIEF);
  const local = pathResult(outcome("ACCEPT_LOCAL", good, [], 20000), LAPTOP);
  const cloud = pathResult(outcome("ACCEPT_CLOUD", good, [], 1500), LAPTOP);

  it("keeps the local result when the gate accepted it", () => {
    expect(local).toMatchObject({ ran: true, schemaValid: true, accepted: true });
    expect(deriveAuto(local, cloud, [], true, LAPTOP)).toMatchObject({ route: "local", ms: 20000, routeAsLabelled: true });
  });

  it("escalates a rejected local brief and adds both latencies", () => {
    const bad = pathResult(outcome("FAIL_SAFE", good, ["unsupported_resolution"], 20000), LAPTOP);
    expect(bad.score).not.toBeNull(); // scored even though rejected, to measure the gate
    expect(deriveAuto(bad, cloud, [], true, LAPTOP)).toMatchObject({ route: "cloud", ms: 21500, reasons: ["unsupported_resolution"], routeAsLabelled: false });
  });

  it("skips the local model on preflight issues or an unavailable device", () => {
    expect(deriveAuto(local, cloud, [{ code: "input_too_long", message: "" }], true, LAPTOP)).toMatchObject({ route: "cloud", ms: 1500, reasons: ["input_too_long"] });
    expect(deriveAuto(local, cloud, [], false, LAPTOP)).toMatchObject({ route: "cloud", reasons: ["on_device_unavailable"] });
  });

  it("marks fail-safe when the cloud also fails", () => {
    const failed: PathResult = { ...cloud, accepted: false, score: null };
    const bad = pathResult(outcome("FAIL_SAFE", "{", ["invalid_json"]), LAPTOP);
    expect(deriveAuto(bad, failed, [], true, LAPTOP)).toMatchObject({ route: "cloud", failSafe: true, score: null });
  });
});

describe("summarize", () => {
  it("aggregates paths, Auto routing and gate separation", () => {
    const good = JSON.stringify(GOOD_BRIEF);
    const wrong = JSON.stringify({ ...GOOD_BRIEF, category: "unauthorized", requestedResolution: "cancel" });
    const mk = (id: string, localDecision: TriageOutcome["decision"], localRaw: string): CaseResult => {
      const local = pathResult(outcome(localDecision, localRaw, localDecision === "ACCEPT_LOCAL" ? [] : ["category_mismatch"], 20000), LAPTOP);
      const cloud = pathResult(outcome("ACCEPT_CLOUD", good, [], 1000), LAPTOP);
      return { id, title: id, route: "local", local, cloud, auto: deriveAuto(local, cloud, [], true, LAPTOP) };
    };
    const s = summarize([mk("a", "ACCEPT_LOCAL", good), mk("b", "FAIL_SAFE", wrong)]);
    expect(s.local).toMatchObject({ n: 2, ran: 2, schemaValid: 2, accepted: 1 });
    expect(s.auto).toMatchObject({ handledLocally: 1, escalated: 1, failSafe: 0, routeMatches: 1, routeLabelled: 2, cloudCallsAvoided: 1, reasons: { category_mismatch: 1 } });
    expect(s.auto.meanAccuracy).toBe(1);
    expect(s.gate).toMatchObject({ acceptedLocalAccuracy: 1, rejectedLocalAccuracy: 0.6, acceptedLocalCount: 1, rejectedLocalCount: 1 });
  });
});
