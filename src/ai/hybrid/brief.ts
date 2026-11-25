/**
 * PURPOSE
 * The case brief: the structured triage of a dispute that the local model (Gemini Nano) produces
 * first, and the cloud model produces when the local result is not good enough.
 *
 * Versioned: `CASE_BRIEF_VERSION` changes whenever the shape changes, and every stored brief
 * carries it, so eval results from different versions are never mixed up.
 *
 * Defined twice on purpose, like the verdict: as zod (we validate every reply) and as JSON Schema
 * (sent to the model as Chrome's `responseConstraint` and Gemini's `responseJsonSchema`).
 * Fields are limited to what a PayPal dispute's buyer text can actually support.
 */
import { z } from "zod";

export const CASE_BRIEF_VERSION = "case-brief/v1";

export const CATEGORIES = ["item_not_received", "not_as_described", "unauthorized", "billing_or_duplicate", "refund_or_cancellation", "other"] as const;
export const DATE_MEANINGS = ["purchase", "shipment", "delivery", "contact", "other"] as const;
export const AMOUNT_MEANINGS = ["price", "refund_requested", "other"] as const;
export const RESOLUTIONS = ["refund", "partial_refund", "replacement", "cancel", "other", "unknown"] as const;

/** What the model must return. */
export const BriefOutput = z.object({
  category: z.enum(CATEGORIES),
  buyerClaims: z.array(z.object({ claim: z.string().min(1), supportingText: z.string() })),
  dates: z.array(z.object({ date: z.string(), meaning: z.enum(DATE_MEANINGS), supportingText: z.string() })),
  amounts: z.array(z.object({ value: z.string(), currency: z.string(), meaning: z.enum(AMOUNT_MEANINGS), supportingText: z.string() })),
  trackingNumbers: z.array(z.string()),
  requestedResolution: z.enum(RESOLUTIONS),
  missingInformation: z.array(z.string()),
  contradictions: z.array(z.string()),
});
export type BriefOutput = z.infer<typeof BriefOutput>;

/** A brief as stored and shown: the model output plus provenance. */
export type CaseBrief = BriefOutput & { schemaVersion: typeof CASE_BRIEF_VERSION; promptVersion: string };

const str = { type: "string" };
const arr = (items: object) => ({ type: "array", items });
const obj = (properties: Record<string, object>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });

export const BRIEF_JSON_SCHEMA = obj({
  category: { type: "string", enum: [...CATEGORIES] },
  buyerClaims: arr(obj({ claim: str, supportingText: { type: "string", description: "exact words copied from the buyer text" } })),
  dates: arr(obj({ date: { type: "string", description: "YYYY-MM-DD" }, meaning: { type: "string", enum: [...DATE_MEANINGS] }, supportingText: str })),
  amounts: arr(obj({ value: { type: "string", description: "plain number, e.g. 899.00" }, currency: { type: "string", description: "ISO code, e.g. USD" }, meaning: { type: "string", enum: [...AMOUNT_MEANINGS] }, supportingText: str })),
  trackingNumbers: arr(str),
  requestedResolution: { type: "string", enum: [...RESOLUTIONS] },
  missingInformation: arr(str),
  contradictions: arr(str),
});

/** The category PayPal's own reason code implies, used as a consistency check. */
export function categoryForReason(reason: string): (typeof CATEGORIES)[number] {
  switch (reason) {
    case "MERCHANDISE_OR_SERVICE_NOT_RECEIVED":
      return "item_not_received";
    case "MERCHANDISE_OR_SERVICE_NOT_AS_DESCRIBED":
      return "not_as_described";
    case "UNAUTHORISED":
      return "unauthorized";
    case "DUPLICATE_TRANSACTION":
    case "INCORRECT_AMOUNT":
    case "PAYMENT_BY_OTHER_MEANS":
      return "billing_or_duplicate";
    case "CREDIT_NOT_PROCESSED":
    case "CANCELED_RECURRING_BILLING":
      return "refund_or_cancellation";
    default:
      return "other";
  }
}
