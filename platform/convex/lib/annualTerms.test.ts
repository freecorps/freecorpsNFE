import { describe, expect, it } from "vite-plus/test";
import {
  addMonths,
  assertTermShape,
  refundCents,
  remainingMonths,
  rescissionCents,
  termEndsAt,
  termMonthAt,
  termMonthIndex,
  termMonthStart,
  upgradeCents,
  usedMonths,
  withinWithdrawal,
} from "./annualTerms";
import { PLATFORM_PLANS } from "./planCatalog";
import { termRescission } from "./planTerms";

const { intermediate, large } = PLATFORM_PLANS;
const term = (year: number, month: number) => {
  const startsAt = Date.UTC(year, month, 1);
  return { startsAt, endsAt: termEndsAt(startsAt) };
};
const refundAt = (now: number, purchasedAt = Date.UTC(2027, 0, 1)) =>
  refundCents({
    paidAnnualCents: intermediate.annualCents,
    monthlyCents: intermediate.monthlyCents,
    usedMonths: usedMonths(term(2027, 0), now),
    withinWithdrawal: withinWithdrawal(purchasedAt, now),
  });

describe("annual catalog", () => {
  it("prices 12 months for the price of 10 on the paid tiers only", () => {
    expect(intermediate.annualCents).toBe(10 * intermediate.monthlyCents);
    expect(large.annualCents).toBe(10 * large.monthlyCents);
    expect("annualCents" in PLATFORM_PLANS.free).toBe(false);
  });
});

describe("annual term in civil UTC months", () => {
  it("counts the current month as used and as remaining, across December", () => {
    const december = term(2026, 11);
    expect(usedMonths(december, Date.UTC(2026, 11, 1))).toBe(1);
    expect(remainingMonths(december, Date.UTC(2026, 11, 1))).toBe(12);
    expect(usedMonths(december, Date.UTC(2026, 11, 31, 23, 59, 59, 999))).toBe(1);
    expect(usedMonths(december, Date.UTC(2027, 0, 1))).toBe(2);
    expect(remainingMonths(december, Date.UTC(2027, 0, 15))).toBe(11);
    expect(usedMonths(december, Date.UTC(2027, 10, 30))).toBe(12);
    expect(remainingMonths(december, Date.UTC(2027, 10, 30))).toBe(1);
    expect(usedMonths(december, december.endsAt)).toBe(12);
    expect(remainingMonths(december, december.endsAt)).toBe(0);
  });
});

describe("annual term from any instant to its anniversary", () => {
  const months = (start: number) =>
    Array.from({ length: 13 }, (_, index) => termMonthStart(start, index));

  it("keeps the 31st through short months, without drifting, and ends on January 31", () => {
    const start = Date.UTC(2027, 0, 31, 10);
    expect(months(start).slice(0, 4)).toEqual([
      start,
      Date.UTC(2027, 1, 28, 10),
      Date.UTC(2027, 2, 31, 10),
      Date.UTC(2027, 3, 30, 10),
    ]);
    expect(termEndsAt(start)).toBe(Date.UTC(2028, 0, 31, 10));
    // In a leap year February keeps its 29th.
    expect(addMonths(Date.UTC(2028, 0, 31, 10), 1)).toBe(Date.UTC(2028, 1, 29, 10));
  });

  it("turns each term month exactly at its start, not a millisecond before", () => {
    const start = Date.UTC(2026, 9, 15, 14, 30);
    const end = termEndsAt(start);
    expect(termMonthIndex(start, start - 1)).toBe(-1);
    expect(termMonthIndex(start, start)).toBe(0);
    const february = Date.UTC(2027, 1, 15, 14, 30);
    expect(termMonthIndex(start, february - 1)).toBe(3);
    expect(termMonthIndex(start, february)).toBe(4);
    expect(termMonthAt(start, february - 1)).toEqual({
      index: 3,
      startsAt: Date.UTC(2027, 0, 15, 14, 30),
      endsAt: february,
    });
    expect(termMonthAt(start, february)).toEqual({
      index: 4,
      startsAt: february,
      endsAt: Date.UTC(2027, 2, 15, 14, 30),
    });
    expect(termMonthIndex(start, end - 1)).toBe(11);
    expect(termMonthIndex(start, end)).toBe(12);
    expect(() => termMonthAt(start, start - 1)).toThrow(RangeError);
  });
});

describe("annual refund", () => {
  it("returns R$ 894 for the Intermediário cancelled in the 4th month", () => {
    expect(refundAt(Date.UTC(2027, 3, 10))).toBe(89400);
  });

  it("returns everything within 7 × 24 h of the purchase, and not a millisecond later", () => {
    const purchasedAt = Date.UTC(2026, 11, 28, 15);
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    // Bought for the next term in December; cancelled in its first days.
    expect(refundAt(Date.UTC(2026, 11, 30), purchasedAt)).toBe(149000);
    expect(refundAt(purchasedAt + sevenDays, purchasedAt)).toBe(149000);
    expect(refundAt(purchasedAt + sevenDays + 1, purchasedAt)).toBe(149000 - 14900);
  });
});

describe("annual upgrade", () => {
  const upgrade = (remaining: number) =>
    upgradeCents({
      fromAnnualCents: intermediate.annualCents,
      toAnnualCents: large.annualCents,
      remainingMonths: remaining,
    });

  it("charges the difference over the remaining months, floored once on the total", () => {
    expect(upgrade(12)).toBe(350000);
    expect(upgrade(6)).toBe(175000);
    expect(upgrade(1)).toBe(29166);
    // Rounding each month down would give 5 × 29166 = 145830 and 7 × 29166 = 204162.
    expect(upgrade(5)).toBe(145833);
    expect(upgrade(7)).toBe(204166);
    expect(upgrade(11)).toBe(320833);
    expect(upgrade(0)).toBe(0);
  });

  it("refuses a downgrade and values outside the term or in fractional cents", () => {
    expect(() =>
      upgradeCents({ fromAnnualCents: 499000, toAnnualCents: 149000, remainingMonths: 3 }),
    ).toThrow(RangeError);
    expect(() => upgrade(13)).toThrow(RangeError);
    expect(() => upgrade(2.5)).toThrow(RangeError);
    expect(() =>
      refundCents({
        paidAnnualCents: 1490.5,
        monthlyCents: 14900,
        usedMonths: 1,
        withinWithdrawal: false,
      }),
    ).toThrow(RangeError);
  });
});

describe("term shape", () => {
  const start = Date.UTC(2027, 0, 1);
  const MAY = Date.UTC(2027, 4, 1);
  const shape = {
    tier: "intermediate" as const,
    firstPeriod: start,
    endsAt: termEndsAt(start),
    paidCents: intermediate.annualCents,
    purchasedAt: Date.UTC(2026, 11, 20, 15),
    references: ["in_synthetic_annual"],
    segments: [{ tier: "large" as const, fromPeriod: MAY }],
  };
  const refuses = (change: Partial<Parameters<typeof assertTermShape>[0]>) =>
    expect(() => assertTermShape({ ...shape, ...change })).toThrow(RangeError);

  it("accepts a term from a 1st, 00:00 UTC, ending 12 months later, with an upgrade", () => {
    expect(() => assertTermShape(shape)).not.toThrow();
    expect(() => assertTermShape({ ...shape, segments: [] })).not.toThrow();
  });

  it("refuses an invalid start, a wrong end, and cents that are fractional or zero", () => {
    refuses({ firstPeriod: Date.UTC(2027, 0, 15) });
    refuses({ firstPeriod: start + 1 });
    refuses({ firstPeriod: -1, segments: [] });
    refuses({ firstPeriod: start + 0.5, segments: [] });
    refuses({ endsAt: Date.UTC(2027, 11, 1) });
    refuses({ endsAt: shape.endsAt + 1 });
    refuses({ paidCents: 1490.5 });
    refuses({ paidCents: 0 });
  });

  it("refuses missing or repeated references", () => {
    refuses({ references: [] });
    refuses({ references: ["in_synthetic_annual", "in_synthetic_annual"] });
  });
});

describe("a term that continues a chain counts from its anchor (ADR 0012, section 1)", () => {
  const ANCHOR = Date.UTC(2028, 1, 29, 9, 15);
  const SECOND = Date.UTC(2029, 1, 28, 9, 15);

  it("ends on the anchor's anniversaries: 28/02 in common years, 29/02 again in 2032", () => {
    expect(termEndsAt(ANCHOR)).toBe(SECOND);
    expect(termEndsAt(SECOND, ANCHOR)).toBe(Date.UTC(2030, 1, 28, 9, 15));
    expect(termEndsAt(Date.UTC(2031, 1, 28, 9, 15), ANCHOR)).toBe(Date.UTC(2032, 1, 29, 9, 15));
    // Its own anchor, the second term would drift: 28/02 for good.
    expect(termEndsAt(Date.UTC(2031, 1, 28, 9, 15))).toBe(Date.UTC(2032, 1, 28, 9, 15));
  });
});

describe("upgrade charges on the term", () => {
  const start = Date.UTC(2027, 0, 1);
  const MAY = Date.UTC(2027, 4, 1);
  // Upgraded in May: 8 months left at (R$ 4.990 − R$ 1.490) / 12.
  const charge = {
    fromTier: "intermediate" as "intermediate" | "large",
    tier: "large" as const,
    fromPeriod: MAY,
    reference: "in_synthetic_upgrade",
    paidCents: 233333,
    paidAt: Date.UTC(2027, 4, 10, 15),
  };
  const shape = {
    tier: "intermediate" as const,
    firstPeriod: start,
    endsAt: termEndsAt(start),
    paidCents: intermediate.annualCents + charge.paidCents,
    purchasedAt: Date.UTC(2026, 11, 20, 15),
    references: ["in_synthetic_annual", charge.reference],
    segments: [{ tier: "large" as const, fromPeriod: MAY }],
    upgrades: [charge],
  };
  const refuses = (change: Partial<typeof charge>, term: Partial<typeof shape> = {}) =>
    expect(() =>
      assertTermShape({ ...shape, ...term, upgrades: [{ ...charge, ...change }] }),
    ).toThrow(RangeError);

  it("refuses a charge that does not match the term's tiers, references or money", () => {
    refuses({ fromPeriod: Date.UTC(2027, 4, 2) });
    refuses({ fromPeriod: termEndsAt(start) });
    refuses({ fromPeriod: Date.UTC(2027, 3, 1) });
    refuses({ fromTier: "large" });
    refuses({ reference: "in_not_in_references" });
    refuses({ paidCents: 0 });
    refuses({ paidCents: 1.5 });
    refuses({ paidAt: -1 });
    refuses({}, { paidCents: charge.paidCents });
    expect(() =>
      assertTermShape({ ...shape, upgrades: [charge, { ...charge, paidCents: 1 }] }),
    ).toThrow(RangeError);
  });

  it("stacks an Essencial's upgrades, in order, in different months or in the same one (#720)", () => {
    const JUL = Date.UTC(2027, 6, 1);
    const toIntermediate = {
      fromTier: "essential" as const,
      tier: "intermediate" as const,
      fromPeriod: MAY,
      reference: "in_synthetic_to_int",
      paidCents: 66000,
      paidAt: Date.UTC(2027, 4, 2),
    };
    const toLarge = {
      fromTier: "intermediate" as const,
      tier: "large" as const,
      fromPeriod: JUL,
      reference: "in_synthetic_to_large",
      paidCents: 175000,
      paidAt: Date.UTC(2027, 6, 2),
    };
    const essential = {
      ...shape,
      tier: "essential" as const,
      paidCents: 50000 + 66000 + 175000,
      references: ["in_synthetic_annual", toIntermediate.reference, toLarge.reference],
      segments: [
        { tier: "intermediate" as const, fromPeriod: MAY },
        { tier: "large" as const, fromPeriod: JUL },
      ],
      upgrades: [toIntermediate, toLarge],
    };
    expect(() => assertTermShape(essential)).not.toThrow();
    // Both in May: one segment, at the tier the last one bought, each leaving the one before.
    const sameMonth = {
      ...essential,
      segments: [{ tier: "large" as const, fromPeriod: MAY }],
      upgrades: [toIntermediate, { ...toLarge, fromPeriod: MAY }],
    };
    expect(() => assertTermShape(sameMonth)).not.toThrow();
    // Out of order, or a second one that does not leave the tier the first one bought.
    for (const upgrades of [
      [{ ...toLarge, fromPeriod: MAY }, toIntermediate],
      [toIntermediate, { ...toLarge, fromPeriod: MAY, fromTier: "essential" as const }],
      [toIntermediate, { ...toLarge, fromPeriod: Date.UTC(2027, 3, 1) }],
    ])
      expect(() => assertTermShape({ ...sameMonth, upgrades })).toThrow(RangeError);
    // The segment must be the tier the last upgrade of its month bought.
    expect(() =>
      assertTermShape({
        ...sameMonth,
        segments: [{ tier: "intermediate", fromPeriod: MAY }],
      }),
    ).toThrow(RangeError);
  });
});

describe("rescission of a term (termRescission)", () => {
  const OCT_1 = Date.UTC(2026, 9, 1);
  const FEB_1 = Date.UTC(2027, 1, 1);
  const base = {
    tier: "intermediate" as const,
    firstPeriod: OCT_1,
    endsAt: termEndsAt(OCT_1),
    paidCents: 149000,
    purchasedAt: Date.UTC(2026, 9, 10, 12),
    segments: [] as { tier: "intermediate" | "large"; fromPeriod: number }[],
    state: "active" as "active" | "scheduled",
  };
  const upgraded = {
    ...base,
    paidCents: 149000 + 233333,
    segments: [{ tier: "large" as const, fromPeriod: FEB_1 }],
  };

  it("reprices each used month at the tier it had: the example of R$ 1.231,33", () => {
    // Upgrade in the 5th month (February), rescinded in the 8th (May).
    expect(termRescission(upgraded, Date.UTC(2027, 4, 20))).toEqual({
      withdrawal: false,
      usedMonths: 8,
      usedCents: 4 * 14900 + 4 * 49900,
      refundCents: 123133,
      accessEndsAt: Date.UTC(2027, 5, 1),
    });
    expect(
      rescissionCents({
        paidCents: 382333,
        usedMonthlyCents: [14900, 14900, 14900, 14900, 49900, 49900, 49900, 49900],
        withinWithdrawal: false,
      }),
    ).toBe(123133);
  });

  it("a term not started yet used nothing: everything back, even after 7 days", () => {
    const next = {
      ...base,
      firstPeriod: Date.UTC(2026, 11, 1),
      endsAt: termEndsAt(Date.UTC(2026, 11, 1)),
      purchasedAt: Date.UTC(2026, 9, 2),
      state: "scheduled" as const,
    };
    const at = Date.UTC(2026, 10, 20);
    expect(termRescission(next, at)).toEqual({
      withdrawal: false,
      usedMonths: 0,
      usedCents: 0,
      refundCents: 149000,
      accessEndsAt: at,
    });
    // Still `scheduled` after its 1st: the activation was refused and no plan was granted.
    const blocked = Date.UTC(2027, 1, 20);
    expect(termRescission(next, blocked)).toEqual({
      withdrawal: false,
      usedMonths: 0,
      usedCents: 0,
      refundCents: 149000,
      accessEndsAt: blocked,
    });
  });
});
