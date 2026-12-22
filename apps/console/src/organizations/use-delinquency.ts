import { planInForce } from "../../../../platform/convex/lib/usageValues";
import { useNow } from "../lib/product-components";
import type { Organization } from "./organizations";

/**
 * The organization's unpaid plan while it holds now, or null: a plan or annual term in force hides
 * it before the server's next check (#1041). The server says when each one covers; the clock turns
 * at those instants. The layout asks once and hands the answer to its notice and to the pages.
 */
export function useDelinquency(org: Pick<Organization, "delinquency"> | null | undefined) {
  const standing = org?.delinquency ?? null;
  const covered = standing?.covered ?? [];
  const now = useNow(
    covered.flatMap(({ startsAt, endsAt }) => (endsAt === null ? [startsAt] : [startsAt, endsAt])),
  );
  return covered.some((term) => planInForce(term, now)) ? null : standing;
}
