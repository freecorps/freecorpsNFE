import { describe, expect, it } from "vite-plus/test";
import { processNfe } from "./src/index";
import { LIMITS } from "./src/xml";
import { accessKey, eventXml, nfeXml } from "./tests/danfeFixtures";

/**
 * A assinatura da NF-e e do evento referencia só o atributo `Id` (#69). Estes casos provam, pela
 * entrada pública, que um atributo id com outra grafia ou um elemento embrulhado não desviam a
 * referência. Dados sintéticos de `tests/danfeFixtures.ts`. Os casos do corpus `duplicate-id`
 * (Id repetido dentro do infNFe assinado) e `signature-wrapping` (cópia embrulhada dentro do
 * infNFe) seguem em pipeline.test.ts.
 */
const EVALUATED_AT = "2026-10-31T12:00:00-03:00";
const run = (xml: string) =>
  processNfe(new TextEncoder().encode(xml), { source: "synthetic", evaluatedAt: EVALUATED_AT });
const key = accessKey();
const invoiceId = `NFe${key}`;
const eventId = `ID110111${key}01`;

describe("referência da assinatura NF-e (#69)", () => {
  // O protocolo e o retorno do evento ficam fora do trecho assinado: o atributo extra não muda o
  // digest, e só a unicidade dos ids decide.
  const documents = [
    ["NF-e", () => nfeXml(), "<infProt>", invoiceId],
    ["evento", () => eventXml(key), '<retEvento versao="1.00"><infEvento>', eventId],
  ] as const;
  const withAttribute = (xml: string, anchor: string, attribute: string) =>
    xml.replace(anchor, `${anchor.slice(0, -1)} ${attribute}>`);

  it.each(
    documents.flatMap(([kind, xml, anchor, id]) =>
      ["ID", "id", "Id"].map((name) => [kind, name, xml, anchor, id] as const),
    ),
  )(
    "%s: recusa %s com o valor do Id assinado em outro elemento",
    (_kind, name, xml, anchor, id) => {
      const source = xml();
      const control = run(withAttribute(source, anchor, `${name}="${id}X"`));
      expect(control.checks.parsing.status).toBe("passed");
      expect(control.checks.signature).toEqual({
        status: "passed",
        code: "SIGNATURE_INTEGRITY_VALID",
      });

      const decoy = withAttribute(source, anchor, `${name}="${id}"`);
      expect(decoy).not.toBe(source);
      const result = run(decoy);
      expect(result.checks.parsing).toEqual({ status: "failed", code: "XML_DUPLICATE_ID" });
      expect(result.checks.signature.status).toBe("not_checked");
      expect(result.normalized).toBeNull();
    },
  );

  it("recusa um infNFe forjado que carrega o original assinado embrulhado", () => {
    const signed = nfeXml({ protocol: null });
    const original = /<infNFe [\s\S]*<\/infNFe>/.exec(signed)![0];
    const forgedKey = accessKey("11444777000161");
    const forged = original
      .replace("PRODUTO SINTETICO 1<", "PRODUTO FORJADO 1<")
      .replaceAll(key, forgedKey)
      .replace("</infNFe>", `<wrapper>${original}</wrapper></infNFe>`);
    const result = run(signed.replace(original, forged));
    expect(result.checks.parsing.status).toBe("passed");
    expect(result.checks.signature).toEqual({
      status: "failed",
      code: "SIGNATURE_INVALID_OR_UNSUPPORTED",
    });
    expect(result.signature.referenceSha256).toBeNull();
    // O original, sozinho, verifica: a recusa vem do embrulho, não da fixture.
    expect(run(signed).checks.signature.status).toBe("passed");
  });

  it(`verifica uma NF-e com o máximo de ${LIMITS.items} itens`, () => {
    const result = run(nfeXml({ items: LIMITS.items }));
    expect(result.checks).toMatchObject({
      parsing: { status: "passed" },
      xsd: { status: "passed" },
      signature: { status: "passed", code: "SIGNATURE_INTEGRITY_VALID" },
      normalization: { status: "passed" },
    });
    expect(
      result.normalized?.document.kind === "invoice" && result.normalized.document.products,
    ).toHaveLength(LIMITS.items);
  });
});
