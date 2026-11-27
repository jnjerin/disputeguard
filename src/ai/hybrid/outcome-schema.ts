/**
 * PURPOSE
 * zod schema for a triage outcome as it crosses the browser → server boundary. Inference runs in
 * the browser, so the server treats everything it receives as untrusted input: it validates the
 * shape and sizes here before storing anything, and never acts on it (the outcome is a record for
 * the merchant to read, not an instruction).
 */
import { z } from "zod";
import { BriefOutput, CASE_BRIEF_VERSION } from "./brief";
import type { TriageOutcome } from "./router";
import { ROUTING_MODES } from "./types";

const DECISIONS = ["ACCEPT_LOCAL", "ACCEPT_CLOUD", "ESCALATE_TO_CLOUD", "FAIL_SAFE"] as const;
const SOURCES = ["on_device", "in_cloud", "unknown"] as const;
const AVAILABILITY = ["available", "downloadable", "downloading", "unavailable", "unsupported"] as const;
const RAW_LIMIT = 4000;

const Issue = z.object({ code: z.string().max(50), message: z.string().max(600) });

const Attempt = z.object({
  target: z.enum(["local", "cloud"]),
  source: z.enum(SOURCES),
  ms: z.number().nonnegative(),
  model: z.string().max(100),
  ok: z.boolean(),
  decision: z.enum(DECISIONS).nullable(),
  issues: z.array(Issue).max(40),
  error: z.string().max(600).nullable(),
  // Default keeps records saved before normalization existed (Nov 27) valid.
  normalized: z.array(z.string().max(200)).max(30).default([]),
  raw: z.string().max(RAW_LIMIT),
});

export const TriageRecord = z.object({
  mode: z.enum(ROUTING_MODES as [string, ...string[]]),
  policyVersion: z.string().max(50),
  promptVersion: z.string().max(50),
  availability: z.enum(AVAILABILITY).nullable(),
  preflight: z.array(Issue).max(10),
  attempts: z.array(Attempt).max(4),
  decision: z.enum(DECISIONS),
  brief: BriefOutput.extend({ schemaVersion: z.literal(CASE_BRIEF_VERSION), promptVersion: z.string().max(50) }).nullable(),
  briefSource: z.enum(SOURCES).nullable(),
  escalated: z.boolean(),
  escalationReasons: z.array(Issue).max(40),
  escalationSucceeded: z.boolean().nullable(),
  needsHumanReview: z.boolean(),
  error: z.string().max(1200).nullable(),
  sentToCloud: z.array(z.string().max(300)).max(10),
  totalMs: z.number().nonnegative(),
});

/** Shortens raw model text so the record stays small enough to send and store. */
export function trimForStorage(t: TriageOutcome): TriageOutcome {
  return {
    ...t,
    attempts: t.attempts.map((a) => ({ ...a, raw: a.raw.slice(0, RAW_LIMIT), error: a.error?.slice(0, 600) ?? null })),
    error: t.error?.slice(0, 1200) ?? null,
  };
}
