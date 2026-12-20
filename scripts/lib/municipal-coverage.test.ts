import { describe, expect, it } from "vite-plus/test";
import {
  municipalCoverage,
  parseAdhesionSheet,
  type CompanyMunicipalities,
} from "./municipal-coverage";
import { xlsx } from "../../tests/helpers/xlsx";

const header = [
  "Regiao",
  "UF",
  "NomeMunicipio",
  "StatusConvenioSEFIN",
  "AderenteAmbienteNacional",
  "AderenteEmissorNacional",
];
const letters = "ABCDEFGH";
/** The official sheet's layout, with public municipality names only. */
function sheet(rows: string[][], columns = header) {
  const shared: string[] = [];
  const body = [columns, ...rows]
    .map(
      (row, r) =>
        `<row r="${r + 1}">${row
          .map((value, c) => {
            shared.push(value.replace(/&/g, "&amp;").replace(/'/g, "&apos;"));
            return `<c r="${letters[c]}${r + 1}" t="s"><v>${shared.length - 1}</v></c>`;
          })
          .join("")}</row>`,
    )
    .join("");
  return xlsx({
    "xl/workbook.xml": `<workbook><sheets><sheet name="Plan1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<sst>${shared.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${body}</sheetData></worksheet>`,
  });
}
const row = (state: string, name: string, ambiente: string, emissor: string) => [
  "Região",
  state,
  name,
  ambiente === "Sim" ? "Conveniado Ativo" : "Conveniado - Nao Ativo",
  ambiente,
  emissor,
];

const ibge = [
  { code: "3550308", name: "São Paulo", state: "SP" },
  { code: "3509502", name: "Campinas", state: "SP" },
  { code: "2304400", name: "Fortaleza", state: "CE" },
  { code: "1100015", name: "Alta Floresta D'Oeste", state: "RO" },
  { code: "4116307", name: "Munhoz de Melo", state: "PR" },
  { code: "5300108", name: "Brasília", state: "DF" },
  { code: "1100023", name: "Ariquemes", state: "RO" },
];
const adhesion = parseAdhesionSheet(
  sheet([
    row("SP", "SAO PAULO", "Sim", "Sim"),
    row("SP", "CAMPINAS", "Sim", "Não"),
    row("CE", "FORTALEZA", "Sim", "Não"),
    row("RO", "ALTA FLORESTA D'OESTE", "Sim", "Sim"),
    row("PR", "MUNHOZ DE MELLO", "Sim", "Não"),
    row("DF", "BRASILIA", "Não", "Não"),
  ]),
);
const companies = (over: Partial<CompanyMunicipalities> = {}): CompanyMunicipalities => ({
  read: 0,
  capped: false,
  demonstration: 0,
  profiles: [],
  addresses: [],
  ...over,
});

describe("cobertura de municípios da emissão NFS-e", () => {
  it("classifica como a rota e a adesão tratam o município e prioriza os não atendidos", () => {
    const result = municipalCoverage(
      adhesion,
      ibge,
      companies({
        read: 9,
        demonstration: 1,
        profiles: [
          { municipalityCode: "3509502", companies: 2 },
          { municipalityCode: "2304400", companies: 1 },
        ],
        addresses: [
          { state: "SP", city: "São Paulo", companies: 1 },
          { state: "CE", city: "Fortaleza", companies: 1 },
          { state: "DF", city: "Brasília", companies: 2 },
          { state: "PR", city: "Munhoz de Mello", companies: 1 },
          { state: "XX", city: "Lugar Nenhum", companies: 1 },
        ],
      }),
    );
    expect(result.sheet).toEqual({ rows: 6, unmatched: [] });
    // Ariquemes is in the IBGE list and missing from this sheet: outside.
    expect(result.municipalities).toEqual({
      "own-route": 1,
      sefin: 1,
      // São Paulo adhered in the sheet, but the route refuses its non-opting provider (#963).
      "simples-only": 3,
      outside: 2,
    });
    expect(result.companies).toEqual({
      read: 9,
      capped: false,
      demonstration: 1,
      unresolved: 1,
      byClass: { "own-route": 2, sefin: 0, "simples-only": 4, outside: 2 },
    });
    expect(result.priority).toEqual([
      { municipalityCode: "2304400", coverage: "simples-only", companies: 2, withProfile: 1 },
      { municipalityCode: "5300108", coverage: "outside", companies: 2, withProfile: 0 },
      { municipalityCode: "3550308", coverage: "simples-only", companies: 1, withProfile: 0 },
      { municipalityCode: "4116307", coverage: "simples-only", companies: 1, withProfile: 0 },
    ]);
    // Only IBGE codes and counts leave: never the company side's names.
    expect(JSON.stringify(result.priority)).not.toMatch(/Fortaleza|Brasília|Lugar/);
  });
  it("recusa planilha com coluna renomeada, indicador desconhecido ou município repetido", () => {
    expect(() =>
      parseAdhesionSheet(
        sheet(
          [],
          header.map((h) => (h === "UF" ? "Estado" : h)),
        ),
      ),
    ).toThrow("COVERAGE_COLUMN_MISSING: UF");
    expect(() => parseAdhesionSheet(sheet([row("SP", "SAO PAULO", "Sim", "Talvez")]))).toThrow(
      "COVERAGE_INVALID_FLAG",
    );
    const twice = parseAdhesionSheet(
      sheet([row("SP", "SAO PAULO", "Sim", "Sim"), row("SP", "São Paulo", "Sim", "Não")]),
    );
    expect(() => municipalCoverage(twice, ibge, companies())).toThrow(
      "COVERAGE_DUPLICATE_SHEET_ROW",
    );
  });
});
