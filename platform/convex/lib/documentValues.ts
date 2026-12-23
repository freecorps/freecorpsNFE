import { v, type Infer } from "convex/values";
import { documentModels } from "@freecorps/contracts";
export const textOrNull = v.union(v.string(), v.null());
const xmlEnvironment = v.union(v.literal("1"), v.literal("2"));
const party = v.object({
  kind: v.union(v.literal("CPF"), v.literal("CNPJ")),
  document: v.string(),
  name: textOrNull,
  stateRegistration: textOrNull,
});
const tax = v.object({
  path: v.string(),
  value: v.string(),
  representation: v.union(v.literal("decimal"), v.literal("code"), v.literal("text")),
  basis: v.literal("declared"),
});
const officialCode = v.object({ code: v.string(), label: textOrNull });
const purpose = v.object({
  code: textOrNull,
  label: textOrNull,
  creditNoteType: v.union(officialCode, v.null()),
  debitNoteType: v.union(officialCode, v.null()),
  inconsistencies: v.array(
    v.union(
      v.literal("B25.1-10"),
      v.literal("B25.1-20"),
      v.literal("B25.2-10"),
      v.literal("B25.2-20"),
    ),
  ),
});
/** NT 2026.006 `gPgto`, at most 99 per NF-e (PL_010g). */
const paymentLink = v.object({
  nPag: v.string(),
  idTransacao: v.string(),
  tpMeioPgto: v.string(),
  /** Derived from the IT DFe 2026.001 v1.01 table; null outside it. */
  tpMeioPgtoLabel: textOrNull,
  CNPJReceb: v.string(),
  CNPJBasePSP: v.string(),
});
/** `pag/detPag`, at most 100 per NF-e (PL_010g); `vPag` is the exact decimal text. */
const paymentDetail = v.object({
  indPag: v.union(v.literal("0"), v.literal("1"), v.null()),
  tPag: v.string(),
  /** Derived from the national payment means table of 2026-03-06; null outside it. */
  tPagLabel: textOrNull,
  xPag: textOrNull,
  vPag: v.string(),
  dPag: textOrNull,
  CNPJPag: textOrNull,
  UFPag: textOrNull,
  card: v.union(
    v.object({
      tpIntegra: v.union(v.literal("1"), v.literal("2")),
      CNPJ: textOrNull,
      tBand: textOrNull,
      cAut: textOrNull,
      CNPJReceb: textOrNull,
      idTermPag: textOrNull,
    }),
    v.null(),
  ),
});
const eventFields = {
  key: v.string(),
  author: party,
  type: v.string(),
  sequence: v.string(),
  occurredAt: v.string(),
  description: v.string(),
};
export const nfePayload = v.union(
  v.object({
    kind: v.literal("invoice"),
    key: v.string(),
    environment: xmlEnvironment,
    number: v.string(),
    series: v.string(),
    issuedAt: v.string(),
    operation: v.string(),
    purpose: v.union(purpose, v.null()),
    issuer: party,
    recipient: v.union(party, v.null()),
    total: v.string(),
    declaredTotals: v.object({ vNF: v.string(), vNFTot: textOrNull }),
    totals: v.array(tax),
    nt2026008: v.union(v.object({ vProdLiqTot: textOrNull }), v.null()),
    nt2026006: v.union(v.object({ gPgtoVinc: v.union(v.array(paymentLink), v.null()) }), v.null()),
    payment: v.union(v.object({ detPag: v.array(paymentDetail), vTroco: textOrNull }), v.null()),
    protocol: v.union(
      v.null(),
      v.object({
        key: v.string(),
        environment: xmlEnvironment,
        status: v.string(),
        number: textOrNull,
        receivedAt: textOrNull,
      }),
    ),
  }),
  v.object({
    kind: v.literal("summary"),
    key: v.string(),
    issuer: party,
    issuedAt: v.string(),
    total: v.string(),
    status: v.string(),
    protocolNumber: v.string(),
    receivedAt: v.string(),
  }),
  v.object({
    kind: v.literal("event-summary"),
    ...eventFields,
    protocolNumber: v.string(),
    registeredAt: v.string(),
  }),
  v.object({
    kind: v.literal("event"),
    ...eventFields,
    environment: xmlEnvironment,
    cancellation: v.union(v.null(), v.object({ protocolNumber: v.string(), reason: v.string() })),
    correction: v.union(v.null(), v.object({ text: v.string(), conditions: v.string() })),
    manifestation: v.union(v.null(), v.object({ reason: textOrNull })),
    receipt: v.union(
      v.null(),
      v.object({
        key: v.string(),
        environment: xmlEnvironment,
        type: v.string(),
        sequence: v.string(),
        status: v.string(),
        number: textOrNull,
        registeredAt: textOrNull,
      }),
    ),
  }),
);
/** Role of the company in a national NFS-e (ADR 0018, §5), as `nfseCompanyRoles` lists them. */
export const nfseCompanyRole = v.union(
  v.literal("issuer"),
  v.literal("taker"),
  v.literal("intermediary"),
);
export const nfsePayload = v.object({
  kind: v.literal("service-invoice"),
  key: v.string(),
  number: v.string(),
  municipality: v.string(),
  municipalRegistration: textOrNull,
  // null in the national NFS-e, which has no verification code (ADR 0018).
  verificationCode: textOrNull,
  issuedAt: v.string(),
  competence: v.string(),
  issuer: party,
  recipient: v.union(party, v.null()),
  total: v.string(),
  serviceCode: v.string(),
  description: v.string(),
  values: v.array(v.object({ name: v.string(), value: v.string() })),
});
/** An event of a national NFS-e (ADR 0018, §5), as `projectNfseEventPayload` answers it. */
export const nfseEventPayload = v.object({
  kind: v.literal("service-invoice-event"),
  key: v.string(),
  environment: v.union(v.literal("1"), v.literal("2")),
  author: party,
  type: v.string(),
  sequence: v.string(),
  occurredAt: v.string(),
  registeredAt: v.string(),
  description: v.string(),
  reason: v.union(v.null(), v.object({ code: textOrNull, text: textOrNull })),
  replacementKey: textOrNull,
});
const ctePlace = v.union(
  v.null(),
  v.object({ municipalityCode: v.string(), municipality: v.string(), state: v.string() }),
);
const partyOrNull = v.union(party, v.null());
/** CT-e 57 and CT-e OS 67 (#560), as `projectCtePayload` of the contract answers them. */
export const ctePayload = v.union(
  v.object({
    kind: v.literal("transport"),
    key: v.string(),
    environment: xmlEnvironment,
    number: v.string(),
    series: v.string(),
    issuedAt: v.string(),
    cfop: v.string(),
    operation: v.string(),
    purpose: v.string(),
    modal: v.string(),
    serviceType: v.string(),
    start: ctePlace,
    end: ctePlace,
    issuer: party,
    sender: partyOrNull,
    shipper: partyOrNull,
    receiver: partyOrNull,
    recipient: partyOrNull,
    taker: v.object({
      role: v.union(
        v.null(),
        v.literal("0"),
        v.literal("1"),
        v.literal("2"),
        v.literal("3"),
        v.literal("4"),
      ),
      party: partyOrNull,
    }),
    values: v.object({
      total: v.string(),
      net: textOrNull,
      receivable: v.string(),
      components: v.array(v.object({ name: v.string(), value: v.string() })),
    }),
    taxes: v.array(tax),
    ibsCbs: v.union(
      v.null(),
      v.object({
        cst: v.string(),
        classification: v.string(),
        base: textOrNull,
        ibsState: textOrNull,
        ibsMunicipality: textOrNull,
        ibs: textOrNull,
        cbs: textOrNull,
        simpleNational: v.union(v.null(), v.object({ ibs: textOrNull, cbs: textOrNull })),
      }),
    ),
    documentTotal: textOrNull,
    nfeKeys: v.array(v.string()),
    complementedKeys: v.array(v.string()),
    protocol: v.union(
      v.null(),
      v.object({
        key: v.string(),
        environment: xmlEnvironment,
        status: v.string(),
        number: textOrNull,
        receivedAt: v.string(),
      }),
    ),
  }),
  v.object({
    kind: v.literal("transport-event"),
    key: v.string(),
    environment: xmlEnvironment,
    author: party,
    type: v.string(),
    sequence: v.string(),
    occurredAt: v.string(),
    description: v.string(),
    cancellation: v.union(v.null(), v.object({ protocolNumber: v.string(), reason: v.string() })),
    correction: v.union(
      v.null(),
      v.object({
        items: v.array(
          v.object({ group: v.string(), field: v.string(), value: v.string(), item: textOrNull }),
        ),
        conditions: v.string(),
      }),
    ),
    disagreement: v.union(v.null(), v.object({ observation: v.string() })),
    disagreementCancellation: v.union(v.null(), v.object({ protocolNumber: v.string() })),
    receipt: v.union(
      v.null(),
      v.object({
        key: textOrNull,
        environment: xmlEnvironment,
        type: textOrNull,
        sequence: textOrNull,
        status: v.string(),
        number: textOrNull,
        registeredAt: textOrNull,
      }),
    ),
  }),
);
export const documentPayload = v.union(nfePayload, nfsePayload, nfseEventPayload, ctePayload);
export const documentModel = v.union(...documentModels.map((model) => v.literal(model)));
export const nfeItem = v.object({
  item: v.string(),
  code: v.string(),
  description: v.string(),
  ncm: v.string(),
  cfop: v.string(),
  cest: textOrNull,
  purchaseOrder: textOrNull,
  purchaseOrderItem: textOrNull,
  unit: v.string(),
  quantity: v.string(),
  unitPrice: v.string(),
  total: v.string(),
  tributaryUnit: v.string(),
  tributaryQuantity: v.string(),
  tributaryUnitPrice: v.string(),
  gtin: v.union(v.object({ commercial: textOrNull, tributary: textOrNull }), v.null()),
  nt2026008: v.union(
    v.object({ vUnComLiq: textOrNull, vProdLiq: textOrNull, vICMSPrevisto: textOrNull }),
    v.null(),
  ),
  taxes: v.array(tax),
});
export const fiscalStatus = v.union(
  v.literal("unknown"),
  v.literal("authorized"),
  v.literal("cancelled"),
  v.literal("denied"),
  v.literal("conflict"),
);
export const projectionState = v.union(
  v.literal("pending"),
  v.literal("ready"),
  v.literal("unavailable"),
  v.literal("limit-exceeded"),
);
export const fiscalView = v.object({
  reportedStatus: fiscalStatus,
  // Stored situations keep the rule that produced them; nfe-status/2 since #395, cte-status/1 is
  // the CT-e's (#560), nfse-status/1 the national NFS-e's (ADR 0018).
  ruleVersion: v.union(
    v.literal("nfe-status/1"),
    v.literal("nfe-status/2"),
    v.literal("cte-status/1"),
    v.literal("nfse-status/1"),
  ),
  basis: v.literal("preserved-claims"),
  assurance: v.literal("unverified-origin"),
  liveConsultation: v.literal(false),
  evidenceIds: v.array(v.string()),
  excluded: v.array(v.object({ id: v.string(), reason: v.string() })),
  conflicts: v.array(v.string()),
  key: textOrNull,
});
/** The first ID of a rehydrated resource (ADR 0009, §6); absent on one never archived. */
export const originalIdField = { originalId: v.optional(v.string()) };
export const documentSummary = v.object({
  id: v.string(),
  ...originalIdField,
  model: documentModel,
  key: v.string(),
  kind: v.string(),
  importedAt: v.number(),
  issuedAt: textOrNull,
  number: textOrNull,
  issuer: textOrNull,
  total: textOrNull,
  completeness: v.union(v.literal("full-xml"), v.literal("summary"), v.literal("event-only")),
  source: v.union(
    v.literal("imported-xml"),
    v.literal("distribution-xml"),
    v.literal("issued-xml"),
  ),
  companyRole: v.optional(nfseCompanyRole),
  fiscalStatus,
  cancellationUnread: v.optional(v.literal(true)),
  projectionState,
  versionId: v.string(),
  resourceVersion: v.number(),
  processing: v.literal("complete"),
});
/**
 * The small card a version keeps in the database once its content moves to a blob (ADR 0010,
 * owner decision 2), for listing and deduplication: these fields exactly as `summary()` returns
 * them, which is what the writer (B4) stores. `number` may come from the access key rather than
 * `result`; `total` stays decimal text.
 */
export const documentCard = documentSummary
  .pick("kind", "issuedAt", "number", "issuer", "total", "source", "companyRole")
  // B5: an NF-e event with a cancellation and the SEFAZ reply, the ones the DANFE shows
  // (`documentDanfe.ts`), so the DANFE never needs the content of each event.
  .extend({ cancellation: v.optional(v.boolean()) });
/** Format label of the version's content blob (`lib/documentContent.ts`). */
export const DOCUMENT_CONTENT_FORMAT = "document-content/1";
/**
 * MIME of that blob in file storage. The storage sweep of `importUpload.ts` deletes one that no
 * version and no rehydration intent holds, once it is older than the upload window.
 */
export const DOCUMENT_CONTENT_MIME = "application/vnd.freecorps.document-content+gzip";
export const versionInfo = v.object({
  id: v.string(),
  ...originalIdField,
  operationId: v.string(),
  artifactId: v.string(),
  sha256: v.string(),
  source: v.union(
    v.literal("imported-xml"),
    v.literal("distribution-xml"),
    v.literal("issued-xml"),
  ),
  importedAt: v.number(),
  publishedAt: v.number(),
  parserVersion: v.string(),
  normalizerVersion: textOrNull,
  processorVersion: v.string(),
  schema: textOrNull,
  code: v.string(),
  kind: v.string(),
  itemCount: v.number(),
  originalAvailable: v.boolean(),
});
export const documentDetail = v.object({
  contractVersion: v.literal("documents/1"),
  model: documentModel,
  summary: documentSummary,
  payload: documentPayload,
  companyRole: v.optional(nfseCompanyRole),
  version: versionInfo,
  fiscalSituation: v.union(fiscalView, v.null()),
  previousFiscalSituation: v.union(fiscalView, v.null()),
});
export const filters = {
  status: v.optional(fiscalStatus),
  source: v.optional(
    v.union(v.literal("imported-xml"), v.literal("distribution-xml"), v.literal("issued-xml")),
  ),
  from: v.optional(v.number()),
  to: v.optional(v.number()),
  key: v.optional(v.string()),
};

/** Console readers of version content (ADR 0010, B6): the answers of `documentContentNode`. */
export const itemsPage = v.object({
  page: v.array(nfeItem),
  versionId: v.string(),
  nextCursor: v.union(v.string(), v.null()),
});
export const versionsPage = v.object({
  page: v.array(v.object({ version: versionInfo, payload: documentPayload })),
  nextCursor: v.union(v.string(), v.null()),
});
export const importDetailResult = v.union(
  v.object({ versionId: v.id("documentVersions"), result: v.string() }),
  v.null(),
);
export const historyResult = v.array(
  v.object({
    id: v.id("documentVersions"),
    processorVersion: v.string(),
    completedAt: v.number(),
    code: v.string(),
    result: v.string(),
  }),
);

/**
 * #108: the `tpAmb` a version's stored `result` declares, from the note, its authorization
 * protocol, the event or its receipt: "1" when any of them says Produção, "2" when one says
 * homologação and none Produção, null without either (a summary, an NFS-e, an unreadable result).
 */
export function declaredTpAmb(result: string): "1" | "2" | null {
  let stored: { document?: unknown; tpAmb?: unknown };
  try {
    stored = JSON.parse(result) as typeof stored;
  } catch {
    return null;
  }
  // A national NFS-e (ADR 0018) keeps the DPS `tpAmb` beside the document, which has no field.
  if (stored.tpAmb === "1" || stored.tpAmb === "2") return stored.tpAmb;
  return declaredOf(stored.document);
}

/**
 * The same answer from the bytes of a file the parser refused before a normalized document (an
 * NFC-e, an NF-e 3.10, an unsupported event, another encoding): every `tpAmb` element, read as
 * text, since the tag is ASCII in any encoding an NF-e uses. "1" wins, as above.
 */
export function scannedTpAmb(bytes: Uint8Array): "1" | "2" | null {
  const text = new TextDecoder("latin1").decode(bytes);
  const found = new Set(
    Array.from(text.matchAll(/<(?:[\w.-]+:)?tpAmb\s*>\s*([12])\s*<\//g), (match) => match[1]),
  );
  return found.has("1") ? "1" : found.has("2") ? "2" : null;
}

/** The same answer read from a normalized document, before it is stored. */
export function declaredOf(document: unknown): "1" | "2" | null {
  const at = (value: unknown, key: string): unknown =>
    value !== null && typeof value === "object"
      ? (value as Record<string, unknown>)[key]
      : undefined;
  const declared = [document, at(document, "protocol"), at(document, "receipt")].map((part) =>
    at(part, "environment"),
  );
  if (declared.includes("1")) return "1";
  return declared.includes("2") ? "2" : null;
}

/**
 * The XML original of a document (`documentArtifacts`), wherever it lives (ADR 0010, decision 8):
 * the raw bytes in Convex file storage (hot, `storageId`), or, once its note went cold, the gzip
 * of those bytes in the cold tier's bucket (`objectKey`). `sha256` and `size` always describe the
 * raw XML; `objectSha256` and `objectSize` describe the object, so the backup and the ADR 0009
 * package check the bucket without decompressing. The bytes are read by
 * `lib/documentOriginalRead.ts`; the validators stay here so that `lib/danfeValues.ts` describes
 * the DANFE sources without importing a module that reads the database.
 */
export const coldOriginalSource = v.object({
  objectKey: v.string(),
  objectSha256: v.string(),
  objectSize: v.number(),
  sha256: v.string(),
  size: v.number(),
});
export const originalSource = v.union(
  v.object({ storageId: v.id("_storage"), sha256: v.string(), size: v.number() }),
  coldOriginalSource,
);
export type OriginalSource = Infer<typeof originalSource>;
export type ColdOriginalSource = Infer<typeof coldOriginalSource>;
