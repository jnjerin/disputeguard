/**
 * PURPOSE
 * Domain types for hybrid (on-device + cloud) inference. These are DisputeGuard's own types, not
 * Firebase SDK types, so the routing policy, quality gate and tests do not depend on the SDK.
 * The only file that translates between these and Firebase AI Logic is `firebase-port.ts`.
 */

/** What the merchant (or a judge) asked for. Explicit and reproducible. */
export type RoutingMode = "AUTO" | "FORCE_LOCAL" | "FORCE_CLOUD";
export const ROUTING_MODES: RoutingMode[] = ["AUTO", "FORCE_LOCAL", "FORCE_CLOUD"];

/** Where a call was asked to run. */
export type Target = "local" | "cloud";

/**
 * Where a call actually ran, as reported by the Firebase AI Logic SDK
 * (`response.inferenceSource`, values "on_device" | "in_cloud" in firebase 13.x).
 * "unknown" means the SDK did not report it; we never fill it in ourselves.
 */
export type InferenceSource = "on_device" | "in_cloud" | "unknown";

/** Chrome's on-device model state (LanguageModel.availability()), or "unsupported" if absent. */
export type LocalAvailability = "available" | "downloadable" | "downloading" | "unavailable" | "unsupported";

/** One finished model call. `ms` is measured by us around the SDK call. */
export type ModelCallResult = {
  text: string;
  source: InferenceSource;
  ms: number;
  model: string;
};

/** The seam between routing logic and the SDK; tests pass a fake. */
export interface TriagePort {
  localAvailability(): Promise<LocalAvailability>;
  /** Structured generation constrained by `jsonSchema` on the given target. Throws on failure. */
  generate(target: Target, prompt: string, jsonSchema: object): Promise<ModelCallResult>;
}

/** Final outcome of the quality gate for one result. */
export type GateDecision = "ACCEPT_LOCAL" | "ACCEPT_CLOUD" | "ESCALATE_TO_CLOUD" | "FAIL_SAFE";

/** A machine-readable reason, with a human sentence for the UI. */
export type GateIssue = {
  code:
    | "input_too_long"
    | "too_many_messages"
    | "injection_suspected"
    | "on_device_unavailable"
    | "local_error"
    | "invalid_json"
    | "schema_invalid"
    | "missing_claims"
    | "invalid_date"
    | "invalid_amount"
    | "currency_mismatch"
    | "untraceable_claim"
    | "unsupported_tracking"
    | "unsupported_amount"
    | "unsupported_date"
    | "unsupported_resolution"
    | "contradictions"
    | "category_mismatch"
    | "cloud_error";
  message: string;
};

/** One attempt in the pipeline, kept for the UI and the eval log. */
export type Attempt = {
  target: Target;
  source: InferenceSource;
  ms: number;
  model: string;
  ok: boolean;
  decision: GateDecision | null;
  issues: GateIssue[];
  error: string | null;
  /** Formatting the gate cleaned up before checking (e.g. `amount "$899.00" → "899.00"`). */
  normalized: string[];
  /** The raw model text, so a reviewer can see what was rejected. */
  raw: string;
};
