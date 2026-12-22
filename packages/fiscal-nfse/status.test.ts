import { createHash } from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
import { deriveNfseSituation, nfseEvidence, type NfseEvidence } from "./src/index";
import { CHAVE, eventXml, nationalInput, nfseXml } from "./tests/inputs";

/** `nfse-status/1` sobre XML sintético: nada aqui foi autorizado nem registrado pelo fisco. */
const evidence = (xml: string) => nfseEvidence(xml, createHash("sha256").update(xml).digest("hex"));
const invoice = evidence(nfseXml(nationalInput));
const cancellation = evidence(eventXml());

describe("deriveNfseSituation", () => {
  it("a nota é autorizada e o evento de cancelamento a cancela, em qualquer ordem e repetição", () => {
    expect(deriveNfseSituation([invoice])).toMatchObject({
      ruleVersion: "nfse-status/1",
      key: CHAVE,
      reportedStatus: "authorized",
      basis: "preserved-claims",
      assurance: "unverified-origin",
      liveConsultation: false,
      evidenceIds: [invoice.metadata.originalSha256],
      conflicts: [],
    });
    const orders: NfseEvidence[][] = [
      [invoice, cancellation],
      [cancellation, invoice],
      [cancellation, invoice, cancellation, invoice],
    ];
    const situations = orders.map((order) => deriveNfseSituation(order));
    expect(situations[0]).toMatchObject({ reportedStatus: "cancelled", key: CHAVE });
    expect(situations[0]!.evidenceIds).toHaveLength(2);
    for (const situation of situations) expect(situation).toEqual(situations[0]);
  });

  it("o evento que chega antes da nota já dá a situação do documento conhecido só por ele", () => {
    expect(deriveNfseSituation([cancellation])).toMatchObject({
      key: CHAVE,
      reportedStatus: "cancelled",
    });
  });

  it("evento que não cancela e original ilegível não mudam a situação", () => {
    const analysis = evidence(
      eventXml({
        group:
          `<e101103><xDesc>Solicitação de Análise Fiscal para Cancelamento de NFS-e</xDesc>` +
          `<cMotivo>1</cMotivo><xMotivo>Pedido sintético de análise fiscal</xMotivo></e101103>`,
      }),
    );
    const broken = evidence("<evento");
    const situation = deriveNfseSituation([invoice, analysis, broken]);
    expect(situation.reportedStatus).toBe("authorized");
    expect(situation.excluded).toEqual(
      [
        { id: analysis.metadata.originalSha256, reason: "EVENT_DOES_NOT_CHANGE_FISCAL_STATUS" },
        { id: broken.metadata.originalSha256, reason: "TECHNICAL_VALIDATION_FAILED" },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
  });

  it("afirmações que divergem viram conflito, nunca a última que chegou", () => {
    const otherKey = "35503082112223330001810000000000000043260800000002";
    const late = evidence(eventXml({ registeredAt: "2026-08-30T09:30:00-03:00" }));
    expect(deriveNfseSituation([invoice, cancellation, late])).toMatchObject({
      reportedStatus: "conflict",
      conflicts: expect.arrayContaining([
        `IMMUTABLE_CLAIM_CONFLICT:EVENT_REGISTERED_AT:${CHAVE}:101101:1`,
        `EVENT_IDENTITY_CONFLICT:${CHAVE}:101101:1`,
      ]),
    });
    // A leading zero in nSeqEvento names the same event.
    expect(
      deriveNfseSituation([cancellation, evidence(eventXml({ sequence: "001" }))]).reportedStatus,
    ).toBe("cancelled");
    expect(deriveNfseSituation([invoice, evidence(eventXml({ key: otherKey }))]).conflicts).toEqual(
      ["DOCUMENT_KEY_MISMATCH"],
    );
    const production = nfseXml({ ...nationalInput, tpAmb: 1 });
    expect(deriveNfseSituation([evidence(production), cancellation]).conflicts).toContain(
      "ENVIRONMENT_MISMATCH",
    );
    const disagreement = { ...invoice, document: { ...invoice.document!, number: "43" } };
    expect(deriveNfseSituation([invoice, disagreement]).conflicts).toEqual([
      `PROCESSING_DISAGREEMENT:${invoice.metadata.originalSha256}`,
    ]);
  });
});
