import { describe, expect, it } from "vite-plus/test";
import { usedPercent } from "./usage-format";

describe("usedPercent", () => {
  it("rounds down, so 100% means the limit was reached", () => {
    expect(usedPercent(0, 5)).toBe(0);
    expect(usedPercent(4, 5)).toBe(80);
    expect(usedPercent(5, 5)).toBe(100);
    expect(usedPercent(996, 1000)).toBe(99);
    expect(usedPercent(7, 5)).toBe(100);
    expect(usedPercent(1, 1048576)).toBe(0);
  });
  it("uses nothing of a zero limit, which is no quota to reach", () => {
    expect(usedPercent(0, 0)).toBe(0);
  });
});
