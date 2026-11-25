/**
 * PURPOSE
 * Reading disputes from PayPal and keeping our database in step with them (READ-ONLY toward
 * PayPal). Used by the webhook route (automatic path) and the "Sync from PayPal" button (manual
 * path).
 *
 * Disputes API v1 docs: https://developer.paypal.com/docs/api/customer-disputes/v1/
 * - GET /v1/customer/disputes            list (summary items with dispute_id)
 * - GET /v1/customer/disputes/{id}       full details: status, reason, amount, stage, deadlines,
 *                                        messages, disputed_transactions, HATEOAS `links`
 */
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { paypal } from "./paypal";
import type { PayPalDispute } from "./disputes-shared";

// Pure helpers live in disputes-shared.ts (no DB) and are re-exported for existing callers.
export { allowedActions, disputeMessages, type PayPalDispute } from "./disputes-shared";

const date = (s?: string) => (s ? new Date(s) : null);

/** Fetches one dispute's full details from PayPal and upserts it into the database. */
export async function upsertDisputeFromPayPal(disputeId: string) {
  const d = await paypal<PayPalDispute>("GET", `/v1/customer/disputes/${encodeURIComponent(disputeId)}`);
  const tx = d.disputed_transactions?.[0];
  const data = {
    status: d.status,
    stage: d.dispute_life_cycle_stage ?? null,
    reason: d.reason,
    amountValue: d.dispute_amount?.value ?? null,
    amountCurrency: d.dispute_amount?.currency_code ?? null,
    sellerResponseDueAt: date(d.seller_response_due_date),
    buyerResponseDueAt: date(d.buyer_response_due_date),
    transactionId: tx?.seller_transaction_id ?? null,
    buyerName: tx?.buyer?.name ?? null,
    outcome: d.dispute_outcome?.outcome_code ?? null,
    paypalCreatedAt: date(d.create_time),
    paypalUpdatedAt: date(d.update_time),
    raw: d as unknown as Prisma.InputJsonValue,
  };
  return db.dispute.upsert({ where: { id: d.dispute_id }, create: { id: d.dispute_id, ...data }, update: data });
}

/** Lists every dispute PayPal has for this merchant and refreshes each one. Returns the count. */
export async function syncAllDisputes(): Promise<number> {
  const list = await paypal<{ items?: { dispute_id: string }[] }>("GET", "/v1/customer/disputes?page_size=50");
  const items = list.items ?? [];
  for (const item of items) await upsertDisputeFromPayPal(item.dispute_id);
  return items.length;
}
