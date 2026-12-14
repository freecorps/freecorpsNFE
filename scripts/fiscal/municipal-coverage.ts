import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { municipalitySource } from "../../packages/contracts/src/references";
import {
  type CompanyMunicipalities,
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
  "Uso: bun scripts/fiscal/municipal-coverage.ts --sheet municipios-aderentes.xlsx --companies empresas.json";

const { values } = parseArgs({
  options: { sheet: { type: "string" }, companies: { type: "string" } },
});
if (!values.sheet || !values.companies) throw new Error(usage);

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
let companies: unknown;
try {
  companies = JSON.parse(readFileSync(values.companies, "utf8"));
} catch {
  companies = null;
}
if (!isCompanies(companies)) {
  // The file carries production data: say what is wrong without printing it.
  throw new Error(
    "Arquivo de empresas ilegível: esperado o JSON de operatorSummary:companyMunicipalities.",
  );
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
console.log(JSON.stringify(municipalCoverage(sheet, ibge, companies), null, 2));
