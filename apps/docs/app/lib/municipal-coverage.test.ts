import { expect, it } from "vite-plus/test";
import data from "./coverage.json";
import { findMunicipalities, parseCoverage } from "./municipal-coverage";

const { rows } = parseCoverage(data);
it("restringe o prefixo à UF e ordena os resultados pelo nome", () => {
  const matches = findMunicipalities([...rows].reverse(), "  sao   joao   / sp  ");
  expect(matches.map(([code]) => code)).toEqual(["3549102", "3549201", "3549250", "3549300"]);

  expect(findMunicipalities(rows, "São João").length).toBeGreaterThan(5);
  expect(findMunicipalities(rows, "1100015")).toEqual([
    ["1100015", "Alta Floresta D'Oeste", "RO", "simples-only"],
  ]);
});

it("encontra por IBGE e nome/UF sem misturar homônimos nem exigir acentos", () => {
  expect(findMunicipalities(rows, "sao paulo/sp")).toEqual(findMunicipalities(rows, "3550308"));
  expect(findMunicipalities(rows, "São Paulo - SP")).toEqual([
    ["3550308", "São Paulo", "SP", "simples-only"],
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
