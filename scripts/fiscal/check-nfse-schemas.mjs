#!/usr/bin/env node
/**
 * Confere se o Portal NFS-e publicou, trocou ou retirou algum arquivo das páginas de documentação
 * técnica desde o levantamento em packages/fiscal-nfse/schemas/portal-survey.json. Só lê o portal;
 * não grava nada. Com --hashes, baixa também os pacotes de XSD fixados e compara o SHA-256.
 *
 * Saída 0: nada mudou. Saída 1: há diferença; revise e registre a decisão
 * (packages/fiscal-nfse/README.md, "Conferir o portal"). Saída 2: o portal não pôde ser lido.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  compareNfseSurvey,
  describeNfseFinding,
  parsePortalPage,
  portalApiUrl,
} from "../lib/nfse-portal.mjs";
import { repoUrl } from "../lib/repo-root.mjs";

const root = new URL("packages/fiscal-nfse/schemas/", repoUrl);
const read = (name) => JSON.parse(readFileSync(new URL(name, root), "utf8"));
const [survey, manifest] = [read("portal-survey.json"), read("manifest.json")];

async function download(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (freecorpsNFE schema check)",
      Accept: "application/json, */*",
    },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} em ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

let pages;
const changed = [];
try {
  pages = await Promise.all(
    survey.pages.map(async ({ page }) => ({
      page,
      paths: parsePortalPage((await download(portalApiUrl(page))).toString("utf8")),
    })),
  );
  if (process.argv.includes("--hashes"))
    for (const { id, source, archiveSha256 } of manifest.sources) {
      const archive = await download(`${source}/@@download/file`);
      const actual = createHash("sha256").update(archive).digest("hex");
      if (actual !== archiveSha256)
        changed.push({ kind: "hash-changed", package: id, actual, expected: archiveSha256 });
    }
} catch (error) {
  console.error(`Não foi possível ler o portal: ${error.message}`);
  process.exit(2);
}
const findings = [...compareNfseSurvey(pages, survey, manifest), ...changed];
console.log(
  `Portal NFS-e: ${pages.reduce((sum, { paths }) => sum + paths.length, 0)} arquivos em ` +
    `${pages.length} páginas; levantamento de ${survey.surveyedAt}; ` +
    `${manifest.sources.length} pacotes fixados.`,
);
for (const finding of findings) console.log("- " + describeNfseFinding(finding));
console.log(findings.length ? `${findings.length} diferença(s).` : "Nada mudou.");
process.exit(findings.length ? 1 : 0);
