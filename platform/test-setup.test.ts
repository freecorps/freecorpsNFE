import { afterEach, expect, it, vi } from "vite-plus/test";
import { platformTest } from "../tests/helpers/platform";
import { internal } from "./convex/_generated/api";

const NOW = Date.UTC(2026, 5, 15, 15);
const DAY = 86_400_000;

afterEach(() => void vi.useRealTimers());

it.each([
  ["useFakeTimers", () => void vi.useFakeTimers({ toFake: ["Date"], now: NOW })],
  ["setSystemTime", () => void vi.setSystemTime(NOW)],
])("a 30-day job stays pending when %s fixes only the date", async (_, fixDate) => {
  fixDate();
  const t = platformTest();
  expect(Date.now()).toBe(NOW);
  const job = await t.run((ctx) =>
    ctx.scheduler.runAfter(30 * DAY, internal.accessRecords.sweep, {}),
  );
  const state = () => t.run(async (ctx) => (await ctx.db.system.get(job))!.state.kind);
  // Advances nothing: only a job on a real timer could run during these event loop turns.
  await t.finishAllScheduledFunctions(() => {});
  expect(await state()).toBe("pending");
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await state()).toBe("success");
});
