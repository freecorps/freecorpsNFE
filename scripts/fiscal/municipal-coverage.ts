import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { repoUrl } from "../lib/repo-root.mjs";
import { municipalitySource } from "../../packages/contracts/src/references";
import {
  type CompanyMunicipalities,
  coverageIndex,
  municipalCoverage,
  parseAdhesionSheet,
} from "../lib/municipal-coverage";

/**
 * Municipal coverage of the NFS-e issuance (#817; docs/plataforma/ISSUANCE.md, "Cobertura de
 * municípios"). Reads the official adhesion sheet, the IBGE list of municipalities and the
 * output of `operatorSummary:companyMunicipalities`, and prints JSON with IBGE codes and counts.
 * The companies file comes from production: errors never echo its content.
 */
const IBGE_URL = "https://servicodados.ibge.gov.br/api/v1/localidades/municipios";
const usage =
  "Uso: bun scripts/fiscal/municipal-coverage.ts --sheet municipios-aderentes-AAAAMMDD.xlsx (--companies empresas.json | --site)";

const { values } = parseArgs({
  options: { site: { type: "boolean" }, sheet: { type: "string" }, companies: { type: "string" } },
});
if (!values.sheet || Boolean(values.site) === Boolean(values.companies)) throw new Error(usage);

function sheetDate(path: string) {
  const match = /(?:^|[\\/])municipios-aderentes-(\d{4})(\d{2})(\d{2})\.xlsx$/.exec(path);
  if (!match)
    throw new Error(
      "Mantenha o nome oficial municipios-aderentes-AAAAMMDD.xlsx. A data da consulta pública vem desse nome.",
    );
  return `${match[3]}/${match[2]}/${match[1]}`;
}
const date = values.site ? sheetDate(values.sheet) : undefined;

const count = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;
const text = (value: unknown) => typeof value === "string";
const isCompanies = (value: unknown): value is CompanyMunicipalities => {
  const v = value as Partial<CompanyMunicipalities> | null;
  return (
    !!v &&
    count(v.read) &&
    typeof v.capped === "boolean" &&
    count(v.demonstration) &&
    Array.isArray(v.profiles) &&
    v.profiles.every((p) => text(p?.municipalityCode) && count(p?.companies)) &&
    Array.isArray(v.addresses) &&
    v.addresses.every((a) => text(a?.state) && text(a?.city) && count(a?.companies))
  );
};
function readCompanies(path: string) {
  let companies: unknown;
  try {
    companies = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    companies = null;
  }
  if (!isCompanies(companies)) {
    // The file carries production data: say what is wrong without printing it.
    throw new Error(
      "Arquivo de empresas ilegível: esperado o JSON de operatorSummary:companyMunicipalities.",
    );
  }

  return companies;
}
const response = await fetch(IBGE_URL, { signal: AbortSignal.timeout(30_000) });
if (!response.ok) throw new Error(`IBGE: HTTP ${response.status}`);
const ibge = municipalitySource.parse(await response.json()).map((m) => ({
  code: String(m.id),
  name: m.nome,
  state:
    m.microrregiao?.mesorregiao.UF.sigla ?? m["regiao-imediata"]["regiao-intermediaria"].UF.sigla,
}));

const sheet = parseAdhesionSheet(new Uint8Array(readFileSync(values.sheet)));
if (values.companies) {
  console.log(
    JSON.stringify(municipalCoverage(sheet, ibge, readCompanies(values.companies)), null, 2),
  );
} else {
  const { classify, unmatched } = coverageIndex(sheet, ibge);
  if (unmatched.length || sheet.length !== ibge.length)
    throw new Error(
      `Planilha com ${sheet.length} linhas para ${ibge.length} municípios do IBGE.${unmatched.length ? " Nomes sem IBGE: " + unmatched.join(", ") : " Confira se a planilha está completa."}`,
    );
  const rows = ibge
    .sort((a, b) => a.code.localeCompare(b.code))
    .map(({ code, name, state }) => [code, name, state, classify(code)]);
  writeFileSync(
    new URL("apps/docs/app/lib/coverage.json", repoUrl),
    JSON.stringify({ date, rows }) + "\n",
  );
}
