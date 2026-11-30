/**
 * PURPOSE
 * The deterministic quality gate: decides whether a model's case brief can be used, without
 * asking any model how confident it is. Pure functions, no I/O, fully unit-tested.
 *
 * TWO ENTRY POINTS
 * - preflight(input): checks the INPUT before any local call. Some cases are outside what the
 *   on-device model can do (too long for its token limit, suspected prompt injection), so we go
 *   straight to the cloud and record why.
 * - evaluateBrief(raw, input, target): checks a model's OUTPUT:
 *     JSON parses → zod schema → format clean-up (normalize.ts, recorded as notes) →
 *     required fields → valid dates and amounts → every claim, date,
 *     amount and tracking number traceable to the buyer text or the PayPal record → no unresolved
 *     contradictions → category consistent with PayPal's reason code.
 *
 * DECISIONS
 * - Local result: any issue → ESCALATE_TO_CLOUD; none → ACCEPT_LOCAL.
 * - Cloud result: an "invalid" issue (bad JSON, schema, untraceable or unsupported facts) →
 *   FAIL_SAFE (we never show a brief we cannot trust); only "review" issues (contradictions,
 *   category mismatch) → ACCEPT_CLOUD flagged for human review.
 *
 * These checks cannot prove a brief is correct. They catch malformed, incomplete and invented
 * output, which is what routing needs. Thresholds live in GatePolicy and are documented there.
 */
import { scanForInjection } from "@/agent/injection";
import { BriefOutput, categoryForReason } from "./brief";
import { normalizeBrief } from "./normalize";
import { buildBriefPrompt, estimateTokens, sourceText, type TriageInput } from "./prompts";
import type { GateDecision, GateIssue, Target } from "./types";

export type GatePolicy = {
  version: string;
  /**
   * Max estimated prompt tokens to attempt on-device. Chrome's documented on-device limit is
   * 9,216 tokens for input AND output; we reserve ~2,200 for the JSON answer and the schema.
   */
  maxLocalInputTokens: number;
  /** Optional cap on buyer messages for local triage. null = off until eval data justifies one. */
  maxLocalMessages: number | null;
  escalateOnInjection: boolean;
  escalateOnContradictions: boolean;
  escalateOnCategoryMismatch: boolean;
  /**
   * Share of a claim's supportingText words that must appear in the buyer text. 1.0 = verbatim
   * words only; slightly lower tolerates punctuation/inflection changes but still rejects
   * invented quotes. Starting value, to be tuned against the eval set.
   */
  minClaimWordCoverage: number;
};

export const DEFAULT_POLICY: GatePolicy = {
  // v2 (Nov 27): format normalization before checks; requested resolution must be supported.
  version: "gate-policy/v2",
  maxLocalInputTokens: 7000,
  maxLocalMessages: null,
  escalateOnInjection: true,
  escalateOnContradictions: true,
  escalateOnCategoryMismatch: true,
  minClaimWordCoverage: 0.85,
};

/** Issues that make a brief unusable (vs. usable but needing human attention). */
const INVALID = new Set<GateIssue["code"]>([
  "invalid_json",
  "schema_invalid",
  "missing_claims",
  "invalid_date",
  "invalid_amount",
  "untraceable_claim",
  "unsupported_tracking",
  "unsupported_amount",
  "unsupported_date",
]);

export const isInvalidIssue = (i: GateIssue) => INVALID.has(i.code);

// ---------- helpers ----------

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

/** Share of `quote`'s words found in `source` (0 for an empty quote). */
export function wordCoverage(quote: string, source: string): number {
  const q = words(quote);
  if (!q.length) return 0;
  const s = new Set(words(source));
  return q.filter((w) => s.has(w)).length / q.length;
}

const compact = (s: string) => s.toUpperCase().replace(/[\s-]/g, "");

/** Every number written in the text, as numbers (1,299.00 → 1299). */
export function numbersIn(text: string): number[] {
  return [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, ""))).filter((n) => Number.isFinite(n));
}

/** A real calendar date in YYYY-MM-DD form. */
export function isValidIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// ---------- preflight ----------

export function preflight(input: TriageInput, policy: GatePolicy = DEFAULT_POLICY): GateIssue[] {
  const issues: GateIssue[] = [];
  const tokens = estimateTokens(buildBriefPrompt(input));
  if (tokens > policy.maxLocalInputTokens) {
    issues.push({ code: "input_too_long", message: `About ${tokens} tokens of input; the on-device budget is ${policy.maxLocalInputTokens}.` });
  }
  if (policy.maxLocalMessages !== null && input.buyerMessages.length > policy.maxLocalMessages) {
    issues.push({ code: "too_many_messages", message: `${input.buyerMessages.length} buyer messages (local limit ${policy.maxLocalMessages}).` });
  }
  if (policy.escalateOnInjection) {
    const hits = scanForInjection(input.buyerMessages.map((m) => m.text));
    if (hits.length) issues.push({ code: "injection_suspected", message: `Buyer text looks like it tries to instruct the AI (${hits[0]!.pattern}).` });
  }
  return issues;
}

// ---------- output checks ----------

/** `notes` lists formatting the gate cleaned up before checking (empty when none). */
export type BriefEvaluation = { decision: GateDecision; issues: GateIssue[]; brief: BriefOutput | null; notes: string[] };

/**
 * Words a buyer would use for each specific resolution. "other" and "unknown" need no support.
 * Deliberately broad: this check only catches a resolution with no basis at all in the text.
 */
const RESOLUTION_WORDS: Partial<Record<BriefOutput["requestedResolution"], RegExp>> = {
  refund: /refund|money back|reimburs|chargeback|charge back|return (?:my|the) money|pay me back/i,
  partial_refund: /refund|partial|part of|discount|compensat|money back/i,
  replacement: /replace|exchange|new one|another one|send (?:me )?(?:a|another) /i,
  cancel: /cancel|stop (?:the |my )?(?:subscription|payment|order)/i,
};

export function evaluateBrief(raw: string, input: TriageInput, target: Target, policy: GatePolicy = DEFAULT_POLICY): BriefEvaluation {
  const fail = (issue: GateIssue): BriefEvaluation => ({ decision: target === "local" ? "ESCALATE_TO_CLOUD" : "FAIL_SAFE", issues: [issue], brief: null, notes: [] });

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    return fail({ code: "invalid_json", message: `Output is not valid JSON (${(e as Error).message.slice(0, 80)}).` });
  }
  const parsed = BriefOutput.safeParse(json);
  if (!parsed.success) {
    const detail = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    return fail({ code: "schema_invalid", message: `Output does not match the case-brief schema: ${detail}.` });
  }
  // Clean harmless formatting slips ("$899.00" → "899.00") before checking facts; see normalize.ts.
  const { brief, notes } = normalizeBrief(parsed.data);
  const issues: GateIssue[] = [];
  const source = sourceText(input);
  const sourceCompact = compact(source);
  const knownNumbers = new Set([...numbersIn(source), ...(input.disputeAmount ? [Number(input.disputeAmount.value)] : [])]);
  const latest = input.createdAt ? new Date(input.createdAt).getTime() + 24 * 3600_000 : Date.now();

  // Required content: if the buyer wrote something, at least one claim must be extracted.
  if (source.trim() && brief.buyerClaims.length === 0) {
    issues.push({ code: "missing_claims", message: "No buyer claims were extracted from non-empty buyer text." });
  }

  // Claims must be traceable to the buyer's own words.
  const untraceable = brief.buyerClaims.filter((c) => wordCoverage(c.supportingText, source) < policy.minClaimWordCoverage);
  if (untraceable.length) {
    issues.push({ code: "untraceable_claim", message: `${untraceable.length} claim(s) quote text that is not in the buyer's messages, e.g. "${untraceable[0]!.supportingText.slice(0, 60)}".` });
  }

  // Dates: real calendar dates, not after the dispute was opened, and either quoted from the text
  // or equal to a message's own timestamp (the prompt shows "Message 1 (YYYY-MM-DD)", a real record).
  const messageDates = new Set(input.buyerMessages.map((m) => m.postedAt.slice(0, 10)).filter(Boolean));
  for (const d of brief.dates) {
    if (!isValidIsoDate(d.date)) {
      issues.push({ code: "invalid_date", message: `"${d.date}" is not a valid YYYY-MM-DD date.` });
    } else if (new Date(`${d.date}T00:00:00Z`).getTime() > latest) {
      issues.push({ code: "invalid_date", message: `${d.date} (${d.meaning}) is after the dispute was opened.` });
    } else if (!messageDates.has(d.date) && wordCoverage(d.supportingText, source) < policy.minClaimWordCoverage) {
      issues.push({ code: "unsupported_date", message: `The ${d.meaning} date ${d.date} is not supported by the buyer text.` });
    }
  }

  // Amounts: plain positive numbers with an ISO currency that appear in the text or PayPal record.
  for (const a of brief.amounts) {
    const n = Number(a.value);
    if (!/^\d+(\.\d{1,2})?$/.test(a.value) || !(n > 0) || !/^[A-Z]{3}$/.test(a.currency)) {
      issues.push({ code: "invalid_amount", message: `"${a.value} ${a.currency}" is not a valid amount and ISO currency.` });
    } else if (!knownNumbers.has(n)) {
      issues.push({ code: "unsupported_amount", message: `${a.value} ${a.currency} does not appear in the buyer text or the PayPal record.` });
    } else if (input.disputeAmount && a.currency !== input.disputeAmount.currency && !source.toUpperCase().includes(a.currency)) {
      issues.push({ code: "currency_mismatch", message: `${a.currency} differs from the disputed currency ${input.disputeAmount.currency}.` });
    }
  }

  // Tracking numbers must appear in the text (ignoring spaces and dashes).
  for (const t of brief.trackingNumbers) {
    if (!t.trim() || !sourceCompact.includes(compact(t))) {
      issues.push({ code: "unsupported_tracking", message: `Tracking number "${t}" does not appear in the buyer text.` });
    }
  }

  // A specific resolution must be backed by the buyer's words (Nano was seen inventing "refund").
  const asked = RESOLUTION_WORDS[brief.requestedResolution];
  if (asked && !asked.test(source)) {
    issues.push({ code: "unsupported_resolution", message: `Requested resolution "${brief.requestedResolution}" is not stated in the buyer text.` });
  }

  if (policy.escalateOnContradictions && brief.contradictions.length) {
    issues.push({ code: "contradictions", message: `Unresolved contradictions: ${brief.contradictions.slice(0, 2).join("; ")}.` });
  }

  const expected = categoryForReason(input.reason);
  if (policy.escalateOnCategoryMismatch && expected !== "other" && brief.category !== expected) {
    issues.push({ code: "category_mismatch", message: `Brief says "${brief.category}" but PayPal's reason is ${input.reason} ("${expected}").` });
  }

  let decision: GateDecision;
  if (target === "local") decision = issues.length ? "ESCALATE_TO_CLOUD" : "ACCEPT_LOCAL";
  else decision = issues.some(isInvalidIssue) ? "FAIL_SAFE" : "ACCEPT_CLOUD";

  return { decision, issues, brief: decision === "FAIL_SAFE" ? null : brief, notes };
}
