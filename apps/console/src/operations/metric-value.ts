import type { Doc } from "../../../../platform/convex/_generated/dataModel";

export type Sample = Doc<"operationalMonitors">["metrics"][number];
/**
 * A sample's value now (#571): a time metric is counted from its anchor with the console's
 * clock, as the monitor keeps the row while the anchor does not move. Never behind what the
 * evaluation measured, so a clock running late cannot show an age going back.
 */
export function sampleValue(sample: Sample, now: number) {
  if (sample.value === null || sample.anchor === undefined) return sample.value;
  return sample.kind === "certificate"
    ? Math.min(sample.value, sample.anchor - now)
    : Math.max(sample.value, now - sample.anchor);
}
