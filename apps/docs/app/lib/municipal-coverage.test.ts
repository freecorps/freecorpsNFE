import { expect, it } from "vite-plus/test";
import data from "./coverage.json";
import { findMunicipalities, parseCoverage } from "./municipal-coverage";

const { rows } = parseCoverage(data);
it("encontra por IBGE e nome/UF sem misturar homônimos nem exigir acentos", () => {
  expect(findMunicipalities(rows, "sao paulo/sp")).toEqual(findMunicipalities(rows, "3550308"));
  expect(findMunicipalities(rows, "São Paulo - SP")).toEqual([
    ["3550308", "São Paulo", "SP", "sefin"],
  ]);
  expect(findMunicipalities(rows, "Fonte Boa/AM")).toEqual([
    ["1301605", "Fonte Boa", "AM", "outside"],
  ]);
  for (const term of [
    "",
    "---",
    "0000000",
    "355030",
    "Recife/SP",
    "Santa Maria/MA",
    "Santa Maria-MA",
  ])
    expect(findMunicipalities(rows, term)).toEqual([]);
});
