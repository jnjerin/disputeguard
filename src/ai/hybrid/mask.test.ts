/**
 * PURPOSE
 * Unit tests for deterministic PII masking: what it must hide, and what it must leave alone
 * (tracking numbers, amounts, dates) because the dispute cannot be analysed without them.
 */
import { describe, expect, it } from "vitest";
import { createMasker, luhn, maskPii } from "./mask";

describe("maskPii", () => {
  it("masks emails, phones, card numbers and PayPal dispute ids", () => {
    const { masked, counts } = maskPii(
      "Email me at Jane.Doe@example.com or call +254 712 345 678. Card 4111 1111 1111 1111. Case PP-D-12345-ABCD.",
    );
    expect(masked).not.toMatch(/example\.com|712 345|4111|PP-D-12345/);
    expect(masked).toContain("[EMAIL_1]");
    expect(masked).toContain("[PHONE_1]");
    expect(masked).toContain("[CARD_1]");
    expect(masked).toContain("[PAYPAL_ID_1]");
    expect(counts).toEqual({ EMAIL: 1, PHONE: 1, CARD: 1, PAYPAL_ID: 1 });
  });

  it("keeps tracking numbers, amounts and dates intact", () => {
    const text = "DHL tracking 1234567890 and UPS 1Z999AA10123456784. Paid $899.00 on 2026-10-12, delivered October 18.";
    expect(maskPii(text).masked).toBe(text);
  });

  it("does not mask long digit runs that fail the Luhn check (e.g. USPS tracking)", () => {
    const usps = "9400111899223857264837";
    expect(maskPii(`Tracking ${usps}`).masked).toContain(usps);
  });

  it("gives the same value the same token across calls of one masker", () => {
    const m = createMasker();
    expect(m.mask("a@b.co")).toBe("[EMAIL_1]");
    expect(m.mask("again A@B.CO, and c@d.co")).toBe("again [EMAIL_1], and [EMAIL_2]");
  });

  it("luhn validates known numbers", () => {
    expect(luhn("4111111111111111")).toBe(true);
    expect(luhn("4111111111111112")).toBe(false);
  });
});
