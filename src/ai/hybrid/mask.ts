/**
 * PURPOSE
 * Deterministic masking of structured personal identifiers before text reaches any model.
 *
 * WHAT IT CATCHES
 * Email addresses, phone numbers (written with separators or a leading +), card-like numbers
 * (13 to 19 digits that pass the Luhn check), and PayPal dispute ids (PP-D-…, PP-R-…).
 *
 * WHAT IT DOES NOT DO
 * It is a supporting safeguard, not a privacy guarantee. Names, street addresses and free-text
 * personal details are NOT detected. Tracking numbers and amounts are deliberately left intact,
 * because the dispute cannot be analysed without them.
 *
 * The same value always gets the same token within one masker, so "[EMAIL_1]" in two messages
 * still refers to the same address.
 */

type Kind = "EMAIL" | "PHONE" | "CARD" | "PAYPAL_ID";

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PAYPAL_ID = /\bPP-[DR]-[A-Z0-9-]{4,}\b/g;
// A digit run of 13–19 digits, optionally split by single spaces or dashes.
const CARD_LIKE = /\b\d(?:[ -]?\d){12,18}\b/g;
// Either "+<digits and separators>" or at least two separator-split groups (e.g. 0712 345 678).
// Requiring separators keeps 10-digit tracking numbers (written without spaces) intact.
const PHONE = /(?:\+\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]\d{3,4}[\s.-]\d{3,4}\b|\+\d{9,14}\b/g;

/** Luhn checksum: true for numbers shaped like real card numbers. */
export function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}

export type MaskCounts = Record<Kind, number>;

export function createMasker() {
  const seen = new Map<string, string>();
  const counts: MaskCounts = { EMAIL: 0, PHONE: 0, CARD: 0, PAYPAL_ID: 0 };

  const token = (kind: Kind, value: string) => {
    const key = `${kind}:${value}`;
    let t = seen.get(key);
    if (!t) {
      counts[kind] += 1;
      t = `[${kind}_${counts[kind]}]`;
      seen.set(key, t);
    }
    return t;
  };

  /** Masks one string. Order matters: emails and PayPal ids before the digit patterns. */
  function mask(text: string): string {
    return text
      .replace(EMAIL, (m) => token("EMAIL", m.toLowerCase()))
      .replace(PAYPAL_ID, (m) => token("PAYPAL_ID", m))
      .replace(CARD_LIKE, (m) => {
        const digits = m.replace(/\D/g, "");
        return luhn(digits) ? token("CARD", digits) : m;
      })
      .replace(PHONE, (m) => token("PHONE", m.replace(/\D/g, "")));
  }

  return { mask, counts: () => ({ ...counts }) };
}

/** Convenience for a single string. */
export function maskPii(text: string): { masked: string; counts: MaskCounts } {
  const m = createMasker();
  const masked = m.mask(text);
  return { masked, counts: m.counts() };
}
