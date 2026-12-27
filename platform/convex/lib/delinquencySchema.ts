import { defineTable } from "convex/server";
import { v } from "convex/values";
import { noticeMail } from "./coldArchiveSchema";

export const delinquencyState = v.union(
  v.literal("open"),
  v.literal("recovered"),
  v.literal("rescinded"),
  v.literal("closed"),
);

export const delinquencyTables = {
  /**
   * ADR 0014, §2 (#497): a paid catalog plan that reached its end without payment. New work is
   * already refused at `dueAt` (`PLAN_INACTIVE`); reading and export go on until `closeAt`, the
   * 70th day, when Freecorps closes the organization without the D01 guard. One `open` row per
   * organization at most. Ids, dates and counts only; it goes with the closure purge.
   */
  delinquencies: defineTable({
    organizationId: v.id("organizations"),
    /** `endsAt` of the plan that ended unpaid. */
    dueAt: v.number(),
    /** The 70th day after `dueAt`, never before the terms of use 1.5 take effect. */
    closeAt: v.number(),
    state: delinquencyState,
    /** The e-mail at the due date and the one before `closeAt`, each sent once. */
    dueMail: noticeMail,
    reminderMail: noticeMail,
    /** Fences `delinquency:check`: every new schedule and the end bump it. */
    generation: v.number(),
    scheduledId: v.optional(v.id("_scheduled_functions")),
    /** When a plan in force, a paid term, a rescission or the end of the organization ended it. */
    endedAt: v.optional(v.number()),
    closureId: v.optional(v.id("organizationClosures")),
    updatedAt: v.number(),
  })
    .index("by_organizationId_and_dueAt", ["organizationId", "dueAt"])
    .index("by_organizationId_and_state", ["organizationId", "state"])
    // The operator's list of open delinquencies past their close date.
    .index("by_state_and_closeAt", ["state", "closeAt"]),
};
