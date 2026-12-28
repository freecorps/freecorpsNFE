import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import {
  compareNfseSurvey,
  describeNfseFinding,
  parsePortalPage,
  portalApiUrl,
  portalPath,
} from "../lib/nfse-portal.mjs";
import { repoUrl } from "../lib/repo-root.mjs";

const schemas = new URL("packages/fiscal-nfse/schemas/", repoUrl);
const read = (name: string) => JSON.parse(readFileSync(new URL(name, schemas), "utf8"));
const DOCS = "https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica";

describe("portal da NFS-e", () => {
  it("lê os arquivos dos blocos da página, em HTML, em link e em caminho relativo, sem repetir", () => {
    const page = JSON.stringify({
      // `items` lista também o que a página já não aponta.
      items: [{ "@id": `${DOCS}/producao-restrita/antigo.zip` }],
      blocks: {
        a: { html: `<p><a href="${DOCS}/x/a%20b.zip/@@download/file">A</a> e a.pdf no texto</p>` },
        b: { rows: [{ value: { url: `${DOCS}/x/a%20b.zip` } }] },
        c: { href: "/biblioteca/documentacao-tecnica/x/c.pdf" },
        d: { url: "https://example.invalid/nfse/pt-br/d.zip", page: `${DOCS}/x` },
      },
    });
    expect(parsePortalPage(page)).toEqual([
      "biblioteca/documentacao-tecnica/x/a b.zip",
      "biblioteca/documentacao-tecnica/x/c.pdf",
    ]);
  });

  it("página sem blocos ou sem arquivo é falha de leitura, não retirada", () => {
    expect(() => parsePortalPage("{}")).toThrow("PORTAL_BLOCKS_NOT_FOUND");
    expect(() => parsePortalPage('{"blocks":{"a":{"text":"manutenção"}}}')).toThrow(
      "PORTAL_PAGE_EMPTY",
    );
    expect(() => portalApiUrl("https://example.invalid/nfse/pt-br/x")).toThrow(
      "PORTAL_PAGE_INVALID",
    );
  });

  it("aponta arquivo novo, retirado e pacote fixado sem decisão", () => {
    const [page, pin] = [`${DOCS}/x`, `${DOCS}/x/pin.zip`];
    const survey = {
      pages: [
        {
          page,
          files: [
            { path: "biblioteca/documentacao-tecnica/x/pin.zip", package: "pin" },
            { path: "biblioteca/documentacao-tecnica/x/velho.pdf", package: null },
          ],
        },
      ],
    };
    const paths = [
      "biblioteca/documentacao-tecnica/x/pin.zip",
      "biblioteca/documentacao-tecnica/x/novo.zip",
    ];
    const manifest = { sources: [{ id: "pin", source: pin }] };
    const findings = compareNfseSurvey([{ page, paths }], survey, manifest);
    expect(findings.map(describeNfseFinding)).toEqual([
      "Arquivo novo em x: biblioteca/documentacao-tecnica/x/novo.zip",
      "Saiu de x: biblioteca/documentacao-tecnica/x/velho.pdf",
    ]);
    const other = { sources: [{ id: "outro", source: pin }] };
    expect(compareNfseSurvey([{ page, paths: [paths[0]!] }], survey, other)).toContainEqual({
      kind: "unsurveyed-pin",
      path: paths[0],
      package: "outro",
    });
  });

  it("todo pacote fixado tem decisão no levantamento versionado", () => {
    const survey = read("portal-survey.json");
    const manifest = read("manifest.json");
    const pages = survey.pages.map((entry: { page: string; files: { path: string }[] }) => ({
      page: entry.page,
      paths: entry.files.map(({ path }) => path),
    }));
    expect(
      manifest.sources.map((source: { source: string }) => portalPath(source.source)),
    ).not.toContain(null);
    expect(compareNfseSurvey(pages, survey, manifest)).toEqual([]);
  });
});
