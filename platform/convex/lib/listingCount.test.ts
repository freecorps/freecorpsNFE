import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";

/**
 * The count of the document list (#39) stays right only if every write of `documentListings`
 * reaches `countListing` or `countRowWrite` in the same mutation. A writer that forgets it
 * corrupts the totals without failing anything else, so the writers are listed here, each with
 * how it keeps the count; a new one, or one that stopped writing, fails until the list changes.
 *
 * Read from the code, like `moduleLayers.test.ts`: calls on `db` whose table is the literal
 * `"documentListings"`, and every call whose first argument is not a string literal: a table in
 * a variable, which may be any table, or the legacy form without a table
 * (`db.delete(row._id)`), whose id may be a listing's.
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const sources = readdirSync(root, { recursive: true, encoding: "utf8" })
  .map((path) => path.replaceAll("\\", "/"))
  .filter(
    (path) =>
      path.endsWith(".ts") &&
      !path.endsWith(".test.ts") &&
      !path.endsWith(".d.ts") &&
      !path.startsWith("_generated/"),
  )
  .map((path) => ({ module: path.slice(0, -3), text: readFileSync(root + path, "utf8") }));

/** Modules that write `documentListings` by name, and why the count follows. */
const literalWriters: Record<string, string> = {
  "testing/coldTierProof": "the local proof deletes a whole note; `countListing` runs before",
};
/**
 * Modules that write without a literal table (a variable, or the legacy form without one).
 * `counts`: the module passes every such write through `countRowWrite`; `other`: its writes never
 * reach `documentListings`, as the reason says.
 */
const genericWriters: Record<string, { kind: "counts" | "other"; reason: string }> = {
  "lib/capacityCore": { kind: "counts", reason: "insertFiscal, patchFiscal and deleteFiscal" },
  "lib/purge": { kind: "counts", reason: "the purger's `del`: closure, fiscal guard, plans" },
  coldArchive: { kind: "counts", reason: "the removal of the archived hot rows" },
  coldArchiveRehydration: {
    kind: "counts",
    reason: "the rows recreated by the rehydration and their rewritten references",
  },
  telemetryRetention: { kind: "other", reason: "only the operational audit tables" },
  "testing/coldTierProof": { kind: "other", reason: "backdates `updatedAt` of the cold tier rows" },
};

const LITERAL = /\bdb\s*\.\s*(?:insert|patch|replace|delete)\(\s*["'`]documentListings["'`]/g;
const GENERIC = /\bdb\s*\.\s*(?:insert|patch|replace|delete)\(\s*(?!["'`])/g;

describe("writers of documentListings", () => {
  it("writes the table by name only where the count follows", () => {
    const found = sources.filter(({ text }) => text.match(LITERAL)).map(({ module }) => module);
    expect(found.sort()).toEqual(Object.keys(literalWriters).sort());
    for (const module of found)
      expect(sources.find((source) => source.module === module)!.text, module).toMatch(
        /countListing\(|countRowWrite\(/,
      );
  });

  it("passes every write of a variable table through countRowWrite", () => {
    const found = sources.filter(({ text }) => text.match(GENERIC)).map(({ module }) => module);
    expect(found.sort()).toEqual(Object.keys(genericWriters).sort());
    for (const module of found) {
      const { text } = sources.find((source) => source.module === module)!;
      const writes = text.match(GENERIC)!.length;
      const counted = (text.match(/countRowWrite\(ctx/g) ?? []).length;
      if (genericWriters[module]!.kind === "counts")
        expect(counted, `${module}: ${writes} generic writes`).toBeGreaterThanOrEqual(writes);
      else expect(counted, module).toBe(0);
    }
  });
});
