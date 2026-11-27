/**
 * PURPOSE
 * Unit tests for brief normalization: harmless formatting is cleaned, anything that needs a guess
 * is left alone (so the quality gate still rejects it).
 */
import { describe, expect, it } from "vitest";
import { normalizeAmount, normalizeBrief } from "./normalize";
import { GOOD_BRIEF } from "./test-fixtures";

describe("normalizeAmount", () => {
  it.each([
    ["$899.00", "USD", "899.00"],
    ["899.00 USD", "USD", "899.00"],
    ["USD 899", "USD", "899"],
    ["€ 45.50", "EUR", "45.50"],
    ["KSh 1,500", "KES", "1500"],
    ["1,299.99", "USD", "1299.99"],
    [" 899 ", "USD", "899"],
  ])("cleans %s (%s) to %s", (value, currency, expected) => {
    expect(normalizeAmount(value, currency)).toBe(expected);
  });

  it.each([
    ["about 900", "USD"],
    ["899.999", "USD"],
    ["12,34", "EUR"],
    ["899 EUR", "USD"],
    ["", "USD"],
  ])("leaves %s (%s) unchanged for the gate to reject", (value, currency) => {
    expect(normalizeAmount(value, currency)).toBe(value);
  });
});

describe("normalizeBrief", () => {
  it("returns no notes for an already clean brief", () => {
    expect(normalizeBrief(GOOD_BRIEF)).toEqual({ brief: GOOD_BRIEF, notes: [] });
  });

  it("cleans amounts, currency case, dates and tracking numbers and records each change", () => {
    const { brief, notes } = normalizeBrief({
      ...GOOD_BRIEF,
      amounts: [{ value: "$899.00", currency: "usd", meaning: "price", supportingText: "" }],
      dates: [{ date: " 2026-10-12 ", meaning: "purchase", supportingText: "October 12" }],
      trackingNumbers: [" 1Z999 ", ""],
    });
    expect(brief.amounts[0]).toMatchObject({ value: "899.00", currency: "USD" });
    expect(brief.dates[0]!.date).toBe("2026-10-12");
    expect(brief.trackingNumbers).toEqual(["1Z999"]);
    expect(notes).toHaveLength(4);
  });
});
