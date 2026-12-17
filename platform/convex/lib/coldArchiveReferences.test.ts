import { expect, it } from "vite-plus/test";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import schema from "../schema";
import { platformTest, usePlatformEnvironment, issuerScope } from "../../../tests/helpers/platform";
import {
  ARCHIVE_FENCE_TABLES,
  ARCHIVE_STORAGE_FIELDS,
  ARCHIVE_TABLES,
  archiveHash,
  archiveRowJson,
  isArchiveFence,
} from "./coldArchiveCore";
import {
  ARCHIVE_ID_REFERENCES,
  ARCHIVE_TEXT_REFERENCES,
  ARCHIVE_TEXT_UNRELATED,
  archiveReferenceCoverage,
  archiveReferences,
  archiveTextCandidates,
} from "./coldArchiveReferences";
import { firstCreation, firstId, originFor } from "./coldArchiveIdMap";

usePlatformEnvironment({
  siteUrl: "http://localhost:5197",
  convexSiteUrl: "http://127.0.0.1:3252",
  secret: "synthetic-cold-references",
  now: Date.UTC(2026, 9, 29, 12),
});
const scopeOptions = () => ({
  keyHash: crypto.randomUUID(),
  kind: "demonstration" as const,
  grantScopes: [],
  keyScopes: [],
});

const clean = {
  unclassified: [],
  stale: [],
  fenceRewritten: [],
  textUnclassified: [],
  textStale: [],
};

it("classifies every schema reference to an archived table or a stored file", () => {
  expect(archiveReferenceCoverage(schema)).toEqual(clean);
  // References to the fence keep their IDs; storage of the capacity inventory is recreated.
  for (const { table, path, target } of archiveReferences(schema))
    if (isArchiveFence(target))
      expect(ARCHIVE_ID_REFERENCES[`${table}.${path}` as keyof typeof ARCHIVE_ID_REFERENCES]).toBe(
        "kept",
      );
  expect(ARCHIVE_ID_REFERENCES["capacityFiles.storageId"]).toBe("recreated");
  // Every storage field of an archived table is rewritten, and listed in ARCHIVE_STORAGE_FIELDS.
  for (const [table, fields] of Object.entries(ARCHIVE_STORAGE_FIELDS))
    for (const field of fields!)
      expect(ARCHIVE_ID_REFERENCES[`${table}.${field}` as keyof typeof ARCHIVE_ID_REFERENCES]).toBe(
        "rewritten",
      );
});

it("requires a decision for every text field that may hold an archived ID", () => {
  // ADR 0009, §5, item 5: the explicit rules for references stored as text.
  expect(ARCHIVE_TEXT_REFERENCES).toMatchObject({
    "capacityRecords.key": "recreated",
    "outboxEvents.resourceId": "kept",
    "outboxEvents.logicalKey": "kept",
    "outboxEvents.body": "kept",
    "capacityEvents.key": "kept",
    "idempotencyRecords.key": "firstId",
    "operations.request": "kept",
    "operations.response": "kept",
  });
  // No field is in both lists, and every candidate the guard finds is decided.
  const both = Object.keys(ARCHIVE_TEXT_REFERENCES).filter((field) =>
    (ARCHIVE_TEXT_UNRELATED as readonly string[]).includes(field),
  );
  expect(both).toEqual([]);
  const candidates = archiveTextCandidates(schema);
  expect(candidates).toEqual(expect.arrayContaining(Object.keys(ARCHIVE_TEXT_REFERENCES)));
  // A new string named like an ID, in a table of an organization, needs a decision.
  const grown = defineSchema({
    ...schema.tables,
    synthetic: defineTable({
      organizationId: v.id("organizations"),
      documentKey: v.string(),
      label: v.string(),
    }),
  });
  expect(archiveReferenceCoverage(grown).textUnclassified).toEqual(["synthetic.documentKey"]);
  expect(
    archiveReferenceCoverage(schema, ARCHIVE_ID_REFERENCES, {
      ...ARCHIVE_TEXT_REFERENCES,
      "operations.gone": "kept",
    }).textStale,
  ).toEqual(["operations.gone"]);
});

it("puts the origin pair on every archived table but the fence and leaves existing hashes alone", async () => {
  for (const table of ARCHIVE_TABLES) {
    const validator = schema.tables[table].validator;
    if (validator.kind !== "object") throw new Error(`${table} is not an object table`);
    const fields = validator.fields as Record<string, { kind: string; isOptional: string }>;
    if ((ARCHIVE_FENCE_TABLES as readonly string[]).includes(table)) {
      expect(fields.originId, table).toBeUndefined();
      continue;
    }
    expect([fields.originId?.kind, fields.originId?.isOptional], table).toEqual([
      "string",
      "optional",
    ]);
    expect([fields.originCreationTime?.kind, fields.originCreationTime?.isOptional]).toEqual([
      "float64",
      "optional",
    ]);
  }
  const t = platformTest();
  const scope = await issuerScope(t, scopeOptions());
  const row = await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob(["<NFe/>"]));
    const id = await ctx.db.insert("documentArtifacts", {
      organizationId: scope.organizationId,
      companyId: scope.companyId,
      projectId: scope.projectId,
      environment: "sandbox",
      storageId,
      sha256: "synthetic",
      size: 6,
      source: "imported-xml",
      importedAt: Date.now(),
    });
    return (await ctx.db.get("documentArtifacts", id))!;
  });
  // A row never rehydrated has no origin field: its JSON and hash are those of before PR 5.
  const json = archiveRowJson(row);
  expect(json).not.toContain("origin");
  const { originId, originCreationTime, ...before } = row;
  expect([originId, originCreationTime]).toEqual([undefined, undefined]);
  expect(await archiveHash(archiveRowJson(before))).toBe(await archiveHash(json));
  // It is its own origin; the first cycle writes its pair, and a later cycle keeps it.
  expect(firstId(row)).toBe(row._id);
  expect(firstCreation(row)).toBe(row._creationTime);
  const first = originFor(row);
  expect(first).toEqual({ originId: row._id, originCreationTime: row._creationTime });
  const rehydrated = {
    ...row,
    _id: "synthetic_new",
    _creationTime: row._creationTime + 1,
    ...first,
  };
  expect(originFor(rehydrated)).toEqual(first);
  expect(firstCreation(rehydrated)).toBe(row._creationTime);
});
