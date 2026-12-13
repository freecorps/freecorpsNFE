import { ConvexError } from "convex/values";

/**
 * The component `documentListingCount` (the list's count, `lib/listingCount.ts`, and the capture
 * panel's, `lib/summaryCount.ts`) runs in the aggregate's queued mode (#670). A writer does not
 * touch the tree: it appends its operations to the component's queue (`pendingOperations`), in
 * the same transaction as the row it mirrors, and the component's batch worker applies them in
 * commit order. So the publication of two notes of one company no longer writes the same tree
 * node, the one leaf a tree under 16 items has, and the trees still follow every committed write
 * of their tables, once the queue drains (milliseconds after the commit).
 *
 * The component refuses to mix modes: while its queue holds a write, a synchronous write or a
 * read without `stale` throws `PENDING_OPERATIONS`. Every write here passes `QUEUED` and every
 * read `stale: true`, which reads what the worker already applied.
 */
export const QUEUED = { async: true } as const;

/** Whether `error` is the component's refusal of a synchronous call while its queue holds writes. */
export function countQueueBusy(error: unknown) {
  return (
    error instanceof ConvexError &&
    (error.data as { code?: unknown } | null)?.code === "PENDING_OPERATIONS"
  );
}

/**
 * Runs `clear`, a synchronous write of the component (`clear` has no queued form), unless the
 * queue still holds writes: then nothing is cleared and the answer is false, for the caller to try
 * again once the worker drains it. A clear that runs sees the queue empty in its own transaction,
 * so every write committed before it is already in the tree it clears, and every one committed
 * after it is applied to the new tree.
 */
export async function clearWhenDrained(clear: () => Promise<void>) {
  try {
    await clear();
    return true;
  } catch (error) {
    if (countQueueBusy(error)) return false;
    throw error;
  }
}
