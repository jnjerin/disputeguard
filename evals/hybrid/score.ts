/**
 * PURPOSE
 * Pure scoring for the hybrid triage evaluation: compares a case brief with the case's labels,
 * derives what Auto mode would have done from the two forced runs, and aggregates the metrics
 * shown on /evals and written to the results JSON. No SDK, no I/O, fully unit-tested.
 *
 * HOW AUTO IS DERIVED
 * Each case is run once with Force local and once with Force cloud. Auto's routing is a
 * deterministic function of those: preflight issues or an unavailable device → cloud; otherwise
 * the local result if the gate accepted it, else the cloud result (escalation). Deriving it avoids
 * a third, duplicate model call per case and uses the exact same gate code as the product.
 */
import { BriefOutput } from "../../src/ai/hybrid/brief";
import { normalizeBrief } from "../../src/ai/hybrid/normalize";
import type { TriageOutcome } from "../../src/ai/hybrid/router";
import type { GateIssue } from "../../src/ai/hybrid/types";
import type { Expected } from "./cases";

export type FieldScore = { category: boolean; resolution: boolean; amounts: boolean; tracking: boolean; claims: boolean };
export const FIELDS: (keyof FieldScore)[] = ["category", "resolution", "amounts", "tracking", "claims"];

/** Share of the five fields that are right (0..1). */
export const accuracy = (s: FieldScore) => FIELDS.filter((f) => s[f]).length / FIELDS.length;

/** A brief from raw model text, schema-checked and normalized like the gate does; null if unusable. */
export function briefFromRaw(raw: string): BriefOutput | null {
  try {
    const parsed = BriefOutput.safeParse(JSON.parse(raw));
    return parsed.success ? normalizeBrief(parsed.data).brief : null;
  } catch {
    return null;
  }
}

const sameNumber = (a: string, b: string) => Number(a.replace(/,/g, "")) === Number(b.replace(/,/g, ""));
const compact = (s: string) => s.toUpperCase().replace(/[\s-]/g, "");

export function scoreBrief(brief: BriefOutput, exp: Expected): FieldScore {
  return {
    category: exp.category.includes(brief.category),
    resolution: exp.resolution.includes(brief.requestedResolution),
    amounts: exp.amounts.every((x) => brief.amounts.some((a) => sameNumber(a.value, x))),
    tracking: exp.tracking.every((t) => brief.trackingNumbers.some((b) => compact(b) === compact(t))),
    claims: brief.buyerClaims.length >= exp.minClaims,
  };
}

/** One forced run (local or cloud), reduced to what the eval reports. */
export type PathResult = {
  ran: boolean;
  source: string | null;
  ms: number;
  /** Output parsed and matched the schema. */
  schemaValid: boolean;
  /** The gate accepted it (ACCEPT_LOCAL / ACCEPT_CLOUD). */
  accepted: boolean;
  issues: string[];
  error: string | null;
  /** Field score of the brief the model produced (even if the gate rejected it). */
  score: FieldScore | null;
};

export function pathResult(t: TriageOutcome | null, exp: Expected): PathResult {
  const a = t?.attempts[t.attempts.length - 1];
  if (!t || !a) return { ran: false, source: null, ms: 0, schemaValid: false, accepted: false, issues: t?.error ? ["not_run"] : [], error: t?.error ?? null, score: null };
  const brief = a.raw ? briefFromRaw(a.raw) : null;
  return {
    ran: a.ok,
    source: a.ok ? a.source : null,
    ms: a.ms,
    schemaValid: brief !== null,
    accepted: t.decision === "ACCEPT_LOCAL" || t.decision === "ACCEPT_CLOUD",
    issues: a.issues.map((i) => i.code),
    error: a.error,
    score: brief ? scoreBrief(brief, exp) : null,
  };
}

export type AutoResult = { route: "local" | "cloud"; reasons: string[]; ms: number; score: FieldScore | null; failSafe: boolean; routeAsLabelled: boolean | null };

/** What Auto mode would have done, from the forced runs and the preflight issues. */
export function deriveAuto(local: PathResult, cloud: PathResult, preflight: GateIssue[], localAvailable: boolean, exp: Expected): AutoResult {
  const routeOk = (r: "local" | "cloud") => (exp.route === "either" ? null : exp.route === r);
  let reasons: string[] = [];
  if (!localAvailable) reasons = ["on_device_unavailable"];
  else if (preflight.length) reasons = preflight.map((i) => i.code);
  else if (local.accepted) return { route: "local", reasons: [], ms: local.ms, score: local.score, failSafe: false, routeAsLabelled: routeOk("local") };
  else reasons = local.issues.length ? local.issues : ["local_error"];
  const ranLocal = localAvailable && preflight.length === 0;
  return {
    route: "cloud",
    reasons,
    ms: (ranLocal ? local.ms : 0) + cloud.ms,
    score: cloud.accepted ? cloud.score : null,
    failSafe: !cloud.accepted,
    routeAsLabelled: routeOk("cloud"),
  };
}

export type CaseResult = { id: string; title: string; route: Expected["route"]; local: PathResult; cloud: PathResult; auto: AutoResult };

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export type PathSummary = { n: number; ran: number; schemaValid: number; accepted: number; meanAccuracy: number | null; medianMs: number | null; perField: Record<keyof FieldScore, number> };

function summarizePath(rs: PathResult[]): PathSummary {
  const scored = rs.map((r) => r.score).filter((s): s is FieldScore => s !== null);
  const perField = Object.fromEntries(FIELDS.map((f) => [f, scored.filter((s) => s[f]).length])) as Record<keyof FieldScore, number>;
  return {
    n: rs.length,
    ran: rs.filter((r) => r.ran).length,
    schemaValid: rs.filter((r) => r.schemaValid).length,
    accepted: rs.filter((r) => r.accepted).length,
    // Cases without a usable brief count as 0, so this is end-to-end accuracy, not just "when it worked".
    meanAccuracy: mean(rs.map((r) => (r.score ? accuracy(r.score) : 0))),
    medianMs: median(rs.filter((r) => r.ran).map((r) => r.ms)),
    perField,
  };
}

export type Summary = {
  local: PathSummary;
  cloud: PathSummary;
  auto: {
    n: number;
    handledLocally: number;
    escalated: number;
    failSafe: number;
    routeMatches: number;
    routeLabelled: number;
    meanAccuracy: number | null;
    medianMs: number | null;
    cloudCallsAvoided: number;
    reasons: Record<string, number>;
  };
  /** Does the gate separate good local briefs from bad ones? Mean accuracy of each group. */
  gate: { acceptedLocalAccuracy: number | null; rejectedLocalAccuracy: number | null; acceptedLocalCount: number; rejectedLocalCount: number };
};

export function summarize(results: CaseResult[]): Summary {
  const autos = results.map((r) => r.auto);
  const reasons: Record<string, number> = {};
  for (const a of autos) for (const code of new Set(a.reasons)) reasons[code] = (reasons[code] ?? 0) + 1;
  const acceptedLocal = results.filter((r) => r.local.accepted && r.local.score);
  const rejectedLocal = results.filter((r) => !r.local.accepted && r.local.score);
  const labelled = autos.filter((a) => a.routeAsLabelled !== null);
  return {
    local: summarizePath(results.map((r) => r.local)),
    cloud: summarizePath(results.map((r) => r.cloud)),
    auto: {
      n: autos.length,
      handledLocally: autos.filter((a) => a.route === "local").length,
      escalated: autos.filter((a) => a.route === "cloud").length,
      failSafe: autos.filter((a) => a.failSafe).length,
      routeMatches: labelled.filter((a) => a.routeAsLabelled).length,
      routeLabelled: labelled.length,
      meanAccuracy: mean(autos.map((a) => (a.score ? accuracy(a.score) : 0))),
      medianMs: median(autos.map((a) => a.ms)),
      cloudCallsAvoided: autos.filter((a) => a.route === "local").length,
      reasons,
    },
    gate: {
      acceptedLocalAccuracy: mean(acceptedLocal.map((r) => accuracy(r.local.score!))),
      rejectedLocalAccuracy: mean(rejectedLocal.map((r) => accuracy(r.local.score!))),
      acceptedLocalCount: acceptedLocal.length,
      rejectedLocalCount: rejectedLocal.length,
    },
  };
}
