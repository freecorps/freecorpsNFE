import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { processNfe } from "../../packages/fiscal-nfe/src/index";
import { corpus, fixture } from "../../tests/helpers/nfe-corpus";
import { ORACLE_OPTIONS, oracleCases } from "../lib/nfe-oracle/cases";
import { MUTANTS } from "../lib/nfe-oracle/mutants";
import {
  EXPECTATIONS,
  formatReport,
  runOracle,
  type Expectations,
  type OracleReport,
  type Processor,
} from "../lib/nfe-oracle/oracle";

const expectations = (): Expectations => JSON.parse(readFileSync(EXPECTATIONS, "utf8"));
const cases = oracleCases();
// A referência roda uma vez por caso; cada chamada devolve uma cópia, que o mutante pode alterar.
const memo = new Map<string, unknown>();
const reference: Processor = (bytes, options) => {
  const id = createHash("sha256").update(bytes).digest("hex");
  if (!memo.has(id)) memo.set(id, processNfe(bytes, options as never));
  return structuredClone(memo.get(id));
};
const run = (candidate?: Processor, name?: string, expected = expectations()) =>
  runOracle({
    cases,
    reference,
    candidate,
    candidateName: name,
    expectations: expected,
    options: ORACLE_OPTIONS,
  });
const corpusKey = (xml: string) => /<chNFe>(\d{44})</.exec(xml)![1]!;
const divergent = (report: OracleReport) =>
  report.cases.filter((c) => c.divergences.length).map((c) => c.id);

describe("oráculo fiscal de NF-e", () => {
  it("passa com a referência em todo caso do corpus e nos gerados", () => {
    const ids = cases.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(corpus.cases.map((c) => c.id)));
    expect(ids).toEqual(
      expect.arrayContaining([1, 20, 100, 500, 990].map((n) => `signed-items-${n}`)),
    );
    const report = run(reference, "referência");
    expect(divergent(report)).toEqual([]);
    expect(report.summary).toMatchObject({ cases: cases.length, divergent: 0 });
    // As notas assinadas de 1 a 990 itens passam em tudo que o oráculo confere.
    for (const n of [1, 20, 100, 500, 990])
      expect(expectations().cases[`signed-items-${n}`]!.checks).toMatchObject({
        xsd: "passed:XSD_VALID",
        signature: "passed:SIGNATURE_INTEGRITY_VALID",
        normalization: "passed:NORMALIZATION_VALID",
        fiscalEvidence: "passed:PRESERVED_FISCAL_CLAIM_CONSISTENT",
      });
  });

  it("detecta a divergência intencional no XSD do detalhe do evento", () => {
    const report = run(MUTANTS["xsd-event-detail"]!(reference), "mutant:xsd-event-detail");
    const events = cases.filter((c) => {
      const result = reference(c.bytes, ORACLE_OPTIONS) as ReturnType<typeof processNfe>;
      return result.parsing?.document.kind === "event" && result.checks.xsd.status === "passed";
    });
    expect(events.map((c) => c.id)).toContain("event-110111");
    expect(divergent(report).sort()).toEqual(events.map((c) => c.id).sort());
    const cancel = report.cases.find((c) => c.id === "event-110111")!.divergences;
    expect(cancel).toContainEqual({
      against: "candidate",
      facet: "codes",
      path: "codes.xsd",
      expected: "XSD_VALID",
      actual: "XSD_INVALID",
    });
    expect(new Set(cancel.map((d) => d.facet))).toEqual(new Set(["checks", "codes"]));
  });

  it("detecta a divergência intencional de escala decimal no campo e no normalizado", () => {
    const report = run(MUTANTS["decimal-scale"]!(reference), "mutant:decimal-scale");
    expect(divergent(report)).toContain("signed-items-990");
    const paths = report.cases
      .find((c) => c.id === "signed-items-990")!
      .divergences.map((d) => d.path);
    expect(paths).toContain("fields.document.products[0].quantity");
    expect(paths).toContain("normalization.document.products[0].quantity.scale");
    // O limite de caminhos por face vale também para 990 itens divergentes.
    expect(paths.filter((p) => p.startsWith("fields."))).toHaveLength(20);
    expect(paths).toContain("fields (+1960 caminhos)");
    for (const c of report.cases)
      for (const d of c.divergences) expect(["fields", "normalization"]).toContain(d.facet);
  });

  it("acusa a referência que saiu do revisado e o caso que sumiu ou mudou de bytes", () => {
    const changed = expectations();
    const entry = changed.cases["event-110111"]!;
    entry.checks.xsd = "failed:XSD_INVALID";
    entry.digests["normalization.document"] = "000000000000";
    changed.cases["signed-items-20"]!.sha256 = "0".repeat(64);
    changed.cases["caso-retirado"] = { ...entry };
    const report = run(undefined, undefined, changed);
    expect(divergent(report).sort()).toEqual(["caso-retirado", "event-110111", "signed-items-20"]);
    const event = report.cases.find((c) => c.id === "event-110111")!.divergences;
    expect(event).toContainEqual({
      against: "expectation",
      facet: "checks",
      path: "xsd",
      expected: "failed:XSD_INVALID",
      actual: "passed:XSD_VALID",
    });
    expect(event.map((d) => d.path)).toContain("normalization.document");
    expect(report.cases.find((c) => c.id === "signed-items-20")!.divergences[0]).toMatchObject({
      facet: "input",
      path: "sha256",
    });
  });

  it("entrega os mesmos bytes, fonte e evaluatedAt e acusa o candidato que altera a entrada", () => {
    const seen: Array<{ source: string; evaluatedAt: string }> = [];
    const report = run((bytes, options) => {
      seen.push({ ...options });
      const result = reference(bytes, options);
      bytes[0] = 0;
      // A cópia das opções não deixa o candidato mudar o que a referência recebe depois.
      (options as { source: string }).source = "synthetic";
      return result;
    });
    expect(new Set(seen.map((o) => `${o.source}|${o.evaluatedAt}`))).toEqual(
      new Set([`imported-xml|${corpus.evaluatedAt}`]),
    );
    expect(divergent(report)).toHaveLength(cases.length);
    expect(report.cases[0]!.divergences).toEqual([
      expect.objectContaining({ against: "candidate", facet: "bytes" }),
    ]);
  });

  it("acusa campo removido, exceção e texto fora de enumeração sem repetir o texto", () => {
    const xml = fixture("event-110111").toString("utf8");
    const report = run((bytes, options) => {
      const result = reference(bytes, options) as ReturnType<typeof processNfe>;
      if (result.parsing?.document.kind === "invoice")
        delete (result.parsing.document as { nt2026008?: unknown }).nt2026008;
      if (result.parsing?.document.kind === "event") {
        result.checks.xsd.code = xml;
        result.checks.identity.code = result.parsing.document.key;
        Object.assign(result.metadata!.unsupportedFields, { [xml]: 1 });
      }
      if (result.parsing?.document.kind === "summary") throw new Error(xml);
      return result;
    });
    const at = (id: string) => report.cases.find((c) => c.id === id)!.divergences;
    expect(at("invoice-authorized")).toContainEqual(
      expect.objectContaining({ path: "fields.document.nt2026008", actual: "ausente" }),
    );
    expect(at("event-110111")).toContainEqual(
      expect.objectContaining({
        path: "codes.xsd",
        expected: "XSD_VALID",
        actual: expect.stringMatching(/^sha256:/),
      }),
    );
    expect(at("summary-authorized")).toContainEqual(
      expect.objectContaining({ facet: "exception", actual: "exceção" }),
    );
    const key = corpusKey(xml);
    for (const text of [formatReport(report), JSON.stringify(report)]) {
      expect(text).not.toContain("<");
      expect(text).not.toContain(key);
    }
  });

  it("não imprime XML nem valor de campo no relatório", () => {
    for (const name of Object.keys(MUTANTS)) {
      const report = run(MUTANTS[name]!(reference), `mutant:${name}`);
      for (const text of [formatReport(report), JSON.stringify(report)]) {
        expect(text).not.toContain("<");
        for (const value of [
          "11222333000181",
          "35260911222333000181550010000000691123456787",
          "PRODUTO",
          "2.0000",
        ])
          expect(text).not.toContain(value);
      }
    }
  });
});
