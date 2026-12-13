import { register as registerAuth } from "@convex-dev/better-auth/test";
import { register as registerRateLimiter } from "@freecorps/convex-rate-limiter/test";
import { register as registerWorkpool } from "@convex-dev/workpool/test";
import { register as registerAggregate } from "@convex-dev/aggregate/test";
import { register as registerBatchWorker } from "@convex-dev/batch-worker/test";
import { register as registerMigrations } from "@convex-dev/migrations/test";
import { vi } from "vite-plus/test";

export function register(t: Parameters<typeof registerAuth>[0]) {
  // convex-test uses host timers for scheduled functions. Retention deadlines
  // exceed Node's 32-bit delay; fake timers keep them pending until explicitly advanced.
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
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
