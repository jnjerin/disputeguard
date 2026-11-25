/**
 * PURPOSE
 * SERVER-ONLY read access to a case (dispute record, capture record, evidence files), for both
 * kinds of case behind one interface:
 * - demo cases (ids DEMO-nnnn): synthetic fixtures + files in evidence-samples/; no DB, no PayPal;
 * - real sandbox disputes: Postgres + PayPal, only when ENABLE_PAYPAL_CONSOLE=true.
 * Everything here is read-only. It backs the /api/cases/* routes the browser-side agent calls as
 * its tools, so the browser never holds PayPal credentials or database access.
 */
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { EvidenceMeta } from "@/agent/core";
import { demoCaptureRecord, demoDisputeRecord, findDemoCase } from "@/demo/fixtures";
import { paypalConsoleEnabled } from "@/lib/features";

export const DEMO_ID = /^DEMO-\d{4}$/;
/** Ids we accept at all: PayPal dispute ids and demo ids are short and alphanumeric with dashes. */
export const SAFE_ID = /^[A-Za-z0-9-]{1,64}$/;

const SAMPLES = resolve(process.cwd(), "evidence-samples");
const mimeOf = (f: string) => (f.endsWith(".pdf") ? "application/pdf" : f.endsWith(".png") ? "image/png" : "image/jpeg");

export type CaseBundle = { id: string; isDemo: boolean; dispute: Record<string, unknown>; evidence: EvidenceMeta[] };

/** Thrown for ids that are malformed or not available on this deployment. */
export class CaseNotFound extends Error {}

function demoEvidence(files: string[]): EvidenceMeta[] {
  return files.map((f, i) => ({ id: `ev${i + 1}`, filename: f, mimeType: mimeOf(f), size: statSync(resolve(SAMPLES, f)).size }));
}

function assertRealAllowed(id: string) {
  if (!SAFE_ID.test(id) || !paypalConsoleEnabled()) throw new CaseNotFound(id);
}

export async function loadCase(id: string): Promise<CaseBundle> {
  if (DEMO_ID.test(id)) {
    const c = findDemoCase(id);
    if (!c) throw new CaseNotFound(id);
    return { id, isDemo: true, dispute: demoDisputeRecord(c), evidence: demoEvidence(c.evidence) };
  }
  assertRealAllowed(id);
  const { db } = await import("@/lib/db");
  const d = await db.dispute.findUnique({ where: { id }, include: { evidence: { select: { id: true, filename: true, mimeType: true, size: true }, orderBy: { createdAt: "asc" } } } });
  if (!d) throw new CaseNotFound(id);
  return { id, isDemo: false, dispute: d.raw as Record<string, unknown>, evidence: d.evidence };
}

export async function loadTransaction(id: string): Promise<unknown> {
  if (DEMO_ID.test(id)) {
    const c = findDemoCase(id);
    if (!c) throw new CaseNotFound(id);
    return demoCaptureRecord(c);
  }
  assertRealAllowed(id);
  const { db } = await import("@/lib/db");
  const d = await db.dispute.findUnique({ where: { id }, select: { transactionId: true } });
  if (!d) throw new CaseNotFound(id);
  // The seller transaction id of a PayPal checkout payment is its capture id.
  if (!d.transactionId) return { note: "No seller transaction id on this dispute." };
  const { paypal } = await import("@/lib/paypal");
  try {
    return await paypal("GET", `/v2/payments/captures/${encodeURIComponent(d.transactionId)}`);
  } catch (e) {
    return { note: `Capture record not available: ${(e as Error).message.slice(0, 200)}` };
  }
}

export async function loadEvidenceFile(id: string, evidenceId: string): Promise<{ mimeType: string; data: Buffer }> {
  if (!SAFE_ID.test(evidenceId)) throw new CaseNotFound(evidenceId);
  if (DEMO_ID.test(id)) {
    const c = findDemoCase(id);
    const meta = c ? demoEvidence(c.evidence).find((e) => e.id === evidenceId) : undefined;
    if (!meta) throw new CaseNotFound(evidenceId);
    return { mimeType: meta.mimeType, data: readFileSync(resolve(SAMPLES, meta.filename)) };
  }
  assertRealAllowed(id);
  const { db } = await import("@/lib/db");
  const e = await db.evidence.findFirst({ where: { id: evidenceId, disputeId: id } });
  if (!e) throw new CaseNotFound(evidenceId);
  return { mimeType: e.mimeType, data: Buffer.from(e.data) };
}
