import { register as registerAuth } from "@convex-dev/better-auth/test";
import { register as registerRateLimiter } from "@freecorps/convex-rate-limiter/test";
import { register as registerWorkpool } from "@convex-dev/workpool/test";
import { register as registerAggregate } from "@convex-dev/aggregate/test";
import { register as registerBatchWorker } from "@convex-dev/batch-worker/test";
import { register as registerMigrations } from "@convex-dev/migrations/test";
import { vi } from "vite-plus/test";

/**
 * convex-test schedules on the host `setTimeout`, and Node fires at once a delay past 32 bits, as
 * a 30-day retention deadline is. A fake `setTimeout` holds the job until the test advances it. A
 * test that fixed only the date (`toFake: ["Date"]` or `vi.setSystemTime`) keeps that date, still:
 * a clock that advanced by itself would fire those deadlines too.
 */
function holdScheduledFunctions() {
  // fake-timers marks what it replaces: `clock` on a timer function, `isFake` on `Date`.
  if ("clock" in globalThis.setTimeout) return;
  const timers = ["setTimeout", "clearTimeout"] as const;
  vi.useFakeTimers({ toFake: "isFake" in Date ? ["Date", ...timers] : [...timers] });
}

export function register(t: Parameters<typeof registerAuth>[0]) {
  holdScheduledFunctions();
  registerAuth(t);
  registerRateLimiter(t);
  registerAggregate(t, "documentListingCount");
  // The aggregate applies its queued writes (`lib/listingCount.ts`) through the batch worker it
  // mounts; unlike the workpool's, its test helper does not register that nested component.
  registerBatchWorker(t, "documentListingCount/batchWorker");
  registerMigrations(t);
  for (const name of [
    "importPool",
    "capturePool",
    "webhookPool",
    "exportPool",
    "issuancePool",
    "contentPool",
  ])
    registerWorkpool(t, name);
}
