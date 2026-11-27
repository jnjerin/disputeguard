/**
 * PURPOSE
 * Unit tests for turning Firebase AI Logic / Chrome errors into actionable sentences.
 * The error objects mimic the shapes the SDK throws (code, customErrorData.status, message).
 */
import { describe, expect, it } from "vitest";
import { describeAiError, explainAiError } from "./errors";

describe("explainAiError", () => {
  it.each([
    [{ code: "fetch-error", message: "AI: Error fetching from https://x: [429 ] Resource exhausted", customErrorData: { status: 429 } }, "quota"],
    [{ code: "fetch-error", message: "AI: Error fetching from https://x: [429 Too Many Requests] quota" }, "quota"],
    [{ code: "api-not-enabled", message: "The Firebase AI SDK requires the Firebase AI API" }, "api_not_enabled"],
    [{ code: "fetch-error", message: "[403 ] Forbidden", customErrorData: { status: 403 } }, "app_check"],
    [{ message: "App Check token is invalid" }, "app_check"],
    [new Error("Cloud inference timed out after 60s"), "timeout"],
    [{ code: "fetch-error", message: "TypeError: Failed to fetch" }, "network"],
    [{ name: "NotSupportedError", message: "The model is not available" }, "on_device"],
    [new Error("Firebase is not configured: fill in NEXT_PUBLIC_FIREBASE_API_KEY= in .env.local"), "config"],
    [{ code: "response-error", message: "Response was blocked due to SAFETY" }, "model_output"],
    [new Error("something odd"), "other"],
  ])("classifies %o as %s", (e, kind) => {
    expect(explainAiError(e).kind).toBe(kind);
  });

  it("keeps the original code and status in the detail", () => {
    const x = explainAiError({ code: "AI/fetch-error", message: "boom", customErrorData: { status: 503 } });
    expect(x.detail).toBe("[fetch-error] HTTP 503 boom");
  });

  it("copes with non-Error values", () => {
    expect(explainAiError("plain string").text).toBe("plain string");
    expect(explainAiError(undefined).kind).toBe("other");
  });
});

describe("describeAiError", () => {
  it("combines the sentence and the detail", () => {
    expect(describeAiError({ code: "fetch-error", message: "[429 ] x", customErrorData: { status: 429 } })).toMatch(/^The cloud model's free usage limit .* \(\[fetch-error\] HTTP 429/);
  });
});
