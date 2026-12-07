import { describe, expect, it } from "vite-plus/test";
import { processNfe } from "./src/index";
import { LIMITS } from "./src/xml";
import { accessKey, eventXml, nfeXml, sign, unsignedNfe } from "./tests/danfeFixtures";

/**
 * A assinatura da NF-e e do evento referencia só o atributo `Id` (#69). Estes casos provam, pela
 * entrada pública, que um atributo id com outra grafia, prefixo ou elemento embrulhado não desviam
 * a referência. Dados sintéticos de `tests/danfeFixtures.ts`. Os casos do corpus `duplicate-id`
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

  const decoys: ReadonlyArray<readonly [string, (value: string) => string]> = [
    ...["ID", "id", "iD", "Id"].map((name) => [name, (v: string) => `${name}="${v}"`] as const),
    ["x:Id", (v: string) => `xmlns:x="urn:x" x:Id="${v}"`],
  ];

  it.each(
    documents.flatMap(([kind, xml, anchor, id]) =>
      decoys.map(([name, attribute]) => [kind, name, xml, anchor, id, attribute] as const),
    ),
  )(
    "%s: recusa %s com o valor do Id assinado em outro elemento",
    (_kind, _name, xml, anchor, id, attribute) => {
      const source = xml();
      const control = run(withAttribute(source, anchor, attribute(`${id}X`)));
      expect(control.checks.parsing.status).toBe("passed");
      expect(control.checks.signature).toEqual({
        status: "passed",
        code: "SIGNATURE_INTEGRITY_VALID",
      });

      const decoy = withAttribute(source, anchor, attribute(id));
      expect(decoy).not.toBe(source);
      const result = run(decoy);
      expect(result.checks.parsing).toEqual({ status: "failed", code: "XML_DUPLICATE_ID" });
      expect(result.checks.signature.status).toBe("not_checked");
      expect(result.normalized).toBeNull();
    },
  );

  // Wrapping: o infNFe assinado sai do lugar, embrulhado depois da Signature, e um infNFe forjado
  // ocupa o lugar dele. Cada caso diz qual camada recusa.
  describe("infNFe forjado com o original assinado embrulhado", () => {
    const signed = nfeXml({ protocol: null });
    const original = /<infNFe [\s\S]*<\/infNFe>/.exec(signed)![0];
    const forgedContent = original.replace("PRODUTO SINTETICO 1<", "PRODUTO FORJADO 1<");
    const wrap = (target: string, moved: string) =>
      signed.replace(original, target).replace("</NFe>", `<wrapper>${moved}</wrapper></NFe>`);
    const failed = { status: "failed", code: "SIGNATURE_INVALID_OR_UNSUPPORTED" };
    // O original movido perde o atributo Id (vira `Ref`), para que só o alvo tenha o Id assinado.
    const withoutId = original.replace(`Id="${invoiceId}"`, `Ref="${invoiceId}"`);

    it("controle: a NF-e assinada verifica, também com uma cópia sem Id embrulhada", () => {
      expect(run(signed).checks.signature).toEqual({
        status: "passed",
        code: "SIGNATURE_INTEGRITY_VALID",
      });
      const result = run(wrap(original, withoutId));
      expect(result.checks.parsing.status).toBe("passed");
      expect(result.checks.signature.status).toBe("passed");
    });

    it("recusa no parsing quando o forjado e o embrulhado têm o mesmo Id", () => {
      const result = run(wrap(forgedContent, original));
      expect(result.checks.parsing).toEqual({ status: "failed", code: "XML_DUPLICATE_ID" });
      expect(result.checks.signature.status).toBe("not_checked");
    });

    it("recusa na verificação do xml-crypto quando a URI aponta o forjado (digest)", () => {
      // URI, Id do alvo e unicidade conferem: só o digest do conteúdo forjado diverge.
      const result = run(wrap(forgedContent, withoutId));
      expect(result.checks.parsing.status).toBe("passed");
      expect(result.checks.signature).toEqual(failed);
      expect(result.signature.referenceSha256).toBeNull();
    });

    it("recusa quando o forjado troca o Id (URI e nó verificado, camadas redundantes)", () => {
      // O Id do alvo deixa de ser o da URI (`#NFe<chave original>`). Duas camadas de signature.ts
      // recusam isto, cada uma sozinha: a conferência da URI, antes do xml-crypto, e a do Id do nó
      // verificado contra o alvo, depois dele. O teste prende o par; tirar só uma delas não o falha.
      const forged = forgedContent.replaceAll(key, accessKey("11444777000161"));
      const result = run(wrap(forged, original));
      expect(result.checks.parsing.status).toBe("passed");
      expect(result.checks.signature).toEqual(failed);
      expect(result.signature.referenceSha256).toBeNull();
    });
  });

  // Assinatura válida cuja referência aponta para `ID` ou `id` em vez de `Id`: o `sign` dos
  // fixtures acha o atributo pela lista padrão do xml-crypto (Id, ID, id) e põe o valor na URI.
  const eventBody = /<evento [\s\S]*<\/evento>/.exec(eventXml(key))![0];
  const unsignedEvent = eventBody.replace(/<Signature[\s\S]*<\/Signature>/, "");
  const signedWith = {
    "NF-e": (name: string) =>
      sign(unsignedNfe().replace(`Id="${invoiceId}"`, `${name}="${invoiceId}"`), "infNFe", "NFe"),
    evento: (name: string) =>
      sign(unsignedEvent.replace(`Id="${eventId}"`, `${name}="${eventId}"`), "infEvento", "evento"),
  };
  it.each(["NF-e", "evento"] as const)("%s: controle assinado sobre Id verifica", (kind) => {
    expect(run(signedWith[kind]("Id")).checks.signature).toEqual({
      status: "passed",
      code: "SIGNATURE_INTEGRITY_VALID",
    });
  });
  it.each(["ID", "id"])("NF-e com a assinatura sobre infNFe/@%s: recusa no parsing", (name) => {
    const xml = signedWith["NF-e"](name);
    expect(xml).toContain(`URI="#${invoiceId}"`);
    // O parser exige infNFe/@Id (parser.ts) antes de qualquer verificação.
    const result = run(xml);
    expect(result.checks.parsing).toEqual({ status: "failed", code: "XML_FIELD_INVALID" });
    expect(result.checks.signature.status).toBe("not_checked");
  });
  it.each(["ID", "id"])(
    "evento com a assinatura sobre infEvento/@%s: recusa na assinatura",
    (name) => {
      const xml = signedWith.evento(name);
      expect(xml).toContain(`URI="#${eventId}"`);
      // O parsing do evento não lê o Id. signature.ts recusa primeiro o alvo sem `Id`, antes do
      // xml-crypto; atrás disso, a URI não confere com o Id ausente. Sem essas duas conferências, a
      // busca restrita a `Id` ainda recusa, porque não acha o alvo; sem ela também, a assinatura
      // sobre `ID` verificaria. A identidade recusa o Id do evento à parte.
      const result = run(xml);
      expect(result.checks.parsing.status).toBe("passed");
      expect(result.checks.signature).toEqual({
        status: "failed",
        code: "SIGNATURE_INVALID_OR_UNSUPPORTED",
      });
      expect(result.signature.referenceSha256).toBeNull();
      expect(result.checks.identity).toEqual({ status: "failed", code: "NFE_EVENT_ID_MISMATCH" });
    },
  );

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
