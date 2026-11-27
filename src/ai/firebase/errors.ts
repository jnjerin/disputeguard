/**
 * PURPOSE
 * Turns Firebase AI Logic / Chrome errors into one sentence a merchant (or a judge) can act on,
 * keeping the original code and HTTP status for debugging. Pure: no SDK import, unit-tested.
 *
 * Inputs are whatever was thrown: an AIError (`code` like "fetch-error", `customErrorData.status`),
 * a Chrome DOMException from the on-device model, our own timeout Error, or anything else.
 */

type Thrown = { code?: unknown; name?: unknown; message?: unknown; customErrorData?: { status?: unknown } };

export type ExplainedError = {
  /** Short category, stable for the UI and logs. */
  kind: "quota" | "app_check" | "api_not_enabled" | "network" | "timeout" | "on_device" | "config" | "model_output" | "other";
  /** One actionable sentence. */
  text: string;
  /** The original code/status/message, trimmed, for the details line. */
  detail: string;
};

export function explainAiError(e: unknown): ExplainedError {
  const err = (e ?? {}) as Thrown;
  const code = typeof err.code === "string" ? err.code.replace(/^AI\//, "") : "";
  const name = typeof err.name === "string" ? err.name : "";
  const message = typeof err.message === "string" ? err.message : String(e);
  const status = typeof err.customErrorData?.status === "number" ? err.customErrorData.status : statusIn(message);
  const detail = [code && `[${code}]`, status && `HTTP ${status}`, message.slice(0, 300)].filter(Boolean).join(" ");
  const m = message.toLowerCase();

  if (status === 429 || m.includes("quota") || m.includes("resource_exhausted") || m.includes("rate limit")) {
    return { kind: "quota", detail, text: "The cloud model's free usage limit was reached. Wait a minute and retry, or use Force local on a device with Gemini Nano." };
  }
  if (code === "api-not-enabled") {
    return { kind: "api_not_enabled", detail, text: "Firebase AI Logic is not enabled for this Firebase project. Enable it (Gemini Developer API) in the Firebase console." };
  }
  if (m.includes("app check") || m.includes("appcheck") || (status === 401 || status === 403)) {
    return { kind: "app_check", detail, text: "The request was refused by App Check. On localhost, register this browser's debug token in the Firebase console; on a deployed site, check the reCAPTCHA Enterprise key and domain." };
  }
  if (m.includes("timed out")) {
    return { kind: "timeout", detail, text: `${message.slice(0, 120)}. The model may still be loading; retry once, or switch mode.` };
  }
  if (code === "fetch-error" || m.includes("failed to fetch") || m.includes("network")) {
    return { kind: "network", detail, text: "Could not reach the cloud model. Check the internet connection and retry; on-device triage still works offline." };
  }
  if (code === "unsupported" || name === "NotSupportedError" || name === "NotAllowedError" || m.includes("on-device") || m.includes("languagemodel")) {
    return { kind: "on_device", detail, text: "Gemini Nano could not run in this browser. Use Chrome desktop with the on-device model downloaded, or switch to Auto or Force cloud." };
  }
  if (code.startsWith("no-") || m.includes("not configured")) {
    return { kind: "config", detail, text: "The Firebase configuration is incomplete. Fill in the NEXT_PUBLIC_FIREBASE_* values in .env.local and restart the dev server." };
  }
  if (code === "parse-failed" || code === "response-error") {
    return { kind: "model_output", detail, text: "The model returned a response that could not be used (blocked or empty). Retry, or decide manually." };
  }
  return { kind: "other", detail, text: message.slice(0, 200) || "Unknown error." };
}

/** The HTTP status in SDK messages like "Error fetching from …: [429 ] …". */
function statusIn(message: string): number | null {
  const m = /\[(\d{3})\s*[^\]]*\]/.exec(message);
  return m ? Number(m[1]) : null;
}

/** "Text (details)" for places that show a single string, like stored attempt errors. */
export const describeAiError = (e: unknown) => {
  const x = explainAiError(e);
  return x.kind === "other" ? x.detail : `${x.text} (${x.detail})`;
};
