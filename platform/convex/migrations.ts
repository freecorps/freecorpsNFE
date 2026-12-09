import { Migrations } from "@convex-dev/migrations";
import { components, internal } from "./_generated/api";
import schema from "./schema";

/**
 * Data migrations run by `@convex-dev/migrations`: the component records each one's cursor and
 * state, so a run resumes where it stopped and a finished one is skipped. They are internal and run
 * only by hand (docs/operacao/migracoes.md); the schema change that depends on one ships after it
 * finished on every deployment with data.
 */
export const migrations = new Migrations(components.migrations, { schema });

/**
 * The patch that clears the custody budget of a settings row, or `undefined` for a row that no
 * longer has it: `migrateOne` writes nothing on `undefined`, so a clean row is skipped.
 */
export function settingsCustodyPatch(row: {
  custodyCents?: number;
  allocatedCustodyCents?: number;
}) {
  return row.custodyCents === undefined && row.allocatedCustodyCents === undefined
    ? undefined
    : { custodyCents: undefined, allocatedCustodyCents: undefined };
}

/** The same for the custody reservation of an allocation. */
export function allocationCustodyPatch(row: { custodyCents?: number }) {
  return row.custodyCents === undefined ? undefined : { custodyCents: undefined };
}

/**
 * The custody budget of ADR 0009 §8, retired by ADR 0014 §7 (#496): no write sets it any more, and
 * this removes it from the settings rows written before. A row without the fields is not written,
 * so a repeat changes nothing. The narrow phase (#511) drops the fields from the schema after it.
 */
export const dropSettingsCustody = migrations.define({
  table: "platformPlanSettings",
  migrateOne: (_ctx, row) => settingsCustodyPatch(row),
});

/** The custody reservation of each allocation, retired with the budget above. */
export const dropAllocationCustody = migrations.define({
  table: "platformPlanAllocations",
  migrateOne: (_ctx, row) => allocationCustodyPatch(row),
});

/**
 * Runs both custody migrations in order: `bunx convex run migrations:dropCustody`. Receipts keep
 * their `custodyCents` as history and are not touched.
 */
export const dropCustody = migrations.runner([
  internal.migrations.dropSettingsCustody,
  internal.migrations.dropAllocationCustody,
]);
