/**
 * PURPOSE
 * Pure helpers over a PayPal dispute record, with no database or network dependency, so the
 * no-login demo can use them without Prisma. `src/lib/disputes.ts` re-exports them for the
 * real console.
 */

/** The subset of the PayPal dispute body we read. The full body is stored as `raw`. */
export type PayPalDispute = {
  dispute_id: string;
  create_time?: string;
  update_time?: string;
  reason: string;
  status: string;
  dispute_life_cycle_stage?: string;
  dispute_channel?: string;
  dispute_amount?: { currency_code: string; value: string };
  seller_response_due_date?: string;
  buyer_response_due_date?: string;
  dispute_outcome?: { outcome_code?: string };
  disputed_transactions?: {
    seller_transaction_id?: string;
    buyer_transaction_id?: string;
    buyer?: { name?: string };
    items?: { item_description?: string; item_name?: string }[];
  }[];
  messages?: { posted_by: string; time_posted: string; content: string }[];
  offer?: unknown;
  links?: { href: string; rel: string; method: string }[];
  allowed_response_options?: Record<string, unknown>;
};

/**
 * Which actions PayPal currently allows on this dispute, read from its HATEOAS `links`.
 * The UI only shows a button when the matching link exists, so we never offer an action that
 * PayPal would reject at this stage.
 */
export function allowedActions(raw: unknown): Set<string> {
  const links = (raw as PayPalDispute | null)?.links ?? [];
  // PayPal's docs show both "send-message" and "send_message" styles; normalise to underscores.
  return new Set(links.map((l) => l.rel.toLowerCase().replace(/-/g, "_")));
}

/** Messages posted on the dispute (buyer and seller), oldest first. Buyer text is UNTRUSTED. */
export function disputeMessages(raw: unknown) {
  return [...((raw as PayPalDispute | null)?.messages ?? [])].sort((a, b) => a.time_posted.localeCompare(b.time_posted));
}
