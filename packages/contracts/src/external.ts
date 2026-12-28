// SPDX-License-Identifier: MIT
// Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA
/** Canonical public REST contract. No Convex validators or stored documents belong here. */
import { z } from "zod";
import { webhookEvents } from "./webhooks.js";
import {
  cClassTribReference,
  cCredPresReference,
  cfopReference,
  cstIbsCbsReference,
  municipalityNcmReference,
  referenceDate,
  referenceVersion,
} from "./references.js";
import { registryLookup } from "./registry.js";
import {
  documentModels,
  fiscalStatuses,
  nfseCompanyRoles,
  nfseKeyPattern,
  nfseNationalKeyPattern,
} from "./labels.js";
import { publicErrorReasons, publicErrorStatus } from "./errors.js";

export {
  publicErrorReasons,
  publicErrorStatus,
  retryablePublicErrors,
  type PublicErrorReason,
  type RetryablePublicError,
} from "./errors.js";

export const apiVersion = "10.0.0";
export const toJsonSchema = z.toJSONSchema;
export const id = z.string().min(1).max(128);
const text = z.string();
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positive = integer.min(1);
const nullableText = text.nullable();
const object = z.strictObject;
const environment = z.enum(["sandbox", "production"]);
export const exactDecimal = z
  .string()
  .regex(/^-?\d+(?:\.\d+)?$/)
  .describe("Decimal exato, preservado como string; nunca converter para ponto flutuante.");
export const fiscalStatus = z.enum(fiscalStatuses);
const party = object({
  kind: z.enum(["CPF", "CNPJ"]),
  document: text,
  name: nullableText,
  stateRegistration: nullableText,
});
const tax = z.discriminatedUnion("representation", [
  object({
    path: text,
    representation: z.literal("decimal"),
    value: exactDecimal,
    basis: z.literal("declared"),
  }),
  object({
    path: text,
    representation: z.literal("code"),
    value: text,
    basis: z.literal("declared"),
  }),
  object({
    path: text,
    representation: z.literal("text"),
    value: text,
    basis: z.literal("declared"),
  }),
]);
// Letters belong only to the first twelve CNPJ positions; preserve the alphanumeric corpus.
// Model 65 (NFC-e) shares the 4.00 layout and the key (#540).
const key = z.string().regex(/^[0-9]{6}[A-Z0-9]{12}[0-9]{2}(55|65)[0-9]{22}$/);
const fiscalEnvironment = z.enum(["1", "2"]);
const protocol = object({
  key,
  environment: fiscalEnvironment,
  status: text,
  number: nullableText,
  receivedAt: nullableText,
});
const eventFields = {
  key,
  author: party,
  type: text,
  sequence: text,
  occurredAt: text,
  description: text,
};
const officialCode = object({
  code: text.describe("Código oficial como declarado no XML."),
  label: nullableText.describe(
    "Descrição em português do código no schema fixado; null para código que ele não admite.",
  ),
});
export const nfePurposeInconsistency = z.enum(["B25.1-10", "B25.1-20", "B25.2-10", "B25.2-20"]);
const nfePurpose = object({
  code: nullableText.describe("finNFe como declarado; null quando o XML não o informa."),
  label: nullableText.describe(
    "Descrição da finalidade; null sem código ou com código não admitido.",
  ),
  creditNoteType: officialCode.nullable().describe("tpNFCredito; null quando o XML não o informa."),
  debitNoteType: officialCode.nullable().describe("tpNFDebito; null quando o XML não o informa."),
  inconsistencies: z
    .array(nfePurposeInconsistency)
    .describe(
      "Regras B25.1-10, B25.1-20, B25.2-10 e B25.2-20 da NT 2025.002 v1.52 que o XML declarado descumpre. Só informa; não altera a situação fiscal.",
    ),
});
export const nfePayload = z.discriminatedUnion("kind", [
  object({
    kind: z.literal("invoice"),
    key,
    environment: fiscalEnvironment,
    number: text,
    series: text,
    issuedAt: text,
    operation: text.describe("Natureza da operação (natOp), como declarada."),
    purpose: nfePurpose
      .nullable()
      .describe(
        "Finalidade da NF-e. null: versão processada antes do parser nfe-parser/3; reprocessar o documento a extrai do XML original.",
      ),
    issuer: party,
    recipient: party
      .nullable()
      .describe(
        "Destinatário; null quando o XML não o informa ou quando ele é do exterior, identificado por idEstrangeiro, que fica no XML original.",
      ),
    total: exactDecimal.describe("Valor total da NF-e em ICMSTot/vNF, como declarado."),
    declaredTotals: object({
      vNF: exactDecimal.describe('ICMSTot/vNF, "Valor Total da NF-e" no XSD; igual a total.'),
      vNFTot: exactDecimal
        .nullable()
        .describe(
          'total/vNFTot, "Valor total da NF-e com IBS / CBS / IS" (NT 2025.002 v1.52, campo W60); null quando o XML não o informa. Nunca é calculado.',
        ),
    }),
    totals: z.array(tax),
    nt2026008: object({
      vProdLiqTot: exactDecimal
        .nullable()
        .describe(
          'total/vProdLiqTot, "Valor Total Líquido dos Produtos ou Serviços (sem tributos)" (NT 2026.008 v1.00, campo W01a); null quando o XML não o informa.',
        ),
    })
      .nullable()
      .describe(
        "Campos da NT 2026.008, validados pelo XSD fixado. null: versão processada antes do parser nfe-parser/4; reprocessar o documento os extrai do XML original.",
      ),
    nt2026006: object({
      gPgtoVinc: z
        .array(
          object({
            nPag: text
              .regex(/^(?:[1-9]\d?|[1-8]\d{2}|9[0-8]\d|990)$/)
              .describe('gPgto/@nPag, "Número sequencial do pagamento", como declarado.'),
            idTransacao: text
              .regex(/^[\u0021-\u00FF][\u0020-\u00FF]{0,33}[\u0021-\u00FF]$/)
              .describe(
                'gPgto/@idTransacao, "Identificador da transação financeira, de acordo com a transação de pagamento", como declarado.',
              ),
            tpMeioPgto: text
              .regex(/^\d{2}$/)
              .describe(
                'gPgto/tpMeioPgto, "Código do meio de pagamento (ver IT DFe 2026.001)", com os dois dígitos declarados. O XSD só confere o formato; um código fora da tabela do IT DFe 2026.001 v1.01 continua aqui como declarado.',
              ),
            tpMeioPgtoLabel: nullableText.describe(
              "Descrição de tpMeioPgto na tabela do IT DFe 2026.001 v1.01 (15 Boleto, 17 Pix QRCode, 18 TED, 20 PIX chave ou QRCode estático, 23 Pix automático, 24 TEF / booktransfer); null para código fora dela, cuja rejeição na autorização o IT prevê; a plataforma não avalia essa regra. Derivada do código, não declarada no XML.",
            ),
            CNPJReceb: text
              .regex(/^[A-Z0-9]{12}\d{2}$/)
              .describe('gPgto/CNPJReceb, "CNPJ do recebedor do pagamento", como declarado.'),
            CNPJBasePSP: text
              .regex(/^[A-Z0-9]{8}$/)
              .describe(
                'gPgto/CNPJBasePSP, "CNPJ base da instituição financeira ou de pagamento", como declarado.',
              ),
          }),
        )
        .max(99)
        .nullable()
        .describe(
          'infNFe/gPgtoVinc, "Informações da Vinculação com a Transação de Pagamento" (NT 2026.006 v1.00), um item por gPgto, na ordem do XML; null quando o XML não informa o grupo.',
        ),
    })
      .nullable()
      .describe(
        "Campos da NT 2026.006, validados pelo XSD fixado. null: versão processada antes do parser nfe-parser/6; reprocessar o documento os extrai do XML original.",
      ),
    payment: object({
      detPag: z
        .array(
          object({
            indPag: z
              .enum(["0", "1"])
              .nullable()
              .describe(
                'detPag/indPag, "Indicador da Forma de Pagamento": 0, à vista; 1, a prazo; null quando o XML não o informa.',
              ),
            tPag: text
              .regex(/^\d{2}$/)
              .describe(
                'detPag/tPag, "Forma de Pagamento", com os dois dígitos declarados. O XSD só confere o formato; um código fora da tabela nacional continua aqui como declarado.',
              ),
            tPagLabel: nullableText.describe(
              "Descrição de tPag na Tabela de Meios de Pagamento nacional publicada em 06/03/2026; null para código fora dela. Derivada do código, não declarada no XML.",
            ),
            xPag: nullableText.describe(
              'detPag/xPag, "Descrição do Meio de Pagamento", como declarada; null quando o XML não a informa.',
            ),
            vPag: exactDecimal.describe('detPag/vPag, "Valor do Pagamento", como declarado.'),
            dPag: nullableText.describe(
              'detPag/dPag, "Data do Pagamento" (AAAA-MM-DD), como declarada; null quando o XML não a informa.',
            ),
            CNPJPag: nullableText.describe(
              'detPag/CNPJPag, "CNPJ transacional do pagamento", como declarado; null quando o XML não o informa.',
            ),
            UFPag: nullableText.describe(
              "detPag/UFPag, UF do CNPJ transacional; informada só junto de CNPJPag.",
            ),
            card: object({
              tpIntegra: z
                .enum(["1", "2"])
                .describe(
                  'card/tpIntegra, "Tipo de Integração do processo de pagamento com o sistema de automação da empresa": 1, integrado; 2, não integrado.',
                ),
              CNPJ: nullableText.describe('card/CNPJ, "CNPJ da instituição de pagamento".'),
              tBand: nullableText.describe(
                'card/tBand, "Bandeira da operadora de cartão", com os dois dígitos declarados.',
              ),
              cAut: nullableText.describe(
                'card/cAut, "Número de autorização da operação com cartões, PIX, boletos e outros pagamentos eletrônicos".',
              ),
              CNPJReceb: nullableText.describe(
                'card/CNPJReceb, "CNPJ do beneficiário do pagamento".',
              ),
              idTermPag: nullableText.describe(
                'card/idTermPag, "Identificador do terminal de pagamento".',
              ),
            })
              .nullable()
              .describe(
                'detPag/card, "Grupo de Cartões, PIX, Boletos e outros Pagamentos Eletrônicos"; null quando o XML não o informa.',
              ),
          }),
        )
        .max(100)
        .describe(
          'infNFe/pag/detPag, "Grupo de detalhamento da forma de pagamento", um item por detPag, na ordem do XML. Vazio só num XML sem o grupo pag ou com o grupo sem detPag, que o XSD recusa.',
        ),
      vTroco: exactDecimal
        .nullable()
        .describe('pag/vTroco, "Valor do Troco", como declarado; null quando o XML não o informa.'),
    })
      .nullable()
      .describe(
        "Informações de pagamento da NF-e (grupo pag), como declaradas. Não confirmam pagamento nem liquidação. null: versão processada antes do parser nfe-parser/9; reprocessar o documento as extrai do XML original.",
      ),
    protocol: protocol.nullable(),
  }),
  object({
    kind: z.literal("summary"),
    key,
    issuer: party,
    issuedAt: text,
    total: exactDecimal.describe("vNF do resumo (resNFe), como declarado."),
    status: text,
    protocolNumber: text,
    receivedAt: text,
  }),
  object({
    kind: z.literal("event-summary"),
    ...eventFields,
    protocolNumber: text,
    registeredAt: text,
  }),
  object({
    kind: z.literal("event"),
    ...eventFields,
    environment: fiscalEnvironment,
    cancellation: object({ protocolNumber: text, reason: text }).nullable(),
    correction: object({ text, conditions: text }).nullable(),
    manifestation: object({ reason: nullableText }).nullable(),
    receipt: object({
      key,
      environment: fiscalEnvironment,
      type: text,
      sequence: text,
      status: text,
      number: nullableText,
      registeredAt: nullableText,
    }).nullable(),
  }),
]);
export const nfeItem = object({
  item: text,
  code: text,
  description: text,
  ncm: text,
  cfop: text,
  cest: nullableText,
  purchaseOrder: nullableText,
  purchaseOrderItem: nullableText,
  unit: text,
  quantity: exactDecimal,
  unitPrice: exactDecimal,
  total: exactDecimal,
  tributaryUnit: text,
  tributaryQuantity: exactDecimal,
  tributaryUnitPrice: exactDecimal,
  gtin: object({
    commercial: text
      .nullable()
      .describe(
        'prod/cEAN, GTIN da unidade comercial, como declarado: texto com zeros à esquerda, "SEM GTIN" ou vazio. null: o XML não traz o elemento.',
      ),
    tributary: text
      .nullable()
      .describe(
        'prod/cEANTrib, GTIN da unidade tributável, como declarado: texto com zeros à esquerda, "SEM GTIN" ou vazio. null: o XML não traz o elemento.',
      ),
  })
    .nullable()
    .describe(
      "GTIN declarado no item, sem consulta ao Cadastro Centralizado de GTIN. Um código fora do padrão do XSD é mantido e a etapa XSD o recusa. null no objeto: versão processada antes do parser nfe-parser/10; reprocessar o documento o extrai do XML original.",
    ),
  nt2026008: object({
    vUnComLiq: exactDecimal
      .nullable()
      .describe(
        'prod/vUnComLiq, "Valor Líquido Unitário do Produto ou Serviço (sem tributos)" (NT 2026.008, I11b).',
      ),
    vProdLiq: exactDecimal
      .nullable()
      .describe(
        'prod/vProdLiq, "Valor Líquido do Produto ou Serviço (sem tributos)" (NT 2026.008, I11c).',
      ),
    vICMSPrevisto: exactDecimal
      .nullable()
      .describe(
        'ICMS/ICMSPrevistoPagtoAntecip/vICMSPrevisto, "Valor do ICMS Previsto" no grupo do ICMS previsto no pagamento antecipado (NT 2026.008, NB02).',
      ),
  })
    .nullable()
    .describe(
      "Campos da NT 2026.008, null em cada um quando o XML não o informa. null no objeto: versão anterior ao parser nfe-parser/4.",
    ),
  taxes: z.array(tax),
});
export const nfseKey = z.string().regex(nfseKeyPattern).max(128);
export const nfseNationalKey = z
  .string()
  .regex(nfseNationalKeyPattern)
  .describe(
    "Chave de acesso da NFS-e nacional, 50 posições, com letras maiúsculas só no CNPJ alfanumérico do emitente e no código aleatório, posições 46 a 49 (ADR 0018).",
  );
export const nfseCompanyRole = z
  .enum(nfseCompanyRoles)
  .describe(
    "Papel da empresa na NFS-e nacional, lido do XML: issuer (emitente, emit), taker (tomadora, toma) ou intermediary (intermediária, interm). Ausente nos demais documentos, inclusive na NFS-e ABRASF.",
  );
export const nfsePayload = object({
  kind: z.literal("service-invoice"),
  key: z.union([nfseKey, nfseNationalKey]),
  number: text,
  municipality: text.describe(
    "Código IBGE do município emissor: o da identidade nfse:... na ABRASF, infDPS/cLocEmi na NFS-e nacional.",
  ),
  municipalRegistration: nullableText,
  verificationCode: nullableText.describe(
    "Código de verificação da NFS-e ABRASF. null na NFS-e nacional, que não o tem: a chave de acesso faz esse papel.",
  ),
  issuedAt: text,
  competence: text,
  issuer: party,
  recipient: party
    .nullable()
    .describe(
      "Tomador; null sem tomador ou, na NFS-e nacional, com tomador no exterior identificado por NIF, que fica no XML original.",
    ),
  total: exactDecimal,
  serviceCode: text,
  description: text,
  values: z.array(object({ name: text, value: exactDecimal })),
});
export const nfseEventPayload = object({
  kind: z.literal("service-invoice-event"),
  key: nfseNationalKey.describe("chNFSe: a chave da NFS-e nacional a que o evento pertence."),
  environment: fiscalEnvironment.describe("tpAmb do pedido do evento."),
  author: party.describe(
    "CNPJAutor ou CPFAutor do pedido. O pedido não traz nome nem inscrição: name e stateRegistration vêm null.",
  ),
  type: text.describe(
    "Código do tipo do evento, como no grupo e{tipo} do pedido: 101101 cancelamento pelo emitente, 105102 cancelamento por substituição, 105104 cancelamento deferido por análise fiscal e 305101 cancelamento por ofício cancelam a nota; os demais não mudam a situação.",
  ),
  sequence: text.describe("nSeqEvento, como declarado."),
  occurredAt: text.describe("dhEvento do pedido."),
  registeredAt: text.describe("dhProc: quando o ambiente gerador registrou o evento."),
  description: text.describe("xDesc do grupo do tipo."),
  reason: object({ code: nullableText, text: nullableText })
    .nullable()
    .describe("cMotivo e xMotivo do grupo do tipo; null quando o grupo não traz nenhum dos dois."),
  replacementKey: nfseNationalKey
    .nullable()
    .describe("chSubstituta do cancelamento por substituição (105102); null nos demais tipos."),
});
/** CT-e 57 and CT-e OS 67 share the NF-e key layout with their own model (#560). */
export const cteKey = z.string().regex(/^[0-9]{6}[A-Z0-9]{12}[0-9]{2}(57|67)[0-9]{22}$/);
const ctePlace = object({
  municipalityCode: text.describe("Código IBGE do município (cMunIni ou cMunFim)."),
  municipality: text,
  state: text,
});
const cteReceipt = object({
  key: cteKey.nullable(),
  environment: fiscalEnvironment,
  type: nullableText,
  sequence: nullableText,
  status: text.describe("cStat do retEventoCTe: 135 registrado e vinculado ao CT-e."),
  number: nullableText,
  registeredAt: nullableText,
});
export const ctePayload = z
  .discriminatedUnion("kind", [
    object({
      kind: z.literal("transport"),
      key: cteKey,
      environment: fiscalEnvironment,
      number: text,
      series: text,
      issuedAt: text,
      cfop: text,
      operation: text.describe("Natureza da operação (natOp), como declarada."),
      purpose: text.describe("tpCTe: 0 normal, 1 complementar, 3 substituto."),
      modal: text.describe("ide/modal, com os dois dígitos declarados."),
      serviceType: text.describe("ide/tpServ, como declarado."),
      start: ctePlace
        .nullable()
        .describe("Início da prestação; null no CT-e OS que não o informa."),
      end: ctePlace.nullable().describe("Fim da prestação; null no CT-e OS que não o informa."),
      issuer: party,
      sender: party.nullable().describe("rem; null quando o XML não o informa."),
      shipper: party.nullable().describe("exped; null quando o XML não o informa."),
      receiver: party.nullable().describe("receb; null quando o XML não o informa."),
      recipient: party.nullable().describe("dest; null quando o XML não o informa."),
      taker: object({
        role: z
          .enum(["0", "1", "2", "3", "4"])
          .nullable()
          .describe(
            "toma3/toma ou toma4/toma do CT-e: 0 remetente, 1 expedidor, 2 recebedor, 3 destinatário, 4 outro. null no CT-e OS, cujo grupo toma é o próprio tomador.",
          ),
        party: party
          .nullable()
          .describe("O tomador resolvido; null quando o grupo apontado falta."),
      }),
      values: object({
        total: exactDecimal.describe("vPrest/vTPrest, como declarado."),
        net: exactDecimal
          .nullable()
          .describe("vPrest/vTPrestLiq da RTC; null quando o XML não o informa."),
        receivable: exactDecimal.describe("vPrest/vRec, como declarado."),
        components: z.array(object({ name: text, value: exactDecimal })),
      }),
      taxes: z.array(tax).describe("Cada folha de imp, com o caminho a partir de imp."),
      ibsCbs: object({
        cst: text,
        classification: text.describe("cClassTrib, como declarado."),
        base: exactDecimal.nullable(),
        ibsState: exactDecimal.nullable(),
        ibsMunicipality: exactDecimal.nullable(),
        ibs: exactDecimal.nullable(),
        cbs: exactDecimal.nullable(),
        simpleNational: object({ ibs: exactDecimal.nullable(), cbs: exactDecimal.nullable() })
          .nullable()
          .describe("gTribSN da NT 2026.005 (Simples Nacional); null sem o grupo."),
      })
        .nullable()
        .describe(
          "Resumo de imp/IBSCBS; null quando o XML não traz o grupo. Os demais campos do grupo ficam em taxes.",
        ),
      documentTotal: exactDecimal
        .nullable()
        .describe("imp/vTotDFe; null quando o XML não o informa."),
      nfeKeys: z
        .array(text)
        .describe("Chaves de NF-e de infCTeNorm/infDoc/infNFe, na ordem do XML. Vazia no CT-e OS."),
      complementedKeys: z
        .array(text)
        .describe("infCteComp/chCTe de um CT-e complementar, na ordem do XML."),
      protocol: object({
        key: cteKey,
        environment: fiscalEnvironment,
        status: text.describe("cStat do protCTe: 100 ou 150 autorizado."),
        number: nullableText,
        receivedAt: text,
      }).nullable(),
    }),
    object({
      kind: z.literal("transport-event"),
      key: cteKey,
      environment: fiscalEnvironment,
      author: party,
      type: text.describe(
        "tpEvento: 110111 cancelamento, 110110 carta de correção, 610110 prestação em desacordo, 610111 cancelamento do desacordo.",
      ),
      sequence: text,
      occurredAt: text,
      description: text,
      cancellation: object({ protocolNumber: text, reason: text }).nullable(),
      correction: object({
        items: z.array(object({ group: text, field: text, value: text, item: nullableText })),
        conditions: text,
      }).nullable(),
      disagreement: object({ observation: text }).nullable(),
      disagreementCancellation: object({ protocolNumber: text }).nullable(),
      receipt: cteReceipt.nullable(),
    }),
  ])
  .describe(
    "CT-e 57 e CT-e OS 67 importados (#560): transport é o documento, transport-event um evento dele.",
  );
export const documentPayload = z.union([nfePayload, nfsePayload, nfseEventPayload, ctePayload]);
export const documentKey = z.union([key, nfseKey, nfseNationalKey, cteKey]);
export const documentModel = z
  .enum(documentModels)
  .describe(
    "Modelo do documento: 55 (NF-e), 65 (NFC-e, desde #540), 57 (CT-e) e 67 (CT-e OS), desde #560, ou nfse. A lista cresce de forma aditiva; trate um valor desconhecido sem falhar.",
  );
/**
 * The first ID of a resource that came back from the cold archive under a new ID (ADR 0009, §6).
 * Absent on a resource never archived. Every route that takes an ID also accepts it, or any ID of
 * a later cycle, and answers the current resource under its new `id`.
 */
const originalId = id
  .optional()
  .describe(
    "Primeiro ID do recurso, presente só depois de ele voltar do arquivo frio com ID novo; ausente num recurso nunca arquivado. As rotas aceitam esse ID e respondem o recurso atual, com o id novo.",
  );
export const documentSummary = object({
  id,
  originalId,
  model: documentModel,
  key: documentKey,
  kind: text,
  importedAt: integer,
  issuedAt: nullableText,
  number: nullableText,
  issuer: nullableText,
  total: exactDecimal
    .nullable()
    .describe(
      "O mesmo total do payload; na NF-e 55 e na NFC-e 65 é vNF, nunca vNFTot; no CT-e e no CT-e OS é vTPrest. null em eventos.",
    ),
  completeness: z.enum(["full-xml", "summary", "event-only"]),
  source: z.enum(["imported-xml", "distribution-xml", "issued-xml"]),
  companyRole: nfseCompanyRole.optional(),
  fiscalStatus,
  cancellationUnread: z
    .literal(true)
    .optional()
    .describe(
      "Presente, com true, só na NFS-e emitida pela plataforma cujo cancelamento o fisco confirmou sem devolver um XML do evento que a plataforma leia. fiscalStatus vem apenas dos XMLs preservados e pode seguir authorized; trate a nota como cancelada. O campo sai quando o evento é lido e fiscalStatus passa a cancelled.",
    ),
  projectionState: z.enum(["pending", "ready", "unavailable", "limit-exceeded"]),
  versionId: id,
  resourceVersion: integer,
  processing: z.literal("complete"),
});
export const documentVersion = object({
  id,
  originalId,
  operationId: id,
  artifactId: id,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  source: z.enum(["imported-xml", "distribution-xml", "issued-xml"]),
  importedAt: integer,
  publishedAt: integer,
  parserVersion: text,
  normalizerVersion: nullableText,
  processorVersion: text,
  schema: nullableText,
  code: text,
  kind: text,
  itemCount: integer,
  originalAvailable: z.boolean(),
});
export const fiscalSituation = object({
  ruleVersion: z
    .enum(["nfe-status/1", "nfe-status/2", "cte-status/1", "nfse-status/1"])
    .describe(
      "Regra que produziu a situação. nfe-status/2 deixa a interpretação de um catálogo de schemas mais novo substituir a recusa apenas na etapa XSD por um catálogo mais antigo; uma situação gravada antes continua com nfe-status/1 até a próxima reconstrução. cte-status/1 é a do CT-e e do CT-e OS (#560): protocolo e evento de cancelamento preservados. nfse-status/1 é a da NFS-e nacional (ADR 0018): a NFS-e preservada a autoriza e um evento que cancela a cancela, sem conferir a assinatura. A lista cresce; trate um valor desconhecido sem falhar.",
    ),
  key: z.union([key, cteKey, nfseNationalKey]).nullable(),
  reportedStatus: fiscalStatus,
  basis: z.literal("preserved-claims"),
  assurance: z.literal("unverified-origin"),
  liveConsultation: z.literal(false),
  evidenceIds: z.array(id),
  excluded: z.array(object({ id, reason: text })),
  conflicts: z.array(text),
});
export const document = object({
  contractVersion: z.literal("documents/1"),
  model: documentModel,
  summary: documentSummary,
  payload: documentPayload,
  companyRole: nfseCompanyRole.optional(),
  version: documentVersion,
  fiscalSituation: fiscalSituation.nullable(),
  previousFiscalSituation: fiscalSituation.nullable(),
});
export const documentFile = object({
  id,
  originalId,
  name: text,
  sha256: text,
  size: integer,
  source: z.enum(["imported-xml", "distribution-xml", "issued-xml"]),
  importedAt: integer,
  originalAvailable: z.boolean(),
});
export const unclassifiedArtifact = object({
  id,
  originalId,
  name: text,
  sha256: text,
  importedAt: integer,
  size: integer,
  code: text,
  originalAvailable: z.boolean(),
});
export const operation = object({
  id,
  originalId,
  state: z.enum([
    "queued",
    "running",
    "retry_wait",
    "reconciling",
    "paused",
    "succeeded",
    "failed",
  ]),
  generation: integer,
  attempts: integer,
  nextAttemptAt: integer.nullable(),
  code: nullableText,
  result: nullableText,
  uncertain: z.boolean(),
});
export const importDocument = object({ documentId: id, versionId: id, number: text, code: text });
export const importFile = object({
  id,
  originalId,
  name: text,
  size: integer,
  sha256: text,
  state: z.union([z.enum(["reserved", "uploaded", "accepted", "expired"]), operation.shape.state]),
  operationId: id.nullable(),
  generation: integer,
  code: nullableText,
  documentId: id.nullable(),
  versionId: id.nullable(),
  documents: z.array(importDocument).optional(),
  result: nullableText,
});
export const importBatch = object({
  id,
  originalId,
  createdAt: integer,
  files: z.array(importFile),
});
const accepted = object({ operationId: id, reused: z.boolean() });
const endpointFields = { name: text, url: text, events: z.array(z.enum(webhookEvents)) };
export const endpoint = object({
  id,
  ...endpointFields,
  active: z.boolean(),
  version: positive,
  secretVersion: positive,
  previousUntil: integer.nullable(),
  createdAt: integer,
});
export const delivery = object({
  id,
  eventId: id,
  type: z.enum([...webhookEvents, "webhook.test"]),
  resourceVersion: positive,
  state: z.enum(["queued", "running", "retry_wait", "delivered", "failed", "paused"]),
  attempts: integer,
  resends: integer,
  generation: integer,
  nextAttemptAt: integer.nullable(),
  code: nullableText,
  httpStatus: integer.nullable(),
  durationMs: integer.nullable(),
  response: nullableText,
  createdAt: integer,
  canRetry: z.boolean(),
});
const company = object({
  id,
  name: text,
  cnpj: text,
  kind: z.enum(["declared", "demonstration"]),
  registryStatus: z.literal("not-consulted"),
  fiscalAccess: z.literal("not-configured"),
  archived: z
    .literal(true)
    .optional()
    .describe(
      "Só vem, com true, na empresa arquivada; ausente quer dizer empresa ativa. Com a empresa arquivada, as leituras seguem e as operações novas respondem COMPANY_ARCHIVED, menos cancelar NFS-e ou NF-e e inutilizar número. A lista de empresas omite as arquivadas. Estado reservado: a plataforma ainda não arquiva empresas.",
    ),
});

export const errorResponse = object({
  error: object({
    code: z.enum(
      Object.keys(publicErrorStatus) as [
        keyof typeof publicErrorStatus,
        ...(keyof typeof publicErrorStatus)[],
      ],
    ),
    message: text,
    retryable: z.boolean(),
    /**
     * Request field that failed validation, as a dotted path (`taker.document`; `url` of a
     * refused webhook destination, with `INVALID_REQUEST`; `files.0.sha256` with the item index).
     */
    field: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9_.]{0,79}$/)
      .optional(),
    /** Which check refused the request (#660), beside `code`. */
    reason: z
      .enum(publicErrorReasons)
      .describe("Causa da recusa, legível por máquina; `code` e o status continuam o contrato.")
      .optional(),
    /** Profile fields the issuance still needs (`NFSE_ROUTE_PROFILE_INCOMPLETE`). */
    missing: z
      .array(z.string().regex(/^[A-Za-z]{1,40}$/))
      .max(10)
      .optional(),
    /** Instant, in epoch ms, from which the capture may be resumed (`SOURCE_COOLDOWN`). */
    nextAllowedAt: integer
      .describe("Instante, em epoch ms, a partir do qual a captura pode ser retomada.")
      .optional(),
  }),
  requestId: id,
});
export const dataResponse = <T extends z.ZodType>(data: T) => object({ data, requestId: id });
const page = <T extends z.ZodType>(item: T) =>
  object({ page: z.array(item), nextCursor: nullableText });
const pagination = {
  cursor: text.max(8192).optional(),
  limit: z.number().int().min(1).max(50).optional(),
};
const companyPagination = { ...pagination, cursor: text.max(1024).optional() };
const companyQuery = { companyId: id };
const companyPage = { ...companyQuery, ...pagination };
const smallPage = { ...companyPage, limit: z.number().int().min(1).max(20).optional() };
const empty = object({});
const request = <P extends z.ZodRawShape, Q extends z.ZodRawShape, B extends z.ZodType>(
  path: P,
  query: Q,
  body: B,
) => object({ path: object(path), query: object(query), body });
const get = <P extends z.ZodRawShape, Q extends z.ZodRawShape>(path: P, query: Q) =>
  request(path, query, empty);
const post = <P extends z.ZodRawShape, B extends z.ZodType>(path: P, body: B) =>
  request(path, {}, body);
const importPath = { importId: id };
const filePath = { ...importPath, fileId: id };
const documentPath = { documentId: id };
const endpointPath = { endpointId: id };
/**
 * `idempotent` requires `Idempotency-Key`; `with-key` accepts it, and only a request that carries
 * it may be repeated; `never` ignores the header.
 */
export type RetryPolicy = "read" | "idempotent" | "with-key" | "never";
function route<I extends z.ZodType, O extends z.ZodType>(
  method: "GET" | "POST" | "PATCH",
  path: string,
  input: I,
  output: O,
  scope: string,
  retry: RetryPolicy = "never",
  status = 200,
) {
  return {
    method,
    path,
    input,
    output,
    scope,
    retry,
    status,
    idempotencyPattern: path.includes("webhook")
      ? "^[A-Za-z0-9_-]{8,128}$"
      : "^[\\x21-\\x7e]{1,128}$",
  };
}
const r = <I extends z.ZodType, O extends z.ZodType>(
  path: string,
  input: I,
  data: O,
  scope = "documents:read",
) => route("GET", path, input, dataResponse(data), scope, "read");
const w = <I extends z.ZodType, O extends z.ZodType>(
  path: string,
  input: I,
  data: O,
  scope: string,
  retry: RetryPolicy = "never",
) => route("POST", path, input, dataResponse(data), scope, retry);
export const captureConnection = object({
  id,
  organizationId: id,
  companyId: id,
  projectId: id,
  environment,
  state: z.enum(["active", "paused", "attention"]),
  version: positive,
  checkpoint: text,
  sourceCursor: nullableText,
  /** Last NSU the source reported (`maxNSU`); null until a query is answered, and in the NFS-e. */
  sourceMaxNsu: nullableText.describe(
    "Último NSU informado pela Receita (maxNSU); null até a primeira consulta respondida. Sempre null na captura de NFS-e: o Ambiente Nacional não o informa.",
  ),
  nextAllowedAt: integer,
  lastAttemptAt: integer.nullable(),
  lastSuccessAt: integer.nullable(),
  code: nullableText,
  received: integer,
  operationId: id.nullable(),
  operationState: nullableText,
  certificateState: text,
  certificateExpiresAt: integer.nullable(),
});
export const documentExport = object({
  id,
  // API keys export only documents; organization export belongs to the console's manager flow.
  selection: object({ kind: z.literal("document"), documentId: id, companyId: id, projectId: id }),
  environment,
  state: z.enum(["running", "succeeded", "failed", "revoked", "expired"]),
  createdAt: integer,
  expiresAt: integer,
  parts: integer,
  bytes: integer,
  code: nullableText,
});
export const exportPart = object({
  id,
  sequence: integer,
  sha256: text.regex(/^[a-f0-9]{64}$/),
  size: integer,
});
// NFS-e issuance (ADR 0004). Field semantics, limits and codes are validated by the domain, so the
// wire schema only fixes types and generous sizes: a precise code beats a generic 400.
const serviceValue = z
  .string()
  .regex(/^\d{1,13}(?:\.\d{1,2})?$/)
  .describe(
    "Valor do serviço em texto decimal, até 2 casas; nunca converter para ponto flutuante.",
  );
const issRate = z
  .string()
  .regex(/^\d{1,2}(?:\.\d{1,4})?$/)
  .describe(
    "Alíquota de ISS em %, texto decimal com até 4 casas; a DPS leva 2, então a 3ª e a 4ª só podem ser zero.",
  );
const field = (max: number) => text.max(max);
const nationalTaker = object({
  kind: z.literal("national"),
  document: field(32).describe("CPF ou CNPJ; pontuação é removida."),
  name: field(600),
  email: field(160).optional(),
  address: object({
    municipalityCode: field(16).describe("Código IBGE do município, 7 dígitos."),
    postalCode: field(16),
    street: field(512),
    number: field(128),
    complement: field(320).optional().describe("Complemento do endereço, até 156 caracteres."),
    district: field(128),
  }),
});
const foreignTaker = object({
  kind: z.literal("foreign"),
  nif: field(80)
    .optional()
    .describe(
      "Número de identificação fiscal no país do tomador, até 40 caracteres. Informe nif ou nifAbsence, exatamente um dos dois.",
    ),
  nifAbsence: z
    .number()
    .int()
    .min(1)
    .max(2)
    .optional()
    .describe(
      "Motivo da ausência do NIF, no lugar de nif: 1 dispensado do NIF, 2 não exigência do NIF.",
    ),
  name: field(600),
  email: field(160).optional(),
  // The DPS XSD requires the whole address abroad (TCEnderExt and TCEndereco). Empty or too long
  // values reach the domain, which answers ISSUANCE_FIELD_INVALID with the field.
  address: object({
    country: field(8).describe("ISO 3166-1 alfa-2, diferente de BR."),
    city: field(128).describe("Cidade, até 60 caracteres."),
    postalCode: field(32).describe("Código postal, até 11 caracteres."),
    state: field(128).describe("Estado, província ou região, até 60 caracteres."),
    street: field(512).describe("Logradouro, até 255 caracteres."),
    number: field(128).describe("Número, até 60 caracteres."),
    complement: field(320).optional().describe("Complemento do endereço, até 156 caracteres."),
    district: field(128).describe(
      "Bairro, até 60 caracteres; sem bairro no endereço, informe a região, o distrito ou N/A.",
    ),
  }),
});
export const issuanceRequest = object({
  companyId: id,
  activityCode: field(80),
  competence: field(16).describe("Mês de competência, AAAA-MM, até o mês da emissão em Brasília."),
  issueDate: field(16).optional().describe("Data civil da emissão em Brasília, AAAA-MM-DD."),
  invoiceDate: field(16)
    .optional()
    .describe(
      "Data da fatura da exportação, AAAA-MM-DD, não futura. Exigida quando a regra de câmbio do perfil NFS-e usa a data da fatura como referência da PTAX; recusada nos demais casos.",
    ),
  issuerEmail: field(160)
    .optional()
    .describe("E-mail do prestador na DPS; opcional quando o perfil NFS-e tem um."),
  market: z.enum(["domestic", "export"]),
  taker: z.discriminatedUnion("kind", [nationalTaker, foreignTaker]),
  description: field(4000),
  amount: object({ currency: field(8), value: serviceValue }),
  issRate: issRate.optional(),
  issWithheld: z.boolean(),
});
export const issuanceState = z.enum(["processing", "authorized", "rejected", "cancelled"]);
const rejection = object({ code: nullableText, message: text });
export const issuanceArtifact = object({
  id,
  originalId,
  kind: z.enum(["dps", "nfse", "danfse", "cancel-request", "cancel-event"]),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: integer,
  signed: z.boolean(),
  createdAt: integer,
});
export const issuanceCancellation = object({
  id,
  operationId: id,
  state: z.enum(["processing", "registered", "rejected"]),
  sequence: positive,
  reasonCode: z.enum(["1", "2", "9"]),
  reason: text,
  code: nullableText,
  rejections: z.array(rejection),
  alreadyRegistered: z.boolean(),
  createdAt: integer,
  updatedAt: integer,
});
export const issuance = object({
  id,
  originalId,
  companyId: id,
  projectId: id,
  environment,
  operationId: id,
  operationState: operation.shape.state,
  state: issuanceState,
  transport: z.enum(["simulated", "producao-restrita", "producao"]),
  target: text,
  series: text,
  number: positive,
  dpsId: text,
  issueDate: text,
  competence: text,
  market: z.enum(["domestic", "export"]),
  amount: object({ currency: text, value: exactDecimal }),
  serviceBrl: exactDecimal.nullable(),
  // Present only where they apply, like `originalId`: an issuance in reais still reads with an
  // SDK generated before them, which refuses any field it does not know.
  exchangeRule: object({
    quote: z.enum(["sale", "purchase"]),
    rounding: z.enum(["half-up", "truncate"]),
    reference: z.enum(["issue", "invoice"]),
  })
    .optional()
    .describe(
      "Regra de câmbio do perfil NFS-e congelada no aceite; só em moeda estrangeira (exportação).",
    ),
  invoiceDate: text
    .optional()
    .describe("Data da fatura congelada no aceite; só quando a regra de câmbio usa essa data."),
  exchange: object({
    currency: text,
    amount: exactDecimal,
    rate: exactDecimal,
    quoteDate: text,
    brlAmount: exactDecimal,
    source: z.enum(["ptax-bcb", "simulated"]),
    frozenAt: integer,
  }).nullable(),
  accessKey: nfseNationalKey.nullable(),
  nfseNumber: nullableText,
  documentId: id
    .optional()
    .describe(
      "Documento fiscal da NFS-e emitida, para GET /v1/documents/{documentId}, que exige documents:read. Presente só depois de o documento ser publicado, o que acontece logo após a autorização; ausente enquanto não há documento publicado, mesmo numa emissão authorized. Se o cancelamento for publicado antes da nota, o documento abre com payload.kind service-invoice-event até a nota completá-lo, no mesmo ID.",
    ),
  code: nullableText,
  rejections: z.array(rejection),
  artifacts: z
    .array(issuanceArtifact)
    .describe(
      "Os arquivos da nota e os dos pedidos de cancelamento, por `kind`; os dos pedidos, do mais novo ao mais antigo. Os da nota e os do pedido em `cancellation` estão sempre na lista.",
    ),
  historyTruncated: z
    .literal(true)
    .optional()
    .describe(
      "Presente só quando `artifacts` deixou de fora arquivos dos pedidos de cancelamento mais antigos.",
    ),
  cancellation: issuanceCancellation.nullable(),
  version: positive,
  createdAt: integer,
  updatedAt: integer,
});
const issuanceAccepted = object({ reused: z.boolean(), issuance });
/**
 * Whether the company can issue in the key's environment, and the profile's activities. Codes and
 * causes are text, not enums, so a new cause stays readable by an SDK generated before it.
 */
export const issuanceReadiness = object({
  companyId: id,
  environment,
  transport: issuance.shape.transport,
  fiscalValidity: z
    .boolean()
    .describe(
      "true só com o transporte producao: no sandbox a nota é simulada ou vai à homologação do fisco, sem validade fiscal.",
    ),
  ready: z
    .boolean()
    .describe(
      "true quando nenhuma verificação que não depende do pedido o recusaria. O pedido ainda confere atividade, rota, IBS/CBS, datas, valores, a alíquota e o cTribMun contra os parâmetros municipais, e o volume contra o estoque, as cotas e a taxa de operações. Sem plano sob a política de capacidade, ou com a organização arquivada, a própria leitura é recusada como toda chamada REST da organização.",
    ),
  blockers: z
    .array(
      object({
        code: text.describe(
          "Código de erro que o POST /v1/issuances responderia por este motivo: COMPANY_ARCHIVED, ISSUANCE_PRODUCTION_DISABLED, SCOPE_DENIED (plano, vigência, inventário de capacidade ou termos de uso), ISSUANCE_DEMONSTRATION_DENIED, NFSE_PROFILE_REQUIRED, NFSE_ROUTE_UNSUPPORTED ou CERTIFICATE_UNAVAILABLE.",
        ),
        cause: text.describe(
          "Causa estável: COMPANY_ARCHIVED, PRODUCTION_NOT_RELEASED, PRODUCTION_BLOCKED, FISCAL_ISSUANCE_DISABLED, PLAN_REQUIRED, PLAN_INACTIVE, CAPACITY_INVENTORY_REQUIRED, PLAN_WITHOUT_PRODUCTION, DEMONSTRATION_COMPANY, PROFILE_MISSING, ISSUER_CNPJ_UNSUPPORTED, MUNICIPALITY_NOT_ADHERENT, CERTIFICATE_MISSING, CERTIFICATE_EXPIRED, CERTIFICATE_UNUSABLE ou TERMS_OF_USE_REQUIRED.",
        ),
        message: text,
      }),
    )
    .describe("Na ordem em que o pedido recusa; o primeiro é o erro que ele responderia."),
  profile: object({
    version: positive,
    issuerEmailRequired: z
      .boolean()
      .describe(
        "true quando o perfil não tem e-mail do prestador e o pedido precisa de issuerEmail.",
      ),
    issRate: z
      .enum(["always", "when-withheld"])
      .describe(
        "Mercado interno: always exige issRate em todo pedido; when-withheld só com issWithheld true e recusa nos demais. Exportação não leva issRate.",
      ),
    invoiceDate: z
      .enum(["required-on-export", "not-allowed"])
      .describe(
        "required-on-export: a exportação em moeda estrangeira exige invoiceDate, porque a regra de câmbio do perfil usa a PTAX da data da fatura; not-allowed: o pedido não leva invoiceDate.",
      ),
    activities: z
      .array(
        object({
          code: text.describe("Valor de activityCode no pedido de emissão."),
          label: text,
          cnae: text,
          lc116Item: text,
          cTribNac: text,
          nbs: nullableText,
          description: nullableText,
        }),
      )
      .max(50),
  })
    .nullable()
    .describe("Perfil NFS-e em vigor; null quando a empresa não tem perfil."),
});
const issuanceRead = "documents:issue ou documents:cancel";
// NF-e 55 issuance (ADR 0016, docs/plataforma/NFE-ISSUANCE.md). Only the simulated sandbox in this
// version. As in the NFS-e, the wire schema fixes types and sizes; `checkNfeRequest` checks every
// value, group and total and answers NFE_ISSUE_* with `error.field`.
const nfeDecimal = (description: string) => text.max(32).describe(description);
const nfeAddress = object({
  street: field(120),
  number: field(120),
  complement: field(120).optional(),
  district: field(120),
  cityCode: field(16).describe("Código IBGE do município, 7 dígitos."),
  cityName: field(120),
  state: field(4).describe("UF, duas letras."),
  postalCode: field(16),
  phone: field(32).optional(),
});
const nfeTax = {
  cst: field(8),
  base: nfeDecimal("Base de cálculo em texto decimal.").optional(),
  rate: nfeDecimal("Alíquota em %, texto decimal.").optional(),
  amount: nfeDecimal("Valor em texto decimal.").optional(),
};
export const nfeIssuanceRequest = object({
  companyId: id,
  operationNature: field(120).describe("natOp, natureza da operação."),
  presence: field(4).describe("indPres, indicador de presença."),
  recipient: object({
    cnpj: field(32).describe("CNPJ do destinatário; pontuação é removida."),
    name: field(120),
    stateRegistration: field(32).describe("Inscrição estadual; ISENTO não é aceito nesta versão."),
    email: field(120).optional(),
    address: nfeAddress,
  }),
  items: z
    .array(
      object({
        code: field(120),
        gtin: field(32).optional(),
        description: field(240),
        ncm: field(16),
        cfop: field(8),
        unit: field(16),
        quantity: nfeDecimal("Quantidade comercial, texto decimal com até 4 casas."),
        unitPrice: nfeDecimal("Valor unitário, texto decimal com até 10 casas."),
        total: nfeDecimal("Valor bruto do item, texto decimal com 2 casas."),
        freight: nfeDecimal("Frete do item. Omita quando não houver: zero é recusado.").optional(),
        insurance: nfeDecimal(
          "Seguro do item. Omita quando não houver: zero é recusado.",
        ).optional(),
        discount: nfeDecimal(
          "Desconto do item. Omita quando não houver: zero é recusado.",
        ).optional(),
        other: nfeDecimal(
          "Outras despesas do item. Omita quando não houver: zero é recusado.",
        ).optional(),
        icms: object({
          cst: field(8).describe("CST do ICMS no CRT 3; CSOSN no CRT 1."),
          origin: field(4),
          baseReduction: nfeDecimal("Percentual de redução da base.").optional(),
          base: nfeTax.base,
          rate: nfeTax.rate,
          amount: nfeTax.amount,
        }),
        pis: object(nfeTax),
        cofins: object(nfeTax),
        ibsCbs: object({
          cst: field(8),
          classification: field(16),
          base: nfeDecimal("Base do IBS/CBS."),
          stateRate: nfeDecimal("Alíquota do IBS estadual."),
          stateAmount: nfeDecimal("IBS estadual."),
          municipalRate: nfeDecimal("Alíquota do IBS municipal."),
          municipalAmount: nfeDecimal("IBS municipal."),
          ibsAmount: nfeDecimal("IBS total."),
          cbsRate: nfeDecimal("Alíquota da CBS."),
          cbsAmount: nfeDecimal("CBS."),
        })
          .optional()
          .describe(
            "gIBSCBS do item: obrigatório no CRT 3 e no CRT 1 (Simples Nacional) cujo perfil NF-e declara o regime regular do IBS e da CBS; recusado no CRT 1 sem ele, que usa ibsCbsSimples.",
          ),
        simplesActivity: field(8)
          .optional()
          .describe(
            "cAtivSN, atividade do Simples Nacional: 01, a única aceita nesta versão. Só no CRT 1; obrigatório quando o item leva ibsCbs ou ibsCbsSimples.",
          ),
        ibsCbsSimples: object({
          cst: field(8),
          classification: field(16),
          ibsRate: nfeDecimal("pIBSSN, alíquota efetiva do IBS no Simples."),
          ibsAmount: nfeDecimal("vIBSSN."),
          cbsRate: nfeDecimal("pCBSSN, alíquota efetiva da CBS no Simples."),
          cbsAmount: nfeDecimal("vCBSSN."),
        })
          .optional()
          .describe(
            "gTribSN do item, do CRT 1 sem o regime regular do IBS e da CBS: obrigatório na nota emitida a partir de 01/03/2027 e opcional antes, em todos os itens ou em nenhum. Os totais ibsCbsBase, ibsState, ibsMunicipal, ibs e cbs vão em 0.00.",
          ),
      }),
    )
    .min(1)
    .max(990),
  totals: object({
    icmsBase: nfeDecimal("vBC."),
    icms: nfeDecimal("vICMS."),
    products: nfeDecimal("vProd."),
    freight: nfeDecimal("vFrete."),
    insurance: nfeDecimal("vSeg."),
    discount: nfeDecimal("vDesc."),
    pis: nfeDecimal("vPIS."),
    cofins: nfeDecimal("vCOFINS."),
    other: nfeDecimal("vOutro."),
    invoice: nfeDecimal("vNF, valor da nota."),
    ibsCbsBase: nfeDecimal("vBCIBSCBS."),
    ibsState: nfeDecimal("vIBSUF."),
    ibsMunicipal: nfeDecimal("vIBSMun."),
    ibs: nfeDecimal("vIBS."),
    cbs: nfeDecimal("vCBS."),
    ibsSimples: nfeDecimal(
      "vIBSSN total; obrigatório quando os itens levam ibsCbsSimples.",
    ).optional(),
    cbsSimples: nfeDecimal(
      "vCBSSN total; obrigatório quando os itens levam ibsCbsSimples.",
    ).optional(),
  }),
  freightMode: field(4).describe("modFrete."),
  payments: z
    .array(object({ method: field(4), amount: nfeDecimal("vPag.") }))
    .min(1)
    .max(100),
  additionalInfo: field(5000)
    .optional()
    .describe(
      'infCpl. No sandbox, os marcadores `[simular:rejeicao]`, `[simular:denegacao]`, `[simular:indisponivel]`, `[simular:timeout]`, `[simular:perda]` e `[simular:duplicidade]` escolhem a resposta do autorizador simulado. Na homologação da SEFAZ (`transport: "sefaz-homologacao"`) eles não escolhem nada e vão ao fisco como texto do infCpl.',
    ),
});
export const nfeIssuanceState = z.enum([
  "processing",
  "authorized",
  "rejected",
  "denied",
  "cancelled",
  "voided",
]);
export const nfeIssuanceArtifact = object({
  id,
  originalId,
  kind: z
    .enum(["nfe", "nfe-proc", "cancel-event", "cancel-proc", "void-request", "void-proc"])
    .describe(
      "nfe: o NFe assinado enviado ao autorizador; nfe-proc: o NFe com o protocolo; cancel-event: o evento de cancelamento assinado; cancel-proc: o procEventoNFe do cancelamento registrado; void-request e void-proc: o pedido de inutilização assinado e o ProcInutNFe, listados quando a inutilização cobre só números do mesmo projeto.",
    ),
  cancellationId: id
    .nullable()
    .describe("Pedido de cancelamento a que o cancel-event ou o cancel-proc pertence."),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: integer,
  createdAt: integer,
});
const nfeProtocol = object({
  status: text.describe("cStat do protocolo."),
  number: nullableText,
  receivedAt: nullableText,
  reason: nullableText,
});
const nfeEventState = z
  .enum(["processing", "registered", "rejected"])
  .describe(
    "processing: aguardando o autorizador; registered: protocolo recebido; rejected: recusado, nada mudou.",
  );
const nfeCancellation = object({
  id,
  originalId,
  operationId: id,
  sequence: positive.describe("Ordem do pedido na nota; o evento sai sempre com nSeqEvento 1."),
  state: nfeEventState,
  justification: text,
  requestedAt: text.describe("dhEvento, em hora de Brasília."),
  protocol: nfeProtocol.nullable(),
  recoveredByConsult: z.boolean(),
  code: nullableText,
  rejections: z.array(rejection),
  createdAt: integer,
  updatedAt: integer,
});
export const nfeIssuance = object({
  id,
  originalId,
  projectId: id,
  companyId: id,
  environment,
  operationId: id,
  operationState: operation.shape.state,
  state: nfeIssuanceState,
  transport: z
    .enum(["simulated", "sefaz-homologacao"])
    .describe(
      "simulated: autorizador sintético do sandbox. sefaz-homologacao: homologação da SEFAZ da UF do emitente (tpAmb 2), só para empresas habilitadas no deployment. Nenhum dos dois tem validade fiscal.",
    ),
  series: text,
  number: positive,
  issuedAt: text.describe(
    "Data e hora da emissão (`dhEmi`), congeladas no aceite em hora de Brasília: `AAAA-MM-DDThh:mm:ss-03:00`.",
  ),
  recipient: object({ cnpj: text, name: text }),
  invoiceAmount: exactDecimal,
  accessKey: z
    .string()
    .regex(/^\d{6}[A-Z0-9]{12}\d{26}$/)
    .nullable(),
  protocol: object({
    status: text.describe("cStat do protocolo."),
    number: nullableText,
    receivedAt: nullableText,
    reason: nullableText,
  }).nullable(),
  recoveredByConsult: z
    .boolean()
    .describe(
      "true quando a decisão veio de uma consulta ao autorizador, pela chave ou pelo recibo, e não da resposta do envio.",
    ),
  documentId: id
    .nullable()
    .describe("Documento fiscal publicado do nfeProc autorizado; null até a publicação."),
  code: nullableText,
  rejections: z.array(rejection),
  cancellations: z
    .array(nfeCancellation)
    .describe(
      "Pedidos de cancelamento, do mais novo ao mais antigo; um rejeitado deixa a nota autorizada.",
    ),
  voiding: object({
    state: nfeEventState,
    protocol: nfeProtocol.nullable(),
    code: nullableText,
  })
    .nullable()
    .describe(
      "Inutilização que guarda o número desta emissão rejeitada; `registered` com o protocolo leva a emissão a `voided`.",
    ),
  artifacts: z.array(nfeIssuanceArtifact),
  historyTruncated: z
    .literal(true)
    .optional()
    .describe(
      "Presente só quando `cancellations` ou `artifacts` deixou de fora os pedidos de cancelamento mais antigos ou os arquivos deles.",
    ),
  version: positive,
  createdAt: integer,
  updatedAt: integer,
});
const nfeIssuanceAccepted = object({ reused: z.boolean(), issuance: nfeIssuance });
const nfeIssuanceRead = "nfe:issue ou nfe:cancel";
/** Subscribing also takes the scope of each event (`webhookEventScope`). */
const webhookSubscription = "webhooks:manage e o escopo de cada evento";
export const routes = {
  createExport: w(
    "/v1/exports",
    post({}, object({ companyId: id, documentId: id })),
    documentExport,
    "documents:read",
    "idempotent",
  ),
  getExport: r("/v1/exports/{exportId}", get({ exportId: id }, {}), documentExport),
  exportParts: r(
    "/v1/exports/{exportId}/parts",
    get(
      { exportId: id },
      { cursor: text.max(8192).optional(), limit: positive.max(50).optional() },
    ),
    page(exportPart),
  ),
  revokeExport: w(
    "/v1/exports/{exportId}/revoke",
    post({ exportId: id }, empty),
    documentExport,
    "documents:read",
  ),
  exportTicket: w(
    "/v1/export-parts/{partId}/ticket",
    post({ partId: id }, empty),
    object({ token: text, expiresAt: integer }),
    "documents:read",
  ),
  controlCapture: w(
    "/v1/connections/nfe",
    post(
      {},
      object({
        companyId: id,
        action: z.enum(["activate", "sync", "pause", "resume"]),
        expectedVersion: positive.optional(),
      }),
    ),
    captureConnection,
    "connections:write",
  ),
  recoverCapture: w(
    "/v1/connections/nfe/recover",
    post(
      {},
      object({
        companyId: id,
        accessKey: z
          .string()
          .regex(/^[0-9]{6}[A-Z0-9]{12}[0-9]{26}$/)
          .describe(
            "Chave de acesso da NF-e modelo 55, 44 posições sem espaços (CNPJ alfanumérico em maiúsculas).",
          ),
      }),
    ),
    accepted,
    "connections:write",
    "idempotent",
  ),
  getCapture: r(
    "/v1/connections/nfe",
    get({}, companyQuery),
    captureConnection.nullable(),
    "connections:read",
  ),
  // The CT-e of the taker (#542): the same connection, its own stream; sandbox only for now.
  controlCteCapture: w(
    "/v1/connections/cte",
    post(
      {},
      object({
        companyId: id,
        action: z.enum(["activate", "sync", "pause", "resume"]),
        expectedVersion: positive.optional(),
      }),
    ),
    captureConnection,
    "connections:write",
  ),
  getCteCapture: r(
    "/v1/connections/cte",
    get({}, companyQuery),
    captureConnection.nullable(),
    "connections:read",
  ),
  // The NFS-e of the national queue (ADR 0018, §5): the same connection, its own stream and
  // release. No recovery by key: the ADN has no query of a note by its key.
  controlNfseCapture: w(
    "/v1/connections/nfse",
    post(
      {},
      object({
        companyId: id,
        action: z.enum(["activate", "sync", "pause", "resume"]),
        expectedVersion: positive.optional(),
      }),
    ),
    captureConnection,
    "connections:write",
  ),
  getNfseCapture: r(
    "/v1/connections/nfse",
    get({}, companyQuery),
    captureConnection.nullable(),
    "connections:read",
  ),
  getRegistry: r(
    "/v1/registry/cnpj/{cnpj}",
    get({ cnpj: z.string().regex(/^[A-Z0-9]{12}[0-9]{2}$/) }, companyQuery),
    registryLookup,
    "registry:read",
  ),
  refreshRegistry: w(
    "/v1/registry/cnpj/{cnpj}/refresh",
    post({ cnpj: z.string().regex(/^[A-Z0-9]{12}[0-9]{2}$/) }, object(companyQuery)),
    accepted,
    "registry:read",
    "idempotent",
  ),
  listMunicipalities: r(
    "/v1/references/municipalities",
    get(
      {},
      {
        ...companyPage,
        q: text.max(100).optional(),
        date: referenceDate.optional(),
        version: referenceVersion.optional(),
      },
    ),
    municipalityNcmReference.page,
    "references:read",
  ),
  getMunicipality: r(
    "/v1/references/municipalities/{code}",
    get(
      { code: text.regex(/^\d{7}$/) },
      { ...companyQuery, date: referenceDate.optional(), version: referenceVersion.optional() },
    ),
    municipalityNcmReference.lookup,
    "references:read",
  ),
  listNcm: r(
    "/v1/references/ncm",
    get(
      {},
      {
        ...companyPage,
        q: text.max(100).optional(),
        date: referenceDate.optional(),
        version: referenceVersion.optional(),
      },
    ),
    municipalityNcmReference.page,
    "references:read",
  ),
  getNcm: r(
    "/v1/references/ncm/{code}",
    get(
      { code: text.regex(/^\d{8}$/) },
      { ...companyQuery, date: referenceDate.optional(), version: referenceVersion.optional() },
    ),
    municipalityNcmReference.lookup,
    "references:read",
  ),
  listCfop: r(
    "/v1/references/cfop",
    get(
      {},
      {
        ...companyPage,
        q: text.max(100).optional(),
        date: referenceDate.optional(),
        version: referenceVersion.optional(),
      },
    ),
    cfopReference.page,
    "references:read",
  ),
  getCfop: r(
    "/v1/references/cfop/{code}",
    get(
      { code: text.regex(/^\d{4}$/) },
      { ...companyQuery, date: referenceDate.optional(), version: referenceVersion.optional() },
    ),
    cfopReference.lookup,
    "references:read",
  ),
  listCstIbsCbs: r(
    "/v1/references/cst-ibs-cbs",
    get(
      {},
      {
        ...companyPage,
        q: text.max(100).optional(),
        date: referenceDate.optional(),
        version: referenceVersion.optional(),
      },
    ),
    cstIbsCbsReference.page,
    "references:read",
  ),
  getCstIbsCbs: r(
    "/v1/references/cst-ibs-cbs/{code}",
    get(
      { code: text.regex(/^\d{3}$/) },
      { ...companyQuery, date: referenceDate.optional(), version: referenceVersion.optional() },
    ),
    cstIbsCbsReference.lookup,
    "references:read",
  ),
  listCstIbsCbsClassifications: r(
    "/v1/references/cst-ibs-cbs/{code}/classifications",
    get(
      { code: text.regex(/^\d{3}$/) },
      { ...companyPage, date: referenceDate.optional(), version: referenceVersion.optional() },
    ),
    cClassTribReference.page,
    "references:read",
  ),
  listCClassTrib: r(
    "/v1/references/cclasstrib",
    get(
      {},
      {
        ...companyPage,
        q: text.max(100).optional(),
        date: referenceDate.optional(),
        version: referenceVersion.optional(),
      },
    ),
    cClassTribReference.page,
    "references:read",
  ),
  getCClassTrib: r(
    "/v1/references/cclasstrib/{code}",
    get(
      { code: text.regex(/^\d{6}$/) },
      { ...companyQuery, date: referenceDate.optional(), version: referenceVersion.optional() },
    ),
    cClassTribReference.lookup,
    "references:read",
  ),
  listCCredPres: r(
    "/v1/references/ccredpres",
    get(
      {},
      {
        ...companyPage,
        q: text.max(100).optional(),
        date: referenceDate.optional(),
        version: referenceVersion.optional(),
      },
    ),
    cCredPresReference.page,
    "references:read",
  ),
  getCCredPres: r(
    "/v1/references/ccredpres/{code}",
    get(
      { code: text.regex(/^\d{2}$/) },
      { ...companyQuery, date: referenceDate.optional(), version: referenceVersion.optional() },
    ),
    cCredPresReference.lookup,
    "references:read",
  ),
  listCompanies: route(
    "GET",
    "/v1/companies",
    get({}, companyPagination),
    object({ data: z.array(company), nextCursor: nullableText, requestId: id }),
    "companies:read",
    "read",
  ),
  getCompany: r(
    "/v1/companies/{companyId}",
    get({ companyId: id }, companyPagination),
    company,
    "companies:read",
  ),
  reserveImport: w(
    "/v1/imports",
    post(
      {},
      object({
        companyId: id,
        files: z
          .array(
            object({
              // eslint-disable-next-line no-control-regex -- Filenames must exclude control bytes as well as path separators.
              name: text.regex(/^[^/\\\x00-\x1f\x7f]{1,180}\.[xX][mM][lL]$/),
              size: positive.max(2097152),
              sha256: z.string().regex(/^[a-f0-9]{64}$/),
            }),
          )
          .min(1)
          .max(20),
      }),
    ),
    object({ importId: id, fileIds: z.array(id), reused: z.boolean() }),
    "documents:import",
    "idempotent",
  ),
  getImport: r("/v1/imports/{importId}", get(importPath, {}), importBatch, "documents:import"),
  createUpload: w(
    "/v1/imports/{importId}/files/{fileId}/upload",
    post(filePath, empty),
    object({ url: text, token: text, expiresAt: integer }),
    "documents:import",
  ),
  confirmImport: w(
    "/v1/imports/{importId}/files/{fileId}/confirm",
    post(filePath, empty),
    accepted,
    "documents:import",
  ),
  reprocessImport: w(
    "/v1/imports/{importId}/files/{fileId}/reprocess",
    post(filePath, empty),
    accepted,
    "documents:import",
    "idempotent",
  ),
  importHistory: r(
    "/v1/imports/{importId}/files/{fileId}/history",
    get(filePath, {}),
    z.array(object({ id, processorVersion: text, completedAt: integer, code: text, result: text })),
    "documents:import",
  ),
  getOperation: r(
    "/v1/operations/{operationId}",
    get({ operationId: id }, {}),
    operation,
    "escopo da operação",
  ),
  pauseOperation: w(
    "/v1/operations/{operationId}/pause",
    post({ operationId: id }, object({ expectedGeneration: integer })),
    operation,
    "escopo da operação",
  ),
  retryOperation: w(
    "/v1/operations/{operationId}/retry",
    post({ operationId: id }, object({ expectedGeneration: integer })),
    operation,
    "escopo da operação",
  ),
  listDocuments: r(
    "/v1/documents",
    get(
      {},
      {
        ...companyPage,
        status: fiscalStatus.optional(),
        source: z.enum(["imported-xml", "distribution-xml", "issued-xml"]).optional(),
        from: integer.optional(),
        to: integer.optional(),
        key: documentKey.optional(),
      },
    ),
    page(documentSummary).extend({ indexing: z.boolean() }),
  ),
  getDocument: r(
    "/v1/documents/{documentId}",
    get(documentPath, { ...companyQuery, versionId: id.optional() }),
    document,
  ),
  documentJson: r(
    "/v1/documents/{documentId}/json",
    get(documentPath, { ...companyQuery, versionId: id.optional() }),
    document,
  ),
  documentItems: r(
    "/v1/documents/{documentId}/items",
    get(documentPath, {
      ...companyPage,
      limit: z.number().int().min(1).max(25).optional(),
      versionId: id,
    }),
    page(nfeItem).extend({ versionId: id }),
  ),
  documentEvents: r(
    "/v1/documents/{documentId}/events",
    get(documentPath, {
      ...smallPage,
      kind: z
        .enum(["event", "event-summary"])
        .optional()
        .describe(
          "event (padrão) traz os eventos completos; num CT-e ou CT-e OS, os de payload.kind transport-event, e numa NFS-e nacional os de payload.kind service-invoice-event. event-summary só existe na NF-e 55.",
        ),
    }),
    page(
      object({
        version: documentVersion,
        payload: z.union([nfePayload, nfseEventPayload, ctePayload]),
      }),
    ),
  ),
  documentVersions: r(
    "/v1/documents/{documentId}/versions",
    get(documentPath, smallPage),
    page(object({ version: documentVersion, payload: documentPayload })),
  ),
  documentFiles: r(
    "/v1/documents/{documentId}/files",
    get(documentPath, smallPage),
    page(documentFile),
  ),
  listArtifacts: r("/v1/document-artifacts", get({}, smallPage), page(unclassifiedArtifact)),
  reprocessDocument: route(
    "POST",
    "/v1/documents/{documentId}/reprocess",
    request(documentPath, companyQuery, empty),
    dataResponse(accepted),
    "documents:read e documents:import",
    "idempotent",
    202,
  ),
  createIssuance: {
    ...route(
      "POST",
      "/v1/issuances",
      post({}, issuanceRequest),
      dataResponse(issuanceAccepted),
      "documents:issue",
      "idempotent",
      202,
    ),
    /** Response header pointing to the accepted resource. */
    location: "/v1/issuances/{issuanceId}",
  },
  listIssuances: r(
    "/v1/issuances",
    get({}, { ...companyPage, state: issuanceState.optional() }),
    page(issuance),
    issuanceRead,
  ),
  getIssuance: r(
    "/v1/issuances/{issuanceId}",
    get({ issuanceId: id }, companyQuery),
    issuance,
    issuanceRead,
  ),
  getIssuanceReadiness: r(
    "/v1/issuance-readiness",
    get({}, companyQuery),
    issuanceReadiness,
    "documents:issue",
  ),
  cancelNfeIssuance: route(
    "POST",
    "/v1/nfe-issuances/{issuanceId}/cancellation",
    post({ issuanceId: id }, object({ companyId: id, justification: field(1024) })),
    dataResponse(nfeIssuanceAccepted),
    "nfe:cancel",
    "idempotent",
    202,
  ),
  voidNfeIssuance: route(
    "POST",
    "/v1/nfe-issuances/{issuanceId}/voiding",
    post({ issuanceId: id }, object({ companyId: id, justification: field(1024) })),
    dataResponse(nfeIssuanceAccepted),
    "nfe:cancel",
    "idempotent",
    202,
  ),
  cancelIssuance: route(
    "POST",
    "/v1/issuances/{issuanceId}/cancellation",
    post(
      { issuanceId: id },
      object({ companyId: id, reasonCode: z.enum(["1", "2", "9"]), reason: field(1024) }),
    ),
    dataResponse(issuanceAccepted),
    "documents:cancel",
    "idempotent",
    202,
  ),
  createNfeIssuance: {
    ...route(
      "POST",
      "/v1/nfe-issuances",
      post({}, nfeIssuanceRequest),
      dataResponse(nfeIssuanceAccepted),
      "nfe:issue",
      "idempotent",
      202,
    ),
    /** Response header pointing to the accepted resource. */
    location: "/v1/nfe-issuances/{issuanceId}",
  },
  listNfeIssuances: r(
    "/v1/nfe-issuances",
    get({}, { ...companyPage, state: nfeIssuanceState.optional() }),
    page(nfeIssuance),
    nfeIssuanceRead,
  ),
  getNfeIssuance: r(
    "/v1/nfe-issuances/{issuanceId}",
    get({ issuanceId: id }, companyQuery),
    nfeIssuance,
    nfeIssuanceRead,
  ),
  listWebhookEndpoints: r(
    "/v1/webhook-endpoints",
    get({}, companyQuery),
    z.array(endpoint),
    "webhooks:manage",
  ),
  getWebhookEndpoint: r(
    "/v1/webhook-endpoints/{endpointId}",
    get(endpointPath, {}),
    endpoint,
    "webhooks:manage",
  ),
  createWebhookEndpoint: w(
    "/v1/webhook-endpoints",
    post({}, object({ companyId: id, ...endpointFields })),
    object({ endpoint, secret: text }),
    webhookSubscription,
    "with-key",
  ),
  editWebhookEndpoint: route(
    "PATCH",
    "/v1/webhook-endpoints/{endpointId}",
    post(
      endpointPath,
      object({ ...endpointFields, active: z.boolean(), expectedVersion: positive }),
    ),
    dataResponse(endpoint),
    webhookSubscription,
  ),
  rotateWebhookSecret: w(
    "/v1/webhook-endpoints/{endpointId}/rotate-secret",
    post(endpointPath, object({ expectedVersion: positive, overlapMs: integer.max(86400000) })),
    object({ endpoint, secret: text }),
    "webhooks:manage",
  ),
  deleteWebhookEndpoint: w(
    "/v1/webhook-endpoints/{endpointId}/delete",
    post(endpointPath, object({ expectedVersion: positive })),
    endpoint,
    "webhooks:manage",
  ),
  testWebhookEndpoint: w(
    "/v1/webhook-endpoints/{endpointId}/test",
    post(endpointPath, empty),
    object({ eventId: id }),
    "webhooks:manage",
    "idempotent",
  ),
  listWebhookDeliveries: r(
    "/v1/webhook-deliveries",
    get({}, { endpointId: id, ...pagination }),
    object({ items: z.array(delivery), nextCursor: nullableText }),
    "webhooks:manage",
  ),
  retryWebhookDelivery: w(
    "/v1/webhook-deliveries/{deliveryId}/retry",
    post({ deliveryId: id }, object({ expectedGeneration: integer })),
    delivery,
    "webhooks:manage",
    "idempotent",
  ),
  getCapabilities: r(
    "/v1/capabilities",
    get({}, {}),
    object({
      // A semver, not the literal: a literal made every older SDK refuse this read on each major (#659).
      apiVersion: z
        .string()
        .regex(/^\d+\.\d+\.\d+$/)
        .describe("Versão do contrato que a API responde; pode ser mais nova que a do SDK."),
      environment,
      // Open lists: with an enum, each new model or event made every published SDK refuse the whole
      // discovery (#1144). No enum of what the API grows into belongs in this response.
      models: z
        .array(text)
        .describe("Modelos de documento atendidos. A lista cresce: ignore o que não conhece."),
      capabilities: z.array(text),
      webhookEvents: z
        .array(text)
        .describe(
          "Eventos de webhook que os escopos da chave alcançam e o ambiente dela atende. A lista cresce: ignore o que não conhece.",
        ),
      limits: object({ importFiles: integer, importBytes: integer, pageSize: integer }),
    }),
    "chave válida",
  ),
} as const;
export type RouteName = keyof typeof routes;
export const uploadResponse = dataResponse(object({ uploaded: z.literal(true) }));
/** JSON Schema of `id`, for transfer parameters written by hand. */
const idSchema = { type: "string", minLength: 1, maxLength: 128 } as const;
/** Transport definitions share this source; SDK upload sends bytes instead of JSON. */
export const transferPaths = {
  "/v1/export-download": {
    get: {
      operationId: "downloadExportPart",
      "x-scope": "ticket privado com acesso revalidado",
      "x-retry-policy": "never",
      security: [],
      parameters: [
        {
          name: "X-Download-Token",
          in: "header",
          required: true,
          schema: { type: "string", minLength: 72, maxLength: 72 },
        },
      ],
      responses: {
        200: {
          description:
            "Parte gzip JSONL; ticket válido por até 60 segundos; Cache-Control: no-store",
          content: { "application/gzip": { schema: { type: "string", format: "binary" } } },
        },
        default: {
          description: "Ticket expirado ou acesso revogado",
          headers: {
            "X-Request-Id": { schema: { type: "string" } },
            "Cache-Control": { schema: { type: "string", const: "no-store" } },
          },
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        },
      },
    },
  },
  "/v1/import-upload": {
    post: {
      operationId: "uploadImport",
      "x-scope": "ticket de upload",
      "x-retry-policy": "never",
      security: [{ uploadTicket: [] }],
      parameters: [
        {
          name: "X-Upload-Token",
          in: "header",
          required: true,
          schema: { type: "string", minLength: 72, maxLength: 72 },
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/xml": {
            schema: { type: "string", format: "binary", "x-max-bytes": 2097152 },
          },
        },
      },
      responses: {
        200: {
          description: "Bytes conferidos; confirmação ainda necessária",
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/UploadResponse" } },
          },
        },
        default: {
          description: "Ticket ou bytes inválidos",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        },
      },
    },
  },
  "/v1/document-artifacts/{artifactId}/original": {
    get: {
      operationId: "downloadOriginal",
      "x-scope": "documents:read",
      "x-retry-policy": "never",
      parameters: [
        { name: "artifactId", in: "path", required: true, schema: { type: "string" } },
        { name: "companyId", in: "query", required: true, schema: { type: "string" } },
        {
          name: "X-Environment",
          in: "header",
          required: true,
          schema: { type: "string", enum: ["sandbox", "production"] },
        },
      ],
      responses: {
        200: {
          description: "Bytes originais; autorização revalidada no acesso",
          content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
        },
        default: {
          description: "Acesso negado ou original indisponível",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        },
      },
    },
  },
  "/v1/documents/{documentId}/danfe": {
    get: {
      operationId: "downloadDanfe",
      "x-scope": "documents:read",
      "x-retry-policy": "never",
      parameters: [
        { name: "documentId", in: "path", required: true, schema: idSchema },
        { name: "companyId", in: "query", required: true, schema: idSchema },
        {
          name: "X-Environment",
          in: "header",
          required: true,
          schema: { type: "string", enum: ["sandbox", "production"] },
        },
      ],
      responses: {
        200: {
          description:
            "PDF do DANFE, representação auxiliar gerada do XML preservado da NF-e modelo 55 e dos eventos de cancelamento preservados; o XML original não muda. A primeira chamada pode gerar o arquivo; autorização revalidada no acesso",
          content: { "application/pdf": { schema: { type: "string", format: "binary" } } },
        },
        default: {
          description:
            "Acesso negado, documento sem DANFE (DANFE_UNAVAILABLE: não é NF-e 55 com XML completo, ou o gerador recusou o XML) ou geração limitada",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        },
      },
    },
  },
  "/v1/nfe-issuances/{issuanceId}/artifacts/{artifactId}": {
    get: {
      operationId: "downloadNfeIssuanceArtifact",
      "x-scope": nfeIssuanceRead,
      "x-retry-policy": "never",
      parameters: [
        { name: "issuanceId", in: "path", required: true, schema: idSchema },
        { name: "artifactId", in: "path", required: true, schema: idSchema },
        { name: "companyId", in: "query", required: true, schema: idSchema },
        {
          name: "X-Environment",
          in: "header",
          required: true,
          schema: { type: "string", enum: ["sandbox", "production"] },
        },
      ],
      responses: {
        200: {
          description:
            "XML preservado da emissão de NF-e: o NFe assinado ou o nfeProc com o protocolo; autorização revalidada no acesso",
          content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
        },
        default: {
          description: "Acesso negado ou artefato indisponível",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        },
      },
    },
  },
  "/v1/issuances/{issuanceId}/artifacts/{artifactId}": {
    get: {
      operationId: "downloadIssuanceArtifact",
      "x-scope": issuanceRead,
      "x-retry-policy": "never",
      parameters: [
        { name: "issuanceId", in: "path", required: true, schema: idSchema },
        { name: "artifactId", in: "path", required: true, schema: idSchema },
        { name: "companyId", in: "query", required: true, schema: idSchema },
        {
          name: "X-Environment",
          in: "header",
          required: true,
          schema: { type: "string", enum: ["sandbox", "production"] },
        },
      ],
      responses: {
        200: {
          description:
            "Artefato preservado da emissão: XML (DPS, NFS-e, pedido ou retorno do evento) ou PDF do DANFSe; autorização revalidada no acesso",
          content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
        },
        default: {
          description: "Acesso negado ou artefato indisponível",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        },
      },
    },
  },
} as const;
export type RequestOf<K extends RouteName> = z.infer<(typeof routes)[K]["input"]>;
export type ResponseOf<K extends RouteName> = z.infer<(typeof routes)[K]["output"]>;

/** Query coercion is transport-only. Schemas and SDK still use typed numbers. */
export function matchRoute(method: string, pathname: string) {
  for (const [name, entry] of Object.entries(routes)) {
    if (entry.method !== method) continue;
    const names = [...entry.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    const match = new RegExp(`^${entry.path.replace(/\{\w+\}/g, "([^/]+)")}$`).exec(pathname);
    if (match)
      return {
        name: name as RouteName,
        entry,
        path: Object.fromEntries(names.map((key, i) => [key, decodeURIComponent(match[i + 1]!)])),
      };
  }
  return null;
}
/** A query parameter sent more than once (#660): the transport answers `DUPLICATE_PARAMETER`. */
export class DuplicateParameterError extends Error {
  readonly parameter: string;
  constructor(parameter: string) {
    super("INVALID_REQUEST");
    this.name = "DuplicateParameterError";
    this.parameter = parameter;
  }
}
export function parseRequest(method: string, url: URL, body: unknown) {
  const match = matchRoute(method, url.pathname);
  if (!match) return null;
  const query: Record<string, unknown> = {};
  for (const [name, value] of url.searchParams) {
    if (Object.hasOwn(query, name)) throw new DuplicateParameterError(name);
    query[name] = ["limit", "from", "to"].includes(name)
      ? value.trim()
        ? Number(value)
        : NaN
      : value;
  }
  return { ...match, value: match.entry.input.parse({ path: match.path, query, body }) };
}
