/**
 * PURPOSE
 * Pure helpers that read buyer-written text out of a PayPal dispute record
 * (GET /v1/customer/disputes/{id}). No database, no network, so they run in the browser,
 * on the server and in tests. Buyer text is UNTRUSTED data everywhere it is used.
 */

type Message = { posted_by?: string; time_posted?: string; content?: string };

/** Buyer messages, oldest first. Seller messages are excluded. */
export function buyerMessages(dispute: Record<string, unknown>): { postedAt: string; text: string }[] {
  const msgs = (dispute.messages as Message[] | undefined) ?? [];
  return msgs
    .filter((m) => m?.posted_by !== "SELLER" && typeof m?.content === "string" && m.content.trim().length > 0)
    .map((m) => ({ postedAt: String(m.time_posted ?? ""), text: String(m.content) }))
    .sort((a, b) => a.postedAt.localeCompare(b.postedAt));
}

/** Collects free text the buyer wrote anywhere in the dispute (messages, notes, descriptions). */
export function buyerTexts(dispute: Record<string, unknown>): string[] {
  const out: string[] = buyerMessages(dispute).map((m) => m.text);
  const walk = (v: unknown, key = "") => {
    if (typeof v === "string") {
      if (/note|comment|description|explanation/i.test(key) && v.length > 3) out.push(v);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (k !== "messages" && k !== "links") walk(x, k);
  };
  walk(dispute);
  return [...new Set(out)];
}

/** Item descriptions on the disputed transactions. */
export function itemDescriptions(dispute: Record<string, unknown>): string[] {
  const txs = (dispute.disputed_transactions as { items?: { item_description?: string; item_name?: string }[] }[] | undefined) ?? [];
  return txs.flatMap((t) => (t.items ?? []).map((i) => i.item_description ?? i.item_name ?? "")).filter(Boolean);
}
