import { describe, expect, it } from "vite-plus/test";
import {
  excelDecimal,
  parseClassTribSheet,
  parseCredPresSheet,
  parseCstSheet,
  rtcSourceVersion,
} from "./rtc-sheets";
import { readWorkbook } from "./xlsx";
import { referenceEntry } from "../../packages/contracts/src/references";
import { workbook, type SheetCell } from "../../tests/helpers/xlsx";

// Codes, names and articles invented for the test; the columns are those of IT 2025.002.
const cstHeader = [
  "CST-IBS/CBS",
  "Descrição CST-IBS/CBS",
  "ind_gIBSCBS",
  "ind_gIBSCBSMono",
  "ind_gRed",
  "ind_gDif",
  "ind_gTransfCred",
  "ind_ gCredPresIBSZFM",
  "ind_gAjusteCompet",
  "ind_RedutorBC",
];
const cstRow = (code: string, extra: Record<number, SheetCell> = {}): SheetCell[] => {
  const base: SheetCell[] = [code, "Situação  inventada", "1", "0", "1", "0", "0", "1", "0", "0"];
  for (const [i, v] of Object.entries(extra)) base[Number(i)] = v;
  return base;
};
const classHeader = [
  "CST-IBS/CBS",
  "Descrição CST-IBS/CBS",
  "cClassTrib",
  "Nome cClassTrib",
  "Descrição cClassTrib",
  "LC Redação",
  "LC 214/25",
  "Tipo de Alíquota",
  "pRedIBS",
  "pRedCBS",
  "ind_gTribRegular",
  "ind_gCredPresOper",
  "ind_gMonoPadrao",
  "ind_gMonoReten",
  "ind_gMonoRet",
  "ind_gpBioDiferenca",
  "ind_gEstornoCred",
  "tpRBSN",
  "tpDoacao",
  "dIniVig",
  "dFimVig",
  "DataAtualização",
  "indNFeABI",
  "indNFe",
  "indNFCe",
  "indCTe",
  "indCTeOS",
  "indBPe",
  "indBPeTA",
  "indBPeTM",
  "indNF3e",
  "indNFSe",
  "indNFSe Via",
  "indNFCom",
  "indNFAg",
  "indNFGas",
  "indDERE",
  "indDIR",
  "indDUIMP",
  "ANEXO",
  "Link",
];
const classRow = (code: string, extra: Record<number, SheetCell> = {}): SheetCell[] => {
  const base: SheetCell[] = [
    code.slice(0, 3),
    "Situação inventada",
    code,
    "Classificação  inventada",
    "Descrição inventada\r\nem duas linhas.",
    "Texto da lei que fica na fonte.",
    "Art. 999",
    "Padrão",
    60,
    "33.299999999999997",
    "1",
    "0",
    "0",
    "0",
    "0",
    "0",
    "0",
    "9",
    "2",
    46023,
    null,
    46296,
    ...Array.from({ length: 17 }, (_, i) => (i === 1 ? "1" : "0")),
    null,
    "https://example.invalid/lei#art999",
  ];
  for (const [i, v] of Object.entries(extra)) base[Number(i)] = v;
  return base;
};
const credHeader = [
  "cCredPres",
  "Descrição",
  "LC 214/2025",
  "Apropria via NF?",
  "Apropria via evento?",
  "indDeduzCredPres",
  "ind_gCBSCredPres",
  "ind_gIBSCredPres",
  "Alíquota CBS",
  "Alíquota IBS",
  "pAliqCredPresCBS",
  "pAliqCredPresIBS",
  "pRedTransicaoIBS",
  "cClassTrib nota referenciada",
  "dIniVigCBS",
  "dFimVigCBS",
  "dIniVigIBS",
  "dFimVigIBS",
  "indDecPag",
  "indNFe",
  "indNFCe",
  "indCTe",
  "indNFSe",
];
const credRow = (code: string, extra: Record<number, SheetCell> = {}): SheetCell[] => {
  const base: SheetCell[] = [
    code,
    "Crédito presumido inventado.",
    "Texto da lei.",
    "1",
    "0",
    null,
    "1",
    "1",
    "Alíquota fixa",
    "Alíquota inventada",
    { percent: "7.0000000000000007E-2" },
    "I - 7,5% (inventado);\r\nII - 13,5%.",
    null,
    "Com incidência de CBS",
    46388,
    null,
    47119,
    null,
    "0",
    "1",
    "0",
    "0",
    "0",
  ];
  for (const [i, v] of Object.entries(extra)) base[Number(i)] = v;
  return base;
};
const classBook = (cst: SheetCell[][], classes: SheetCell[][]) =>
  readWorkbook(
    workbook([
      { name: "cClass 2026-09-01", rows: [classHeader, ...classes] },
      { name: "CST 2026-09-01", rows: [cstHeader, ...cst] },
      { name: "tpRBSN", rows: [["tpRBSN"]] },
    ]),
  );
const credBook = (rows: SheetCell[][], header = credHeader) =>
  readWorkbook(workbook([{ name: "cCredPres", rows: [header, ...rows] }]));

describe("tabelas IBS/CBS da RTC no portal", () => {
  it("lê o CST pelo cabeçalho sem espaços e ignora a legenda abaixo da tabela", () => {
    const rows = parseCstSheet(
      classBook(
        [cstRow("900"), cstRow("901", { 9: "1" }), [], [null, "Legenda:"], [null, "0 = Não"]],
        [],
      ),
    );
    expect(rows).toEqual([
      {
        code: "900",
        description: "Situação inventada",
        state: null,
        validFrom: null,
        validTo: null,
        details: {
          kind: "cst-ibs-cbs",
          ind_gIBSCBS: 1,
          ind_gIBSCBSMono: 0,
          ind_gRed: 1,
          ind_gDif: 0,
          ind_gTransfCred: 0,
          ind_gCredPresIBSZFM: 1,
          ind_gAjusteCompet: 0,
          ind_RedutorBC: 0,
        },
      },
      expect.objectContaining({
        code: "901",
        details: expect.objectContaining({ ind_RedutorBC: 1 }),
      }),
    ]);
    for (const parsed of rows) expect(referenceEntry.parse(parsed)).toEqual(parsed);
    expect(() => parseCstSheet(classBook([cstRow("900", { 2: "2" })], []))).toThrow(
      "CST_INVALID_INDICATOR: 900 ind_gIBSCBS",
    );
    expect(() => parseCstSheet(classBook([cstRow("90")], []))).toThrow("CST_INVALID_CODE");
    // Indicators without a code are a data row that lost its key, not a note.
    expect(() => parseCstSheet(classBook([cstRow("900", { 0: null })], []))).toThrow(
      "CST_INVALID_CODE",
    );
  });

  it("lê o cClassTrib com CST, percentuais exatos, datas seriais e indicadores", () => {
    const [row, ...others] = parseClassTribSheet(
      classBook([], [classRow("900001"), classRow("900002", { 8: { percent: 0.6 }, 20: 46023 })]),
    );
    expect(row).toEqual({
      code: "900001",
      description: "Classificação inventada",
      state: null,
      validFrom: "2026-01-01",
      validTo: null,
      details: expect.objectContaining({
        kind: "cclasstrib",
        cst: "900",
        note: "Descrição inventada\nem duas linhas.",
        legalBasis: "Art. 999",
        link: "https://example.invalid/lei#art999",
        rateType: "Padrão",
        pRedIBS: "60",
        pRedCBS: "33.3",
        ind_gTribRegular: 1,
        tpRBSN: 9,
        tpDoacao: 2,
        annex: null,
        updatedOn: "2026-10-01",
        indNFe: 1,
        indNFSeVia: 0,
      }),
    });
    expect(others[0]).toMatchObject({ validTo: "2026-01-01", details: { pRedIBS: "60" } });
    for (const parsed of [row!, ...others]) expect(referenceEntry.parse(parsed)).toEqual(parsed);
    expect(() => parseClassTribSheet(classBook([], [classRow("900001", { 8: "60%" })]))).toThrow(
      "XLSX_INVALID_NUMBER",
    );
    expect(() => parseClassTribSheet(classBook([], [classRow("900001", { 0: "9" })]))).toThrow(
      "CCLASSTRIB_INVALID_CST: 900001",
    );
    expect(() => parseClassTribSheet(classBook([], [classRow("900001", { 17: "A" })]))).toThrow(
      "CCLASSTRIB_INVALID_TPRBSN: 900001",
    );
    const renamed = readWorkbook(
      workbook([
        { name: "cClass", rows: [classHeader.with(9, "pRedCBS (%)"), classRow("900001")] },
        { name: "CST", rows: [cstHeader] },
      ]),
    );
    expect(() => parseClassTribSheet(renamed)).toThrow("CCLASSTRIB_COLUMN_MISSING: pRedCBS");
  });

  it("lê o cCredPres: alíquota em % vira decimal, regra fica texto e vigência cobre CBS e IBS", () => {
    const [first, second] = parseCredPresSheet(
      credBook([
        credRow("01"),
        credRow("02", {
          10: "pAliqCalculadaCBS",
          11: { percent: "7.4999999999999997E-2" },
          15: 47118,
          17: 47483,
        }),
      ]),
    );
    expect(first).toMatchObject({
      code: "01",
      validFrom: "2027-01-01",
      validTo: null,
      details: {
        kind: "ccredpres",
        apropriaViaNF: 1,
        apropriaViaEvento: 0,
        indDeduzCredPres: null,
        pAliqCredPresCBS: "7",
        pAliqCredPresCBSText: null,
        pAliqCredPresIBS: null,
        pAliqCredPresIBSText: "I - 7,5% (inventado);\nII - 13,5%.",
        pRedTransicaoIBS: null,
        cClassTribNota: "Com incidência de CBS",
        dIniVigCBS: "2027-01-01",
        dIniVigIBS: "2029-01-01",
        indNFe: 1,
      },
    });
    expect(second).toMatchObject({
      validFrom: "2027-01-01",
      validTo: "2029-12-31",
      details: {
        pAliqCredPresCBS: null,
        pAliqCredPresCBSText: "pAliqCalculadaCBS",
        pAliqCredPresIBS: "7.5",
      },
    });
    for (const parsed of [first!, second!]) expect(referenceEntry.parse(parsed)).toEqual(parsed);
    // A bare number could be 7% or 700%: without the % format the collector refuses it.
    expect(() => parseCredPresSheet(credBook([credRow("01", { 10: 0.07 })]))).toThrow(
      "CCREDPRES_INVALID_RATE_FORMAT pAliqCredPresCBS: 01",
    );
    expect(() => parseCredPresSheet(credBook([credRow("01", { 5: "sim" })]))).toThrow(
      "CCREDPRES_INVALID_INDICATOR: 01 indDeduzCredPres",
    );
    expect(() => parseCredPresSheet(credBook([credRow("1")]))).toThrow("CCREDPRES_INVALID_CODE");
  });

  it("converte o número da célula como o Excel o exibe, sem float", () => {
    for (const [raw, expected] of [
      ["7.0000000000000007E-2", "0.07"],
      ["7.4999999999999997E-2", "0.075"],
      ["33.299999999999997", "33.3"],
      ["60", "60"],
      ["0", "0"],
      ["1E2", "100"],
      ["1.2345678901234567", "1.23456789012346"],
      ["0.5", "0.5"],
    ])
      expect(excelDecimal(raw!)).toBe(expected);
    for (const raw of ["60%", "1,5", "-1", "abc", "1E-30"])
      expect(() => excelDecimal(raw)).toThrow();
  });

  it("tira a versão da IT do nome do arquivo e recusa outra tabela", () => {
    expect(rtcSourceVersion("Tabela IT 2025.002 v.1.71 - cClassTrib.xlsx", "cClassTrib")).toBe(
      "IT 2025.002 v1.71",
    );
    expect(rtcSourceVersion("IT 2025.002 v.1.70 - cCredPres.xlsx", "cCredPres")).toBe(
      "IT 2025.002 v1.70",
    );
    for (const [name, table] of [
      ["IT 2025.002 v.1.70 - cCredPres.xlsx", "cClassTrib"],
      ["Tabela IT 2023.002 v.1.71 - cClassTrib.xlsx", "cClassTrib"],
      ["Tabela IT 2025.002 v.1.71 - cClassTrib.pdf", "cClassTrib"],
      ["IT_2023_002_v2_10_Tabela_CFOP.xlsx", "cCredPres"],
    ] as const)
      expect(() => rtcSourceVersion(name, table)).toThrow("RTC_UNEXPECTED_FILE");
  });
});
