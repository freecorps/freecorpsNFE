import { useQuery } from "../lib/convex-query";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";

/**
 * The operation a screen follows after starting it (reprocessing, registry refresh, key
 * recovery), live from `operations.get`; `undefined` while loading or with no operation. Every
 * screen asks with the same arguments, so the query cache keeps one subscription per operation
 * however many places follow it. Each change of the operation runs the query again, which reads
 * the caller's session and membership once (#570).
 */
export function useOperation(operationId: Id<"operations"> | null) {
  return useQuery(api.operations.get, operationId ? { operationId } : "skip");
}
