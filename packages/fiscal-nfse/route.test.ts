import { describe, expect, it } from "vite-plus/test";
import { resolveRoute, type RouteInput } from "./src/index";

const CAMPINAS = "3509502";
const SAO_PAULO = "3550308";
const route = (input: Partial<RouteInput>) =>
  resolveRoute({
    municipioIbge: CAMPINAS,
    regime: "nao-optante",
    subitem: "17.01",
    date: "2026-12-15",
    ...input,
  });
const LISTED = ["1.03", "1.05", "1.09", "16.01", "01.05"];

describe("fora de Campinas", () => {
  it("padrão nacional vai para a Sefin Nacional, em qualquer data", () => {
    for (const date of ["2026-01-01", "2026-09-20", "2026-12-01"])
      expect(
        route({ municipioIbge: SAO_PAULO, regime: "simples-nacional", subitem: "1.05", date }),
      ).toEqual({
        kind: "nacional",
        provider: "nacional",
        target: "sefin-nacional",
        alternatives: [],
        ruleId: "nacional-padrao",
        source: "Padrão nacional da NFS-e (Sefin Nacional); ADR 0004",
      });
  });
});

describe("São Paulo (#963)", () => {
  const saoPaulo = (input: Partial<RouteInput>) => route({ municipioIbge: SAO_PAULO, ...input });

  it("não optante emite pela Nota Fiscal Paulistana, que a plataforma não opera", () => {
    for (const date of ["2026-10-31", "2026-11-01", "2027-01-04"])
      expect(saoPaulo({ date })).toMatchObject({
        kind: "unsupported",
        code: "ROUTE_MUNICIPAL_ISSUER",
        emitter: "paulistana",
        ruleId: "sao-paulo-nao-optante",
      });
  });

  it("ex-optante que permaneceu no Emissor Nacional segue nele desde 01/11/2026", () => {
    expect(saoPaulo({ formerSimples: true, date: "2026-11-01" })).toMatchObject({
      target: "sefin-nacional",
      ruleId: "sao-paulo-ex-simples",
    });
    expect(saoPaulo({ formerSimples: true, date: "2026-10-31" }).kind).toBe("unsupported");
  });

  it("a declaração não muda a rota de outro município", () => {
    expect(route({ formerSimples: true })).toEqual(route({}));
  });
});

describe("Campinas (ADR 0004)", () => {
  it("não optante de 21/09 a 30/09: ADN de Campinas, com ABRASF como alternativa", () => {
    for (const date of ["2026-09-21", "2026-09-30"])
      for (const subitem of ["1.05", "17.01"])
        expect(route({ subitem, date })).toMatchObject({
          kind: "nacional",
          target: "campinas-adn",
          alternatives: ["abrasf"],
          ruleId: "campinas-nao-optante-setembro",
        });
  });

  it("C3/C4: subitens listados escolhem até 30/11/2026 e são só ADN desde 01/12/2026", () => {
    for (const subitem of LISTED) {
      for (const date of ["2026-10-01", "2026-11-30"])
        expect(route({ subitem, date })).toMatchObject({
          kind: "nacional",
          target: "campinas-adn",
          alternatives: ["abrasf"],
          ruleId: "campinas-c3-subitens",
        });
      expect(route({ subitem, date: "2026-12-01" })).toMatchObject({
        kind: "nacional",
        target: "campinas-adn",
        alternatives: [],
        ruleId: "campinas-c4-subitens",
      });
    }
  });

  it("toda data de Campinas tem regra própria; nenhuma cai no padrão nacional", () => {
    for (
      let day = new Date("2026-09-15T12:00:00Z");
      day < new Date("2026-12-10");
      day.setUTCDate(day.getUTCDate() + 1)
    )
      for (const regime of ["simples-nacional", "nao-optante"] as const)
        for (const subitem of ["1.05", "17.01"]) {
          const result = route({ regime, subitem, date: day.toISOString().slice(0, 10) });
          expect(result.ruleId).toMatch(/^campinas-/);
        }
  });
});

describe("tabela e entrada", () => {
  it("sem regra vigente devolve unsupported explícito", () => {
    expect(
      resolveRoute(
        { municipioIbge: SAO_PAULO, regime: "nao-optante", subitem: "1.01", date: "2026-01-01" },
        [],
      ),
    ).toMatchObject({ kind: "unsupported", code: "ROUTE_NO_RULE", emitter: null });
  });
});
