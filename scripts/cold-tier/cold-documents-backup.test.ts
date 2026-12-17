import { afterEach, describe, expect, it } from "vite-plus/test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { copyFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishArchive } from "../lib/cold-archive.mjs";
import {
  coldDocumentList,
  coldDocumentReferences,
  verifyColdDocuments,
} from "../lib/incremental-backup.mjs";

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** Entries of an export with one `documentVersions` table, as `extractZip` maps them. */
function entries(rows: object[]) {
  const dir = mkdtempSync(join(tmpdir(), "fnfe-cold-documents-"));
  directories.push(dir);
  const path = join(dir, "documents.jsonl");
  writeFileSync(path, rows.map((row) => JSON.stringify(row) + "\n").join(""));
  return new Map([["documentVersions/documents.jsonl", path]]);
}
const cold = (version: string, bytes = 120) => ({
  _id: version,
  contentObjectKey: `documents/sandbox/org1/${version}/content-${hash(version)}.gz`,
  contentObjectSha256: hash(`gzip-${version}`),
  contentObjectSize: bytes,
  contentSha256: hash(version),
});

describe("cold documents in the format 2 backup (ADR 0010, phase C)", () => {
  it("checks existence and size on publication, and the hash on recovery", async () => {
    const { references } = await coldDocumentReferences(entries([cold("v1"), cold("v2")]));
    const heads: string[] = [];
    const verified: string[] = [];
    const client = {
      head: async (key: string) => {
        heads.push(key);
        return key.includes("/v2/") ? { size: 99 } : { size: 120 };
      },
      verifyFile: async (key: string, expected: { sha256: string; bytes: number }) => {
        verified.push(key);
        expect(expected.bytes).toBe(120);
      },
    };
    await expect(verifyColdDocuments(client, references)).rejects.toThrow(
      "Documento frio ausente ou alterado",
    );
    await verifyColdDocuments(client, references, { full: true });
    expect(verified).toEqual(references.map((r) => r.key));
    expect(heads.length).toBe(2);
  });
});

describe("cold documents in the ADR 0009 package (ADR 0010, decision 6)", () => {
  /** An in-memory bucket with the client surface the executor and the backup use. */
  function bucket() {
    const objects = new Map<string, Buffer>();
    return {
      objects,
      async head(key: string) {
        const bytes = objects.get(key);
        return bytes ? { size: bytes.length } : null;
      },
      async putFile(key: string, path: string) {
        if (objects.has(key)) return false;
        objects.set(key, await readFile(path));
        return true;
      },
      async putImmutable(key: string, bytes: Buffer) {
        if (objects.has(key)) return false;
        objects.set(key, bytes);
        return true;
      },
      async get(key: string) {
        const bytes = objects.get(key);
        if (!bytes) throw new Error("missing");
        return bytes;
      },
      async verifyFile(key: string, expected: { sha256: string; bytes: number }) {
        const bytes = await this.get(key);
        const digest = createHash("sha256").update(bytes).digest("hex");
        if (digest !== expected.sha256 || bytes.length !== expected.bytes)
          throw new Error("corrupt");
      },
    };
  }
  const object = (version: string) =>
    [
      `documents/production/guard-2031/org1/${version}/content-${hash(version)}.gz`,
      Buffer.from(`gzip-${version}`),
    ] as const;

  it("refuses to seal a package whose cold object is missing or damaged", async () => {
    const [key] = object("v1");
    const store = bucket();
    const dir = mkdtempSync(join(tmpdir(), "fnfe-cold-package-"));
    directories.push(dir);
    writeFileSync(join(dir, "archive.zip"), "pacote");
    await expect(
      publishArchive({
        source: { mutation: async () => null },
        store,
        archive: {
          zip: join(dir, "archive.zip"),
          run: { _id: "run1", organizationId: "org1", version: 1, retainUntil: 42 },
          rows: 1,
          files: 0,
          databaseBytes: 10,
          fileBytes: 0,
          digest: hash("linhas"),
          coldDocuments: coldDocumentList([{ key, sha256: hash("x"), bytes: 1 }]),
        },
        directory: dir,
        prefix: "deploy-1/cold/",
        recipients: ["age-a", "age-b"],
        encrypt: (from: string, to: string) => copyFile(from, to),
        coldBucket: "fnfe-cold",
        coldStore: bucket(),
      }),
    ).rejects.toThrow("missing");
    expect(store.objects.size).toBe(0);
  });
});

describe("coldReadCredentials", () => {
  it("prefers the cold tier's read-only token and refuses half of it", async () => {
    const { coldReadCredentials } = await import("../lib/offsite-backup.mjs");
    const backup = { R2_ACCESS_KEY_ID: "backup-id", R2_SECRET_ACCESS_KEY: "backup-secret" };
    expect(coldReadCredentials(backup)).toEqual({
      accessKeyId: "backup-id",
      secretAccessKey: "backup-secret",
    });
    expect(
      coldReadCredentials({
        ...backup,
        R2_COLD_READ_ACCESS_KEY_ID: "cold-id",
        R2_COLD_READ_SECRET_ACCESS_KEY: "cold-secret",
      }),
    ).toEqual({ accessKeyId: "cold-id", secretAccessKey: "cold-secret" });
    expect(() => coldReadCredentials({ ...backup, R2_COLD_READ_ACCESS_KEY_ID: "cold-id" })).toThrow(
      /juntos/,
    );
  });
});
