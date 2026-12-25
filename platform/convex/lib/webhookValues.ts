import { v } from "convex/values";
import { webhookEvents } from "@freecorps/contracts";
const subscribable = webhookEvents.map((event) => v.literal(event));
export const eventType = v.union(...subscribable, v.literal("webhook.test"));
export const subscriptionType = v.union(...subscribable);
export const deliveryState = v.union(
  v.literal("queued"),
  v.literal("running"),
  v.literal("retry_wait"),
  v.literal("delivered"),
  v.literal("failed"),
  v.literal("paused"),
);
/**
 * Active destinations per company and environment. Each event reads only the active ones
 * (`emitEvent`), so this bounds the fan-out cost of every event; an inactive destination costs no
 * delivery and does not count. Creating or reactivating beyond it answers `ENDPOINT_LIMIT`.
 */
export const MAX_ENDPOINTS = 20;
/**
 * Kept (not deleted) destinations per company and environment, active or not. It bounds the
 * listing, which shows inactive destinations too (the health metric reads only the active ones);
 * deleting one frees its place in both limits.
 */
export const MAX_KEPT_ENDPOINTS = 50;
/**
 * Attempts of one cycle. With the backoff below, a receiver that does not answer is tried for
 * about a day (5 s doubling up to 6 h: some 23 h plus jitter), so a long deploy or an outage of
 * hours recovers on its own, without a manual resend.
 */
export const MAX_ATTEMPTS = 16;
export const RETRY_BASE_MS = 5_000;
export const MAX_BACKOFF_MS = 21_600_000;
/** Lost answers or expired leases (`DELIVERY_UNCERTAIN`) one delivery tolerates. */
export const MAX_RECOVERIES = 6;
export const MAX_RESENDS = 3;
/**
 * The attempts shown of a delivery: its first cycle and each manual resend. `NOT_SENT` attempts
 * given back to the cycle may go past it, and then the oldest are left out.
 */
export const MAX_ATTEMPT_ROWS = MAX_ATTEMPTS * (MAX_RESENDS + 1);
export const LEASE_MS = 60_000;
export const MAX_RETRY_AFTER_MS = 86_400_000;
export const endpointInput = {
  name: v.string(),
  url: v.string(),
  events: v.array(subscriptionType),
};
