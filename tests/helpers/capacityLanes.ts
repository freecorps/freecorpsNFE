import type { Doc } from "../../platform/convex/_generated/dataModel";

/**
 * `capacityTotals` rows summed per organization, period and metric: a total is the sum of its
 * lanes (#579), and which lane a write lands in is drawn per transaction. Sorted by key.
 */
export function laneSums(rows: Doc<"capacityTotals">[]) {
  const sums = new Map<
    string,
    Pick<Doc<"capacityTotals">, "organizationId" | "period" | "metric" | "committed" | "reserved">
  >();
  for (const row of rows) {
    const key = `${row.organizationId}/${row.period}/${row.metric}`;
    const sum = sums.get(key);
    if (sum) {
      sum.committed += row.committed;
      sum.reserved += row.reserved;
    } else
      sums.set(key, {
        organizationId: row.organizationId,
        period: row.period,
        metric: row.metric,
        committed: row.committed,
        reserved: row.reserved,
      });
  }
  return [...sums.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, sum]) => sum);
}
