/**
 * PURPOSE
 * The hybrid triage router: decides where the case brief is produced and records why.
 *
 * MODES
 * - FORCE_CLOUD : one cloud call, then the gate.
 * - FORCE_LOCAL : one on-device call, then the gate. It NEVER contacts the cloud: if the on-device
 *                 model is unavailable or its output fails the gate, the result is FAIL_SAFE
 *                 with an actionable message.
 * - AUTO        : preflight → (availability fallback | local call → gate) → explicit cloud
 *                 escalation when needed → gate on the cloud result.
 *
 * TWO DIFFERENT FALLBACKS (kept separate on purpose)
 * - Availability fallback: the device cannot run the local model ("on_device_unavailable").
 * - Quality escalation: the local model ran, but its output failed the deterministic gate. The
 *   escalation is a separate, explicit ONLY_IN_CLOUD call, not the SDK's PREFER_ON_DEVICE mode,
 *   which only knows about availability, not quality.
 *
 * The router depends on the TriagePort interface, never on the Firebase SDK, so every path is
 * unit-tested with a fake port.
 */
import { BRIEF_JSON_SCHEMA, CASE_BRIEF_VERSION, type CaseBrief } from "./brief";
import { BRIEF_PROMPT_VERSION, buildBriefPrompt, type TriageInput } from "./prompts";
import { DEFAULT_POLICY, evaluateBrief, preflight, type GatePolicy } from "./quality-gate";
import type { Attempt, GateDecision, GateIssue, InferenceSource, LocalAvailability, RoutingMode, Target, TriagePort } from "./types";

export type TriageOutcome = {
  mode: RoutingMode;
  policyVersion: string;
  promptVersion: string;
  availability: LocalAvailability | null;
  preflight: GateIssue[];
  attempts: Attempt[];
  decision: GateDecision;
  brief: CaseBrief | null;
  briefSource: InferenceSource | null;
  escalated: boolean;
  escalationReasons: GateIssue[];
  escalationSucceeded: boolean | null;
  needsHumanReview: boolean;
  /** Actionable explanation when the outcome is FAIL_SAFE. */
  error: string | null;
  /** Plain-language list of what content was sent to cloud inference (disclosure). */
  sentToCloud: string[];
  totalMs: number;
};

const errMsg = (e: unknown) => {
  const err = e as { code?: string; message?: string };
  return `${err.code ? `[${err.code}] ` : ""}${err.message ?? String(e)}`.slice(0, 400);
};

const LOCAL_UNAVAILABLE_HELP =
  "Gemini Nano is not ready in this browser. Use Chrome desktop 139 or later, make sure the on-device model has finished downloading, or switch the mode to Auto or Force cloud.";

export async function runTriage(
  input: TriageInput,
  mode: RoutingMode,
  port: TriagePort,
  policy: GatePolicy = DEFAULT_POLICY,
  now: () => number = () => performance.now(),
): Promise<TriageOutcome> {
  const started = now();
  const prompt = buildBriefPrompt(input);
  const attempts: Attempt[] = [];
  const sentToCloud: string[] = [];
  const out: TriageOutcome = {
    mode,
    policyVersion: policy.version,
    promptVersion: BRIEF_PROMPT_VERSION,
    availability: null,
    preflight: [],
    attempts,
    decision: "FAIL_SAFE",
    brief: null,
    briefSource: null,
    escalated: false,
    escalationReasons: [],
    escalationSucceeded: null,
    needsHumanReview: true,
    error: null,
    sentToCloud,
    totalMs: 0,
  };
  const finish = () => ({ ...out, totalMs: Math.round(now() - started) });

  /** One call + gate. Errors become an attempt record, never an exception. */
  const attempt = async (target: Target) => {
    if (target === "cloud") sentToCloud.push(`Masked buyer messages (${input.buyerMessages.length}), item description and PayPal reason/amount, for the case brief`);
    try {
      const r = await port.generate(target, prompt, BRIEF_JSON_SCHEMA);
      const evaluation = evaluateBrief(r.text, input, target, policy);
      const a: Attempt = { target, source: r.source, ms: r.ms, model: r.model, ok: true, decision: evaluation.decision, issues: evaluation.issues, error: null, normalized: evaluation.notes, raw: r.text };
      // A local call must have run on the device. If the SDK says otherwise, do not accept it.
      if (target === "local" && r.source !== "on_device") {
        a.decision = "ESCALATE_TO_CLOUD";
        a.issues = [...a.issues, { code: "local_error", message: `Requested on-device inference but the SDK reported "${r.source}".` }];
      }
      attempts.push(a);
      return { a, evaluation };
    } catch (e) {
      const a: Attempt = { target, source: "unknown", ms: 0, model: "", ok: false, decision: target === "local" ? "ESCALATE_TO_CLOUD" : "FAIL_SAFE", issues: [{ code: target === "local" ? "local_error" : "cloud_error", message: errMsg(e) }], error: errMsg(e), normalized: [], raw: "" };
      attempts.push(a);
      return { a, evaluation: null };
    }
  };

  const accept = (decision: GateDecision, a: Attempt, brief: NonNullable<ReturnType<typeof evaluateBrief>["brief"]>) => {
    out.decision = decision;
    out.brief = { ...brief, schemaVersion: CASE_BRIEF_VERSION, promptVersion: BRIEF_PROMPT_VERSION };
    out.briefSource = a.source;
    out.needsHumanReview = a.issues.length > 0;
  };

  /** Cloud step shared by FORCE_CLOUD and AUTO escalation. */
  const cloudStep = async () => {
    const { a, evaluation } = await attempt("cloud");
    if (evaluation?.brief && a.decision === "ACCEPT_CLOUD") {
      accept("ACCEPT_CLOUD", a, evaluation.brief);
      return true;
    }
    out.decision = "FAIL_SAFE";
    out.error = a.error ? `Cloud inference failed: ${a.error}` : `The cloud brief failed validation: ${a.issues.map((i) => i.message).join(" ")}`;
    return false;
  };

  // ---- FORCE_CLOUD ----
  if (mode === "FORCE_CLOUD") {
    await cloudStep();
    return finish();
  }

  // ---- FORCE_LOCAL and AUTO both start by checking the device ----
  out.availability = await port.localAvailability().catch(() => "unsupported" as const);
  const localReady = out.availability === "available";

  if (mode === "FORCE_LOCAL") {
    if (!localReady) {
      out.error = `${LOCAL_UNAVAILABLE_HELP} (availability: ${out.availability})`;
      return finish();
    }
    const { a, evaluation } = await attempt("local");
    if (evaluation?.brief && a.decision === "ACCEPT_LOCAL") {
      accept("ACCEPT_LOCAL", a, evaluation.brief);
    } else {
      out.decision = "FAIL_SAFE";
      out.error = `The on-device brief did not pass the quality gate and Force local does not escalate to the cloud: ${a.issues.map((i) => i.message).join(" ")}`;
    }
    return finish();
  }

  // ---- AUTO ----
  out.preflight = preflight(input, policy);
  let reasons: GateIssue[] = [];
  if (!localReady) {
    reasons = [{ code: "on_device_unavailable", message: `On-device model not available (${out.availability}); using the cloud.` }];
  } else if (out.preflight.length) {
    reasons = out.preflight;
  } else {
    const { a, evaluation } = await attempt("local");
    if (evaluation?.brief && a.decision === "ACCEPT_LOCAL") {
      accept("ACCEPT_LOCAL", a, evaluation.brief);
      return finish();
    }
    reasons = a.issues;
  }

  out.escalated = true;
  out.escalationReasons = reasons;
  out.escalationSucceeded = await cloudStep();
  return finish();
}
