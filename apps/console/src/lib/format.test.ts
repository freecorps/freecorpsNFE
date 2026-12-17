import { expect, it } from "vite-plus/test";
import {
  brasiliaDayEnd,
  brasiliaDayStart,
  formatCompetence,
  formatDecimal,
  formatMoney,
  todayInBrasilia,
} from "./format";

it("formats foreign amounts with the ISO code and exact decimals", () => {
  expect(formatMoney("1000.5", "USD")).toBe("USD 1.000,50");
  expect(formatMoney("1000.5", "BRL")).toBe("R$ 1.000,50");
  expect(formatMoney(null, "EUR")).toBe("—");
  expect(formatDecimal("5.123400")).toBe("5,123400");
  expect(formatDecimal("2")).toBe("2");
  expect(formatCompetence("2026-10")).toBe("10/2026");
});

it("takes the civil date of Brasília, not of the browser", () => {
  // 02:30 UTC on 09/10 is still 08/10 in Brasília (UTC-3).
  expect(todayInBrasilia(Date.UTC(2026, 9, 9, 2, 30))).toBe("2026-10-08");
  expect(todayInBrasilia(Date.UTC(2026, 9, 9, 3, 0))).toBe("2026-10-09");
});

it("cuts a filter day at Brasília's midnight, not UTC's", () => {
  // 09/10 begins at 03:00 UTC in Brasília and ends right before 03:00 UTC of 10/10.
  expect(brasiliaDayStart("2026-10-09")).toBe(Date.UTC(2026, 9, 9, 3));
  expect(brasiliaDayEnd("2026-10-09")).toBe(Date.UTC(2026, 9, 10, 3) - 1);
  expect(brasiliaDayStart("09/10/2026")).toBeNaN();
  expect(brasiliaDayEnd("")).toBeNaN();
  expect(brasiliaDayStart("2026-02-30")).toBeNaN();
  expect(brasiliaDayEnd("2026-02-30")).toBeNaN();
});
