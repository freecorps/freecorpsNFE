/// <reference types="vite/client" />
import { beforeEach, expect, it } from "vite-plus/test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { FreecorpsClient } from "../../packages/sdk/src/index";
import { documentsFixture } from "../../tests/helpers/documents";
import { guideBlock } from "../../tests/helpers/guide";
import { usePlatformEnvironment } from "../../tests/helpers/platform";

/**
 * /docs/ibs-cbs-xml-nfe (#1428): its two notes imported, its script run and its tables compared with
 * what the API answers.
 */
usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3268",
  secret: "synthetic-ibs-cbs-guide",
});
const guide = readFileSync("apps/docs/content/docs/ibs-cbs-xml-nfe.mdx", "utf8");
type Fixture = Awaited<ReturnType<typeof documentsFixture>>;
type Fields = { path: string; value: string | { declared: string } }[];

let f: Fixture;
beforeEach(async () => {
  f = await documentsFixture();
  await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj: "12ABC34501DE35" }));
});
async function imported(name: string) {
  const { file } = await f.importXml(readFileSync(`apps/console/public/examples/${name}`));
  expect(file.code).toBe("IMPORTED");
  const checks = JSON.parse(file.result!).checks as Record<string, { status: string }>;
  for (const check of ["xsd", "identity", "signature"])
    expect(checks[check]!.status).toBe("passed");
  return file.documentId!;
}
async function read(documentId: string) {
  const lines: string[] = [];
  class Client extends FreecorpsClient {
    constructor(options: ConstructorParameters<typeof FreecorpsClient>[0]) {
      super({
        ...options,
        fetch: (input, init) => {
          const url = input as URL;
          return f.t.fetch(url.pathname + url.search, init);
        },
      });
    }
  }
  const script = ts
    .transpile(guideBlock(guide, "ler-ibs-cbs.ts"), {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    })
    .replace(/^import .*$/gm, "");
  const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
  await new AsyncFunction("FreecorpsClient", "process", "console", script)(
    Client,
    {
      env: {
        FREECORPS_API_KEY: f.secret,
        FREECORPS_COMPANY_ID: f.scope.companyId,
        FREECORPS_DOCUMENT_ID: documentId,
      },
    },
    { log: (...values: unknown[]) => lines.push(values.map(String).join(" ")) },
  );
  return `${lines.join("\n")}\n`;
}

it.each([
  ["nfe-ibs-cbs-2027.xml", "Nota com os grupos"],
  ["nfe-demonstracao.xml", "Nota sem os grupos"],
])("o script lê %s como o guia mostra", async (name, title) => {
  expect(await read(await imported(name))).toBe(guideBlock(guide, title));
});

it("as tabelas dizem o caminho e o valor que a API devolve", async () => {
  const id = await imported("nfe-ibs-cbs-2027.xml");
  const { payload, version } = (await (await f.get(`/v1/documents/${id}`)).json()).data;
  const items = await f.get(`/v1/documents/${id}/items`, `&versionId=${version.id}`);
  const { page } = (await items.json()).data;
  const fields = [...(page[0].taxes as Fields), ...(payload.totals as Fields)];
  const rows = [...guide.matchAll(/`(IBSCBS(?:Tot)?\.[\w.]+)`\s*\|\s*`([\d.]+)`/g)];
  expect(rows).toHaveLength(13);
  for (const [, path, value] of rows) {
    const found = fields.find((field) => field.path === path)?.value;
    expect(typeof found === "string" ? found : found?.declared, path).toBe(value);
  }
  expect(payload.declaredTotals).toEqual({ vNF: "100.00", vNFTot: "110.50" });
  // What the guide says stays only in the original.
  expect(JSON.stringify([payload, page])).not.toMatch(/vItem|CRT|tpRegimeIBSCBS/);
});
