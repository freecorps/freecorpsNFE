import { describe, expect, it } from "vite-plus/test";
import { readWorkbook, sheetDate } from "./xlsx";
import { xlsx } from "../../tests/helpers/xlsx";

const book = (styles: string) =>
  xlsx({
    "xl/workbook.xml": `<workbook><sheets><sheet name="T" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/styles.xml": styles,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>0.07</v></c><c r="B1" s="1"><v>0.07</v></c><c r="C1" s="2"><v>0.07</v></c></row></sheetData></worksheet>`,
  });

describe("leitor de XLSX", () => {
  it("reconhece o percentual direto e o herdado do estilo de célula pelo xfId", () => {
    const [row] = readWorkbook(
      book(
        `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="0.0&quot;x&quot;%"/></numFmts>` +
          `<cellStyleXfs><xf numFmtId="0"/><xf numFmtId="9"/></cellStyleXfs>` +
          `<cellXfs><xf numFmtId="0" xfId="1"/><xf xfId="1"/><xf numFmtId="164"/></cellXfs></styleSheet>`,
      ),
    ).sheet(() => true);
    // The cell format's own numFmtId wins over its style; without one, the style's applies.
    expect([0, 1, 2].map((c) => row?.get(c)?.percent)).toEqual([false, true, true]);
  });

  it("recusa data em texto que não existe no calendário", () => {
    expect(sheetDate("28/02/2026")).toBe("2026-02-28");
    expect(sheetDate("29/02/2028")).toBe("2028-02-29");
    for (const text of ["31/02/2026", "29/02/2026", "00/01/2026", "01/13/2026"])
      expect(() => sheetDate(text, "CFOP_INVALID_DATE"), text).toThrow("CFOP_INVALID_DATE");
  });
});
