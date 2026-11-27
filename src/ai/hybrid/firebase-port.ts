/**
 * PURPOSE
 * The Firebase AI Logic implementation of TriagePort: the only place the triage pipeline calls
 * the SDK. Browser-only.
 *
 * - target "local" → InferenceMode.ONLY_ON_DEVICE (Gemini Nano in Chrome; JSON constrained with
 *   Chrome's `responseConstraint`). This mode never falls back to the cloud.
 * - target "cloud" → InferenceMode.ONLY_IN_CLOUD (Gemini via the Gemini Developer API; JSON
 *   constrained with `responseJsonSchema`).
 * The reported source is `response.inferenceSource` from the SDK, never assumed from the mode.
 * Latency is measured here around the SDK call. Every call has a timeout so a stuck download or
 * network call surfaces as an error instead of hanging the UI.
 */
import { getGenerativeModel, InferenceMode, InferenceSource as SdkSource } from "firebase/ai";
import { CLOUD_MODEL, getFirebaseAI } from "@/ai/firebase/client";
import { describeAiError } from "@/ai/firebase/errors";
import type { InferenceSource, LocalAvailability, ModelCallResult, Target, TriagePort } from "./types";

export const LOCAL_MODEL_LABEL = "gemini-nano (Chrome built-in)";

const TIMEOUT_MS: Record<Target, number> = { local: 120_000, cloud: 60_000 };

/** Chrome's Prompt API global; only read to report availability. */
type LanguageModelGlobal = { availability: () => Promise<string> };

export function toSource(s: string | undefined): InferenceSource {
  if (s === SdkSource.ON_DEVICE) return "on_device";
  if (s === SdkSource.IN_CLOUD) return "in_cloud";
  return "unknown";
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export async function localAvailability(): Promise<LocalAvailability> {
  const lm = (globalThis as { LanguageModel?: LanguageModelGlobal }).LanguageModel;
  if (!lm) return "unsupported";
  const a = await lm.availability();
  return a === "available" || a === "downloadable" || a === "downloading" || a === "unavailable" ? a : "unavailable";
}

/**
 * Starts (or waits for) the on-device model download. Chrome only allows this after a user
 * gesture, so call it from a click handler. `onProgress` receives 0..1.
 */
export async function prepareLocalModel(onProgress: (p: number) => void): Promise<void> {
  const model = getGenerativeModel(getFirebaseAI(), { mode: InferenceMode.ONLY_ON_DEVICE, inCloudParams: { model: CLOUD_MODEL } });
  await model.initializeDeviceModel(onProgress);
}

export const firebaseTriagePort: TriagePort = {
  localAvailability,

  async generate(target, prompt, jsonSchema): Promise<ModelCallResult> {
    const model = getGenerativeModel(getFirebaseAI(), {
      mode: target === "local" ? InferenceMode.ONLY_ON_DEVICE : InferenceMode.ONLY_IN_CLOUD,
      onDeviceParams: { promptOptions: { responseConstraint: jsonSchema } },
      inCloudParams: {
        model: CLOUD_MODEL,
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: jsonSchema as Record<string, unknown> },
      },
    });
    const started = performance.now();
    // Errors are rethrown as one actionable sentence (+ original code/status); the router records it.
    const result = await withTimeout(model.generateContent(prompt), TIMEOUT_MS[target], target === "local" ? "On-device inference" : "Cloud inference").catch((e: unknown) => {
      throw new Error(describeAiError(e));
    });
    const ms = Math.round(performance.now() - started);
    const source = toSource(result.response.inferenceSource);
    return { text: result.response.text(), source, ms, model: source === "on_device" ? LOCAL_MODEL_LABEL : CLOUD_MODEL };
  },
};
