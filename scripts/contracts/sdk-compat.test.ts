import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  compareSdk,
  declarationFiles,
  publicationRecord,
  readPublished,
  sha256,
  versionFailures,
} from "../lib/sdk-compat.mjs";
import { repoRoot } from "../lib/repo-root.mjs";

const root = repoRoot;
const { published } = readPublished(root);
const copy = resolve(root, published.declarations);
const compatPath = resolve(root, "packages/sdk/compat.ts");
const entries = published.entries as Record<string, string>;
const previous = Object.fromEntries(
  Object.entries(entries).map(([entry, path]) => [entry, join(copy, path)]),
);

// A fixture is the published copy with edits, served in memory at a path that does not exist,
// inside packages/sdk so that "zod" resolves as it does for the real copy.
// `changeBefore` edits the published side too, for shapes the real 0.2.0 does not have.
// `base` serves the fixture elsewhere.
function fixture(
  change: (files: Map<string, string>) => void,
  changeBefore?: (files: Map<string, string>) => void,
  base = resolve(root, "packages/sdk/published"),
) {
  const overlay = new Map<string, string>();
  const side = (name: string, edit: (files: Map<string, string>) => void) => {
    const directory = join(base, name);
    const files = new Map(
      declarationFiles(copy).map(({ path, bytes }) => [path, Buffer.from(bytes).toString("utf8")]),
    );
    edit(files);
    for (const [path, text] of files) overlay.set(join(directory, path), text);
    return Object.fromEntries(
      Object.entries(entries).map(([entry, path]) => [entry, join(directory, path)]),
    );
  };
  return compareSdk({
    previous: changeBefore ? side("fixture-before", changeBefore) : previous,
    next: side("fixture", change),
    compatPath,
    overlay,
  });
}

const edit = (files: Map<string, string>, path: string, from: string, to: string) => {
  const text = files.get(path)!;
  const next = text.replace(from, to);
  if (next === text) throw new Error(`Fixture sem efeito em ${path}`);
  files.set(path, next);
};
const index = "types/sdk/src/index.d.ts";
const contractWebhooks = "types/contracts/src/webhooks.d.ts";
// The published index imports and re-exports the route types from the contract; a fixture
// replaces both with local declarations built on top of them.
const routeTypes = (files: Map<string, string>, declarations: string[]) => {
  edit(
    files,
    index,
    'import { type RouteName, type RequestOf, type ResponseOf } from "../../contracts/src/external.js";\n',
    'import type { RouteName as BaseRoute, RequestOf as BaseRequest, ResponseOf as BaseResponse } from "../../contracts/src/external.js";\n' +
      declarations.join("\n") +
      "\n",
  );
  edit(
    files,
    index,
    'export type { RouteName, RequestOf, ResponseOf } from "../../contracts/src/external.js";\n',
    "",
  );
};
type Change = { subject: string; change: string; detail: string };
const subjects = (changes: Change[], kinds: string[]) =>
  changes.filter((c) => kinds.includes(c.change)).map((c) => c.subject);
const breaks = (changes: Change[]) =>
  changes.filter((c) => c.change === "breaking" || c.change === "removed");

describe("SDK compatibility gate against the published version (#135)", () => {
  // The first comparison of the process parses lib.dom and zod and checks the published copy (#345).
  // This case pays for it and stops at the compile error, before comparing; the cases after it
  // reuse that work and pay only their own comparison.
  it("refuses declarations that do not compile instead of reading them as any", () => {
    expect(() =>
      fixture((files) =>
        edit(files, contractWebhooks, "    eventId: string;\n", "    eventId: Unknown;\n"),
      ),
    ).toThrow("Declaração com erro");
  });

  // The current tree against the record runs in `ci:sdk` (bun run sdk:compat), without cache.
  it("classifies an untouched copy as equal, comparing every route", () => {
    const result = fixture(() => {});
    expect(result.changes).toEqual([]);
    expect(result.classification).toBe("equal");
    expect(result.checks).toBeGreaterThan(100);
  });

  // Each comparison compiles both declaration sets; one per case keeps each under the timeout
  // when the CI runs every area at once.
  describe("compares each generated resource method, its parameters and its return (#149)", () => {
    // The published client takes `companies` from the generated Resources; each case declares
    // its own on both sides instead and keeps the other resources as published.
    const resource =
      (list: string, get: string, more = "") =>
      (files: Map<string, string>) => {
        edit(
          files,
          index,
          "export interface FreecorpsClient extends Resources {",
          'export interface FreecorpsClient extends Omit<Resources, "companies"> {',
        );
        edit(
          files,
          index,
          "    private binary;\n",
          `    private binary;\n    readonly companies: {\n        readonly list: (${list}, options?: CallOptions) => Promise<ResponseOf<"listCompanies">>;\n        readonly get: (${get}) => Promise<ResponseOf<"getCompany">>;\n${more}    };\n`,
        );
      };
    const published = resource("params?: { cursor?: string; limit?: number }", "companyId: string");
    const withCount = resource(
      "params?: { cursor?: string; limit?: number }",
      "companyId: string",
      "        readonly count: () => Promise<number>;\n",
    );

    it("breaks on a removed method", () => {
      const dropped = fixture(published, withCount);
      expect(dropped.classification).toBe("breaking");
      expect(subjects(dropped.changes, ["removed"])).toContain(". FreecorpsClient.companies.count");
    });
  });

  it("names fields lost inside a route, even when the object is left empty", () => {
    const external = "types/contracts/src/external.d.ts";
    const result = fixture((files) => {
      edit(files, index, "    timeoutMs?: number;\n", "");
      edit(
        files,
        external,
        "exportId: z.ZodString;\n            }, z.core.$strict>;\n            query: z.ZodObject<{\n                cursor: z.ZodOptional<z.ZodString>;\n                limit: z.ZodOptional<z.ZodNumber>;\n            }, z.core.$strict>;",
        "exportId: z.ZodString;\n            }, z.core.$strict>;\n            query: z.ZodObject<{}, z.core.$strict>;",
      );
      edit(
        files,
        external,
        "sequence: z.ZodNumber;\n                    sha256: z.ZodString;\n                    size: z.ZodNumber;\n",
        "sequence: z.ZodNumber;\n                    sha256: z.ZodString;\n",
      );
    });
    expect(breaks(result.changes)).toEqual(
      expect.arrayContaining([
        {
          subject: ". ClientOptions",
          change: "breaking",
          detail: "campo timeoutMs removido",
        },
        {
          subject: "rota exportParts (entrada)",
          change: "breaking",
          detail: "campo RequestOf.query.cursor removido",
        },
        {
          subject: "rota exportParts (entrada)",
          change: "breaking",
          detail: "campo RequestOf.query.limit removido",
        },
        {
          subject: "rota exportParts (resposta)",
          change: "breaking",
          detail: "campo ResponseOf.data.page[].size removido",
        },
      ]),
    );
  });

  // A copy checked once passes elsewhere only while its imports reach the same files: served
  // outside packages/sdk, "zod" no longer resolves, and the copy must fail again.
  // Comparisons in one process skip a file already compiled with the same imports (#345): a change
  // in what the untouched sdk/src/webhooks.d.ts re-exports must check it again.
  it("refuses an unchanged declaration broken by a change in a file it imports", () => {
    expect(fixture(() => {}).classification).toBe("equal");
    expect(() =>
      fixture((files) =>
        edit(
          files,
          contractWebhooks,
          "export declare const webhookToleranceMs = 300000;\n",
          "export declare const webhookToleranceMsRenamed = 300000;\n",
        ),
      ),
    ).toThrow(/Declaração com erro: .*sdk[\\/]src[\\/]webhooks\.d\.ts/);
  });

  it("classifies a new route, symbol, member and a wider input as additive", () => {
    const result = fixture((files) => {
      routeTypes(files, [
        'export type RouteName = BaseRoute | "novaRota";',
        "export type RequestOf<K extends RouteName> = K extends BaseRoute ? BaseRequest<K> : { path: {}; query: {}; body: {} };",
        "export type ResponseOf<K extends RouteName> = K extends BaseRoute ? BaseResponse<K> : { data: string; requestId: string };",
        'export declare const sdkVersion = "0.2.0";',
      ]);
      edit(
        files,
        index,
        '    environment: "sandbox" | "production";\n',
        '    environment: "sandbox" | "production" | "homologacao";\n',
      );
      edit(
        files,
        index,
        "    private binary;\n",
        "    private binary;\n    ping(): Promise<void>;\n    static defaultTimeoutMs: number;\n",
      );
      edit(
        files,
        contractWebhooks,
        "    eventId: string;\n",
        "    eventId: string;\n    note?: string;\n",
      );
    });
    expect(breaks(result.changes)).toEqual([]);
    expect(result.classification).toBe("additive");
    expect(subjects(result.changes, ["added"])).toEqual(
      expect.arrayContaining([
        "rota novaRota",
        ". sdkVersion",
        ". FreecorpsClient.ping",
        ". FreecorpsClient (estático).defaultTimeoutMs",
      ]),
    );
    expect(subjects(result.changes, ["additive"])).toEqual(
      expect.arrayContaining([
        ". ClientOptions",
        ". WebhookEnvelope",
        "./webhooks WebhookEnvelope",
      ]),
    );
  });
});

describe("SDK version required by the change", () => {
  const record = { version: "0.1.0", contractVersion: "8.0.0" };
  const check = (version: string, classification: string, contractVersion = "8.0.0") =>
    versionFailures({ published: record, version, contractVersion, classification });

  it("refuses contract 9.0.0 with SDK 0.1.x, even with an equal API", () => {
    expect(check("0.1.0", "equal", "9.0.0")).toEqual([
      "o contrato passou de 8.0.0 para 9.0.0: o SDK precisa de 0.2.0 ou acima (está em 0.1.0, publicado 0.1.0)",
    ]);
    expect(check("0.1.4", "additive", "9.0.0")).toHaveLength(1);
    expect(check("0.2.0", "equal", "9.0.0")).toEqual([]);
  });

  it("refuses a version or contract below the published one and a malformed version", () => {
    expect(check("0.0.9", "equal")).toEqual(["versão 0.0.9 abaixo da publicada 0.1.0"]);
    expect(check("0.1.0", "equal", "7.0.0")).toEqual(["contrato 7.0.0 abaixo do publicado 8.0.0"]);
    expect(() => check("0.2.0-beta.1", "equal")).toThrow("Versão inválida");
  });
});

// A gzipped ustar archive, as npm and Bun write it, for the record tests.
function tarball(files: [string, string][]) {
  const blocks: Buffer[] = [];
  for (const [name, text] of files) {
    const body = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(body.length.toString(8).padStart(11, "0") + "\0", 124);
    header.write("00000000000\0", 136);
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\u000000", 257);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

describe("recording a publication", () => {
  const contents = (version: string, extra: [string, string][] = []): [string, string][] => [
    [
      "package/package.json",
      JSON.stringify({
        name: "@freecorps/freecorpsnfe-sdk",
        version,
        exports: { ".": { types: "./types/sdk/src/index.d.ts", import: "./index.js" } },
      }),
    ],
    ["package/index.js", "export {};\n"],
    ["package/types/sdk/src/index.d.ts", "export declare const x: 1;\n"],
    ["package/types/contracts/src/external.d.ts", 'export declare const apiVersion = "9.0.0";\n'],
    ...extra,
  ];
  const acceptedPath = "docs/v1.0/evidence/135/2026-11-12/accepted.json";
  const accept = (bytes: Buffer, version = "0.2.0") => ({
    codeSha: "a".repeat(40),
    packages: [{ name: "@freecorps/freecorpsnfe-sdk", version, sha256: sha256(bytes) }],
  });
  const record = (bytes: Buffer, accepted = accept(bytes), current?: unknown) =>
    publicationRecord({
      tarball: bytes,
      accepted,
      acceptedPath,
      publishedAt: "2026-11-12T10:00:00Z",
      current,
    });

  it("copies only the declarations of the accepted bytes and reads the contract from them", () => {
    const bytes = tarball(contents("0.2.0"));
    const { files, record: result } = record(bytes);
    expect(files.map((f) => f.path).toSorted((a, b) => a.localeCompare(b))).toEqual([
      "types/contracts/src/external.d.ts",
      "types/sdk/src/index.d.ts",
    ]);
    expect(result.published).toMatchObject({
      version: "0.2.0",
      contractVersion: "9.0.0",
      publishedAt: "2026-11-12T10:00:00.000Z",
      tarballSha256: sha256(bytes),
      accepted: acceptedPath,
      declarations: "packages/sdk/published/0.2.0",
      entries: { ".": "types/sdk/src/index.d.ts" },
    });
  });

  it("refuses other bytes, a manifest that disagrees and a lower version", () => {
    const bytes = tarball(contents("0.2.0"));
    expect(() => record(bytes, accept(tarball(contents("0.2.1"))))).toThrow("não é o aceito");
    const other = tarball(contents("0.3.0"));
    expect(() => record(other, accept(other, "0.2.0"))).toThrow("difere do aceite");
    expect(() => record(bytes, accept(bytes), { published: { version: "0.3.0" } })).toThrow(
      "abaixo da registrada",
    );
  });

  it("refuses unsafe paths in the tarball", () => {
    const bytes = tarball(contents("0.2.0", [["package/types/../../escape.d.ts", "x"]]));
    expect(() => record(bytes)).toThrow("Caminho de tarball inválido");
  });
});

describe("published SDK record", () => {
  const temporary = mkdtempSync(join(tmpdir(), "sdk-published-"));
  afterAll(() => rmSync(temporary, { recursive: true, force: true }));
  const stage = (mutate: (record: any) => void, tamper = false) => {
    const target = mkdtempSync(join(temporary, "root-"));
    for (const path of ["packages/sdk/published.json", published.accepted, published.declarations])
      cpSync(resolve(root, path), join(target, path), { recursive: true });
    const record = JSON.parse(readFileSync(join(target, "packages/sdk/published.json"), "utf8"));
    mutate(record);
    writeFileSync(join(target, "packages/sdk/published.json"), JSON.stringify(record));
    if (tamper) {
      const entry = entries["."];
      if (!entry) throw new Error("The published SDK has no root entry");
      const file = join(target, published.declarations, entry);
      writeFileSync(file, readFileSync(file, "utf8") + "export declare const extra: 1;\n");
    }
    return () => readPublished(target);
  };

  it("refuses an edited declarations copy", () => {
    expect(stage(() => {}, true)).toThrow("cópia das declarações difere do registro");
  });
});
