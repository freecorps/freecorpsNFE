import { ROUTE_RULES } from "../../packages/fiscal-nfse/src/route";
import { readFirstSheet } from "./xlsx";

/**
 * Crosses the official sheet of municipal adhesion to the NFS-e (gov.br/nfse, "Monitoramento das
 * Adesões") with where the deployment's companies are (`operatorSummary:companyMunicipalities`),
 * for #817. The sheet has no IBGE code, only UF and name, so both sides resolve to IBGE through
 * the IBGE list of municipalities. The result has IBGE codes and counts only: the company side
 * never leaves this module as a name.
 */

/** IBGE municipality: code of seven digits, name and UF. */
export interface IbgeMunicipality {
  code: string;
  name: string;
  state: string;
}

/**
 * How the issuance treats a municipality today, the same reading as the route and the adhesion
 * check (`packages/fiscal-nfse/src/route.ts`, `platform/convex/lib/municipalAdhesion.ts`):
 * - `own-route`: a rule of the route sends it to its own target (Campinas, ADR 0004);
 * - `sefin`: adhered to the Emissor Nacional, every regime issues by the Sefin Nacional;
 * - `simples-only`: only the Simples Nacional issues by the Sefin; the non-opting provider is
 *   refused, because the municipality is in the Ambiente Nacional without the Emissor Nacional
 *   (`ROUTE_NO_ADHESION`) or because a rule of the route says so (São Paulo, #963);
 * - `outside`: not active in the Ambiente Nacional, or absent from the sheet.
 */
export type CoverageClass = "own-route" | "sefin" | "simples-only" | "outside";

/** Upper case, no accents, any run of other characters as one space. */
export function municipalityKey(state: string, name: string) {
  const plain = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
  return `${state.trim().toUpperCase()} ${plain}`;
}

/**
 * Names that the sheet (the municipalities' own registration) spells differently from the IBGE,
 * checked against the IBGE list of 14/12/2026: old names, other spellings, a shorter form. Key by
 * `municipalityKey`, value the IBGE code. A company address may use either name.
 */
export const NAME_ALIASES: Readonly<Record<string, string>> = {
  "BA LAGEDO DO TABOCAL": "2919058", // Lajedo do Tabocal
  "BA SANTA TERESINHA": "2928505", // Santa Terezinha
  "GO BOM JESUS": "5203500", // Bom Jesus de Goiás
  "MA GOVERNADOR EDISON LOBAO": "2104552", // Ribeirãozinho do Maranhão
  "MG SAO THOME DAS LETRAS": "3165206", // São Tomé das Letras
  "MT SANTO ANTONIO DO LEVERGER": "5107800", // Santo Antônio de Leverger
  "PR MUNHOZ DE MELLO": "4116307", // Munhoz de Melo
  "RN ARES": "2401206", // Arez
  "RN BOA SAUDE": "2405306", // Januário Cicco
  "RR SAO LUIZ": "1400605", // São Luiz do Anauá
  "SE AMPARO DE SAO FRANCISCO": "2800100", // Amparo do São Francisco
  "TO FORTALEZA DO TABOCAO": "1708254", // Tabocão
  "TO SAO VALERIO DA NATIVIDADE": "1720499", // São Valério
};

/** Resolves UF and name to the IBGE code, through the IBGE list and `NAME_ALIASES`. */
export function municipalityResolver(ibge: readonly IbgeMunicipality[]) {
  const codes = new Map<string, string>();
  for (const m of ibge) {
    if (!/^\d{7}$/.test(m.code)) throw new Error("COVERAGE_INVALID_IBGE_CODE");
    const key = municipalityKey(m.state, m.name);
    if (codes.has(key)) throw new Error("COVERAGE_DUPLICATE_IBGE_NAME");
    codes.set(key, m.code);
  }
  // An alias counts only while its code is in the IBGE list; a stale one leaves the row unmatched.
  const known = new Set(codes.values());
  return (state: string, name: string) => {
    const key = municipalityKey(state, name);
    const alias = NAME_ALIASES[key];
    return codes.get(key) ?? (alias && known.has(alias) ? alias : null);
  };
}

export interface AdhesionRow {
  state: string;
  name: string;
  ambienteNacional: boolean;
  emissorNacional: boolean;
}

const yesNo = (value: string | undefined, column: string) => {
  const text = value?.normalize("NFC").trim();
  if (text === "Sim") return true;
  if (text === "Não") return false;
  throw new Error(`COVERAGE_INVALID_FLAG: ${column}`);
};

/** The sheet's rows, by header: a renamed or missing column fails instead of reading wrong. */
export function parseAdhesionSheet(bytes: Uint8Array): AdhesionRow[] {
  const [head, ...rows] = readFirstSheet(bytes);
  if (!head) throw new Error("COVERAGE_EMPTY_SHEET");
  const at = new Map([...head].map(([index, name]) => [name.normalize("NFC").trim(), index]));
  const index = (name: string) => {
    const found = at.get(name);
    if (found === undefined) throw new Error(`COVERAGE_COLUMN_MISSING: ${name}`);
    return found;
  };
  const columns = {
    state: index("UF"),
    name: index("NomeMunicipio"),
    ambiente: index("AderenteAmbienteNacional"),
    emissor: index("AderenteEmissorNacional"),
  };
  return rows
    .filter((row) => row.size > 0)
    .map((row) => {
      const state = row.get(columns.state)?.trim() ?? "";
      const name = row.get(columns.name)?.trim() ?? "";
      if (!/^[A-Z]{2}$/.test(state) || !name) throw new Error("COVERAGE_INVALID_ROW");
      return {
        state,
        name,
        ambienteNacional: yesNo(row.get(columns.ambiente), "AderenteAmbienteNacional"),
        emissorNacional: yesNo(row.get(columns.emissor), "AderenteEmissorNacional"),
      };
    });
}

/** What `operatorSummary:companyMunicipalities` returns. */
export interface CompanyMunicipalities {
  read: number;
  capped: boolean;
  demonstration: number;
  profiles: Array<{ municipalityCode: string; companies: number }>;
  addresses: Array<{ state: string; city: string; companies: number }>;
}

const ruled = new Set(ROUTE_RULES.map((rule) => rule.municipioIbge).filter((code) => code !== "*"));
/** Ruled municipalities with a target of their own; the others only refuse a regime. */
const ownRoute = new Set(
  ROUTE_RULES.flatMap((rule) =>
    rule.result.kind === "nacional" && rule.result.target !== "sefin-nacional"
      ? [rule.municipioIbge]
      : [],
  ),
);

const classOf = (row: AdhesionRow | undefined, code: string): CoverageClass =>
  ownRoute.has(code)
    ? "own-route"
    : !row?.ambienteNacional
      ? "outside"
      : row.emissorNacional && !ruled.has(code)
        ? "sefin"
        : "simples-only";

const classes = (): Record<CoverageClass, number> => ({
  "own-route": 0,
  sefin: 0,
  "simples-only": 0,
  outside: 0,
});

/** Índice comum à consulta pública e à medição de demanda. */
export function coverageIndex(sheet: readonly AdhesionRow[], ibge: readonly IbgeMunicipality[]) {
  const resolve = municipalityResolver(ibge);
  const adhesion = new Map<string, AdhesionRow>();
  const unmatched: string[] = [];
  for (const row of sheet) {
    const code = resolve(row.state, row.name);
    if (!code) unmatched.push(`${row.state} ${row.name}`);
    else if (adhesion.has(code)) throw new Error(`COVERAGE_DUPLICATE_SHEET_ROW: ${code}`);
    else adhesion.set(code, row);
  }
  return { unmatched, classify: (code: string) => classOf(adhesion.get(code), code), resolve };
}

/**
 * The coverage: municipalities of the sheet and companies by class, and the municipalities with
 * companies that the issuance does not serve for every regime, most companies first. The sheet
 * rows that do not resolve to IBGE come by UF and name (public names of municipalities), so a
 * new spelling becomes an alias instead of a silent "outside".
 */
export function municipalCoverage(
  sheet: readonly AdhesionRow[],
  ibge: readonly IbgeMunicipality[],
  companies: CompanyMunicipalities,
) {
  const { unmatched, classify, resolve } = coverageIndex(sheet, ibge);
  const municipalities = classes();
  for (const m of ibge) municipalities[classify(m.code)]++;

  const demand = new Map<string, { companies: number; withProfile: number }>();
  const add = (code: string, count: number, withProfile: boolean) => {
    const entry = demand.get(code) ?? { companies: 0, withProfile: 0 };
    entry.companies += count;
    if (withProfile) entry.withProfile += count;
    demand.set(code, entry);
  };
  let unresolved = 0;
  for (const p of companies.profiles) add(p.municipalityCode, p.companies, true);
  for (const a of companies.addresses) {
    const code = resolve(a.state, a.city);
    if (code) add(code, a.companies, false);
    else unresolved += a.companies;
  }
  const byClass = classes();
  const rows = [...demand].map(([municipalityCode, count]) => {
    const coverage = classify(municipalityCode);
    byClass[coverage] += count.companies;
    return { municipalityCode, coverage, ...count };
  });
  return {
    sheet: { rows: sheet.length, unmatched },
    municipalities,
    companies: {
      read: companies.read,
      capped: companies.capped,
      demonstration: companies.demonstration,
      unresolved,
      byClass,
    },
    priority: rows
      .filter((row) => row.coverage === "simples-only" || row.coverage === "outside")
      .sort(
        (a, b) =>
          b.companies - a.companies ||
          b.withProfile - a.withProfile ||
          a.municipalityCode.localeCompare(b.municipalityCode),
      ),
  };
}
