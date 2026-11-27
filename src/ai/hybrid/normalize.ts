/**
 * PURPOSE
 * Deterministic clean-up of harmless formatting slips in a model's case brief, applied after the
 * schema check and before the quality gate.
 *
 * WHY
 * In live tests Gemini Nano wrote amounts as "$899.00" even though the schema says "plain number".
 * The fact was right; only the format was off. Without this step the gate escalated every such
 * brief to the cloud, which made the on-device path look useless for no real reason.
 *
 * RULES (conservative on purpose)
 * - Only the FORMAT is changed, never the meaning: a currency symbol, a trailing/leading ISO code
 *   that matches the stated currency, thousands separators, surrounding spaces, letter case.
 * - Nothing is inferred: a "$" never becomes "USD"; an empty currency stays empty (and fails).
 * - Every change is returned as a human-readable note, stored with the attempt, so a reviewer can
 *   see exactly what was cleaned up. The gate then checks the cleaned value against the buyer's
 *   text like any other value, so normalization can never make an invented amount pass.
 */
import type { BriefOutput } from "./brief";

/** Currency symbols and short prefixes models put in front of amounts. */
const SYMBOLS = /^(?:[$€£¥₦₹]|US\$|KSh|Ksh|R)\s*/;
const PLAIN = /^\d+(?:\.\d{1,2})?$/;
const THOUSANDS = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/;

/** Returns a cleaned amount string, or the input unchanged if it is not a simple formatting slip. */
export function normalizeAmount(value: string, currency: string): string {
  let v = value.trim();
  const code = currency.trim().toUpperCase();
  if (code && v.toUpperCase().startsWith(code)) v = v.slice(code.length).trim();
  if (code && v.toUpperCase().endsWith(code)) v = v.slice(0, -code.length).trim();
  v = v.replace(SYMBOLS, "").trim();
  if (THOUSANDS.test(v)) v = v.replace(/,/g, "");
  return PLAIN.test(v) ? v : value;
}

export type Normalized = { brief: BriefOutput; notes: string[] };

/** Cleans formatting in a schema-valid brief. Pure: returns a new object and the list of changes. */
export function normalizeBrief(brief: BriefOutput): Normalized {
  const notes: string[] = [];
  const amounts = brief.amounts.map((a) => {
    const currency = a.currency.trim().toUpperCase();
    const value = normalizeAmount(a.value, currency);
    if (value !== a.value) notes.push(`amount "${a.value}" → "${value}"`);
    if (currency !== a.currency) notes.push(`currency "${a.currency}" → "${currency}"`);
    return { ...a, value, currency };
  });
  const dates = brief.dates.map((d) => {
    const date = d.date.trim();
    if (date !== d.date) notes.push(`date "${d.date}" → "${date}"`);
    return { ...d, date };
  });
  const trackingNumbers = brief.trackingNumbers.map((t) => t.trim()).filter(Boolean);
  if (trackingNumbers.length !== brief.trackingNumbers.length || trackingNumbers.some((t, i) => t !== brief.trackingNumbers[i])) {
    notes.push("tracking numbers trimmed");
  }
  return { brief: { ...brief, amounts, dates, trackingNumbers }, notes };
}
