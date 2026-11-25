/**
 * PURPOSE
 * Shared synthetic inputs for the hybrid unit tests. All data is invented.
 */
import type { BriefOutput } from "./brief";
import type { TriageInput } from "./prompts";

export const LAPTOP_INPUT: TriageInput = {
  disputeId: "DEMO-T1",
  reason: "MERCHANDISE_OR_SERVICE_NOT_AS_DESCRIBED",
  disputeAmount: { value: "899.00", currency: "USD" },
  createdAt: "2026-10-25T09:00:00.000Z",
  items: ["14-inch laptop"],
  buyerMessages: [
    {
      postedAt: "2026-10-25T09:00:00.000Z",
      text: "I ordered the laptop on October 12. It arrived on October 18 but the screen was cracked. I contacted the seller twice and they haven't responded. I want a refund.",
    },
  ],
};

/** A brief a careful model should produce for LAPTOP_INPUT. */
export const GOOD_BRIEF: BriefOutput = {
  category: "not_as_described",
  buyerClaims: [
    { claim: "The screen arrived cracked", supportingText: "the screen was cracked" },
    { claim: "The seller did not respond to two contacts", supportingText: "I contacted the seller twice and they haven't responded" },
  ],
  dates: [
    { date: "2026-10-12", meaning: "purchase", supportingText: "I ordered the laptop on October 12" },
    { date: "2026-10-18", meaning: "delivery", supportingText: "It arrived on October 18" },
  ],
  amounts: [],
  trackingNumbers: [],
  requestedResolution: "refund",
  missingInformation: ["Photos of the damage"],
  contradictions: [],
};

export const brief = (overrides: Partial<BriefOutput> = {}) => JSON.stringify({ ...GOOD_BRIEF, ...overrides });
