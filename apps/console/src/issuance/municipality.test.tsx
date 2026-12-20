// @vitest-environment jsdom
// The municipalities table is asked on the day of Brasília: a form left open past midnight asks
// the new day, and within a day the arguments stay the same (no new subscription each minute).
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Organization } from "../organizations/organizations";
import { MunicipalityName, type IssuanceScope } from "./municipality";
import { MunicipalityName as ProfileMunicipalityName } from "./nfse-municipality-field";

const state = vi.hoisted(() => ({ dates: [] as string[] }));
vi.mock("../lib/convex-query", () => ({
  useQuery: (_fn: unknown, args: { date: string }) => {
    state.dates.push(args.date);
    return undefined;
  },
}));

beforeEach(() => {
  vi.useFakeTimers();
  // 23:58 of 07/12/2026 in Brasília.
  vi.setSystemTime(Date.UTC(2026, 11, 8, 2, 58));
  state.dates = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const passMidnight = () => {
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  // Still the same day: one date asked.
  expect(new Set(state.dates)).toEqual(new Set(["2026-12-07"]));
  act(() => {
    vi.advanceTimersByTime(3 * 60_000);
  });
  expect(state.dates.at(-1)).toBe("2026-12-08");
};

it("a emissão confere o código no dia de Brasília, também depois da meia-noite", () => {
  const scope = { organizationId: "org", companyId: "c1", environment: "sandbox" } as IssuanceScope;
  render(<MunicipalityName scope={scope} code="3550308" />);
  passMidnight();
});

it("o perfil NFS-e confere o código no dia de Brasília, também depois da meia-noite", () => {
  render(
    <ProfileMunicipalityName
      org={{ id: "org" } as Organization}
      company={{ id: "c1" } as never}
      contextKey="k"
      code="3550308"
    />,
  );
  passMidnight();
});
