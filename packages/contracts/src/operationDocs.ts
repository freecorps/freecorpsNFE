/**
 * Summary, description and example of every public REST operation, as the OpenAPI publishes them
 * (#661). Kept apart from `external.ts` so the SDK, which bundles `routes`, does not carry the
 * examples. The types tie each example to its route; `operationDocs.test.ts` parses every example
 * with the route's own schemas, so an example the server would refuse fails the test.
 *
 * Every identity here is fictitious with a valid check digit: CNPJ 11.222.333/0001-81 (issuer)
 * and 11.444.777/0001-61 (recipient), CPF 529.982.247-25 and the access keys built from them.
 */
import type { RequestOf, ResponseOf, RouteName } from "./external.js";
import { webhookEvents } from "./webhooks.js";

export interface OperationText {
  /** One line, shown as the operation's title. */
  summary: string;
  /** What the operation does, what it answers and what the caller must keep in mind. */
  description: string;
}
export type RouteDoc<K extends RouteName> = OperationText & {
  example: {
    request: RequestOf<K>;
    response: ResponseOf<K>;
    /** `X-Environment` of the example; sandbox when absent. */
    environment?: "sandbox" | "production";
  };
};
/** Download and upload routes written by hand in `transferPaths`: bytes, not JSON. */
export type TransferOperationId =
  | "downloadExportPart"
  | "uploadImport"
  | "downloadOriginal"
  | "downloadDanfe"
  | "downloadIssuanceArtifact"
  | "downloadNfeIssuanceArtifact";
export type TransferDoc = OperationText & {
  /** Example value of each parameter, by name. */
  example: { parameters: Record<string, string>; response?: unknown };
};

/** Example values shared by the operations. */
export const exampleValues = {
  requestId: "req_7f3a9c2e1b5d4068",
  organizationId: "jx71m4q2v8c5n3b6z9k0w1e7r4t2y5u8",
  projectId: "jp72h6d3s9f1g4k8l2z5x7c0v3b6n9m1",
  companyId: "jc73a8s2d5f9g1h4j7k0l3z6x2c5v8b1",
  issuerCnpj: "11222333000181",
  recipientCnpj: "11444777000161",
  takerCpf: "52998224725",
  /** NF-e 55 of the issuer, SP, December 2026, series 1, number 1234. */
  accessKey: "35261211222333000181550010000012341123456784",
  /** National NFS-e of the issuer, São Paulo, number 42. */
  nfseAccessKey: "35503081211222333000181000000000004226121234567895",
  idempotencyKey: "pedido-2026-12-10-0001",
  webhookIdempotencyKey: "teste-destino-0001",
  /** 2026-12-10T12:00:00Z. */
  now: 1796904000000,
} as const;
const v = exampleValues;
const ids = {
  document: "jd74q1w5e8r2t6y9u3i7o0p4a8s1d5f9",
  version: "jv75z2x6c9v3b7n1m4q8w2e5r9t3y6u0",
  operation: "jo76k3l7z0x4c8v2b5n9m3q6w0e4r7t1",
  artifact: "ja77r4t8y1u5i9o3p6a0s4d7f1g5h8j2",
  import: "ji78f5g9h2j6k0l4z7x1c5v8b2n6m9q3",
  file: "jf79m6n0b3v7c1x5z8l2k6j9h3g7f0d4",
  history: "jh80c1v5b8n2m6q9w3e7r0t4y8u1i5o9",
  export: "je81d7s1a4p8o2i6u9y3t7r0e4w8q1m5",
  part: "jq82w8e2r5t9y3u7i0o4p8a1s5d9f2g6",
  capture: "jk83n4m8q1w5e9r2t6y0u3i7o1p4a8s2",
  issuance: "jn84h9j3k6l0z4x8c1v5b9n2m6q0w3e7",
  issuanceArtifact: "jt85g2h6j9k3l7z0x4c8v1b5n9m2q6w0",
  nfeIssuance: "jn92p4q8r1s5t9u3v7w0x4y8z2a6b0c3",
  nfeIssuanceArtifact: "jt93d5e9f2g6h0i4j8k1l5m9n3o7p0q4",
  nfeCancellation: "jw17h9k3m5n7p1q4r6s8t0v2x4y6z8a1",
  endpoint: "jw86e3r7t0y4u8i1o5p9a2s6d0f3g7h1",
  delivery: "jy87t4y8u1i5o9p2a6s0d3f7g1h4j8k2",
  event: "jz88u5i9o2p6a0s3d7f1g4h8j2k5l9z3",
  unclassified: "jb89o6p0a3s7d1f4g8h2j5k9l3z6x0c4",
};
const hash = {
  xml: "0dd1ea5c6d3474a8ec11b7e88f4ae61ae0efb253a3800e55ab920aea735cb83d",
  dps: "fa09e63902acdd51d2de84c258893586c6bd11ca3e29e9b9a89e2f843fcbb2ca",
  nfse: "be53335a28cd030a3ba083b2055adce72db8b3773043a64a75b89237d715c592",
  part: "880c4d94ecf1b4eb967793cb8db6e1adb849d3f28cc2e8f0d925a00f0e62b8e0",
  file: "500e9d8a5c2e8c1197b375520d942911af2fb62d70fdbe7683709ff7a77f5a49",
  source: "4a3ca66509b081008beea43cfc873a99b200e4da96243c9570b583c5710c9a52",
  content: "c6399f24e5f109e2755fbd9ac8482515e68c96da9524b3bf2930429401af51be",
};
const minute = 60_000;
/**
 * Tickets are two UUIDs, 72 characters, as the server issues them. The examples are visibly
 * fictitious, with low entropy, so the public scan does not take them for a leaked key.
 */
const downloadToken = "00000000-0000-4000-8000-000000000001".repeat(2);
const uploadToken = "00000000-0000-4000-8000-000000000002".repeat(2);
const ok = <T>(data: T) => ({ data, requestId: v.requestId });
const none = {};
const company = { companyId: v.companyId };

const issuer = {
  kind: "CNPJ" as const,
  document: v.issuerCnpj,
  name: "Empresa Exemplo Comércio Ltda",
  stateRegistration: "110042490114",
};
const recipient = {
  kind: "CNPJ" as const,
  document: v.recipientCnpj,
  name: "Cliente Exemplo Indústria Ltda",
  stateRegistration: null,
};
const documentSummary = {
  id: ids.document,
  model: "55" as const,
  key: v.accessKey,
  kind: "invoice",
  importedAt: v.now,
  issuedAt: "2026-12-10T09:00:00-03:00",
  number: "1234",
  issuer: v.issuerCnpj,
  total: "1500.00",
  completeness: "full-xml" as const,
  source: "imported-xml" as const,
  fiscalStatus: "authorized" as const,
  projectionState: "ready" as const,
  versionId: ids.version,
  resourceVersion: 1,
  processing: "complete" as const,
};
const documentVersion = {
  id: ids.version,
  operationId: ids.operation,
  artifactId: ids.artifact,
  sha256: hash.xml,
  source: "imported-xml" as const,
  importedAt: v.now,
  publishedAt: v.now + 2000,
  parserVersion: "nfe-parser/10",
  normalizerVersion: "nfe-normalizer/1",
  processorVersion: "xml-import/3",
  schema: JSON.stringify({
    id: "nfeProc",
    version: "4.00",
    package: "nfe-4.00-010i",
    catalogSha256: "4dc3f5885f305cbf40102f44b62c8caafea9decdde9298b094e4b0acf582fa25",
  }),
  code: "IMPORTED",
  kind: "invoice",
  itemCount: 1,
  originalAvailable: true,
};
const invoicePayload = {
  kind: "invoice" as const,
  key: v.accessKey,
  environment: "2" as const,
  number: "1234",
  series: "1",
  issuedAt: "2026-12-10T09:00:00-03:00",
  operation: "Venda de mercadoria",
  purpose: {
    code: "1",
    label: "NF-e normal",
    creditNoteType: null,
    debitNoteType: null,
    inconsistencies: [],
  },
  issuer,
  recipient,
  total: "1500.00",
  declaredTotals: { vNF: "1500.00", vNFTot: null },
  totals: [
    {
      path: "ICMSTot/vICMS",
      representation: "decimal" as const,
      value: "270.00",
      basis: "declared" as const,
    },
  ],
  nt2026008: { vProdLiqTot: null },
  nt2026006: { gPgtoVinc: null },
  payment: {
    detPag: [
      {
        indPag: "0" as const,
        tPag: "17",
        tPagLabel: "Pagamento Instantâneo (PIX) - Dinâmico",
        xPag: null,
        vPag: "1500.00",
        dPag: "2026-12-10",
        CNPJPag: null,
        UFPag: null,
        card: null,
      },
    ],
    vTroco: null,
  },
  protocol: {
    key: v.accessKey,
    environment: "2" as const,
    status: "100",
    number: "135260000012345",
    receivedAt: "2026-12-10T09:00:05-03:00",
  },
};
const fiscalSituation = {
  ruleVersion: "nfe-status/2" as const,
  key: v.accessKey,
  reportedStatus: "authorized" as const,
  basis: "preserved-claims" as const,
  assurance: "unverified-origin" as const,
  liveConsultation: false as const,
  evidenceIds: [ids.version],
  excluded: [],
  conflicts: [],
};
const documentEnvelope = {
  contractVersion: "documents/1" as const,
  model: "55" as const,
  summary: documentSummary,
  payload: invoicePayload,
  version: documentVersion,
  fiscalSituation,
  previousFiscalSituation: null,
};
const cancellationEvent = {
  kind: "event" as const,
  key: v.accessKey,
  author: { ...issuer, stateRegistration: null },
  type: "110111",
  sequence: "1",
  occurredAt: "2026-12-10T15:30:00-03:00",
  description: "Cancelamento",
  environment: "2" as const,
  cancellation: { protocolNumber: "135260000012345", reason: "Pedido emitido em duplicidade" },
  correction: null,
  manifestation: null,
  receipt: {
    key: v.accessKey,
    environment: "2" as const,
    type: "110111",
    sequence: "1",
    status: "135",
    number: "135260000012399",
    registeredAt: "2026-12-10T15:30:04-03:00",
  },
};
const operation = {
  id: ids.operation,
  state: "succeeded" as const,
  generation: 1,
  attempts: 1,
  nextAttemptAt: null,
  code: "IMPORTED",
  result: null,
  uncertain: false,
};
const accepted = { operationId: ids.operation, reused: false };
const importFile = {
  id: ids.file,
  name: "nfe-1234.xml",
  size: 18432,
  sha256: hash.xml,
  state: "succeeded" as const,
  operationId: ids.operation,
  generation: 1,
  code: "IMPORTED",
  documentId: ids.document,
  versionId: ids.version,
  documents: [
    { documentId: ids.document, versionId: ids.version, number: "1234", code: "IMPORTED" },
  ],
  result: null,
};
const importBatch = { id: ids.import, createdAt: v.now, files: [importFile] };
const documentExport = {
  id: ids.export,
  selection: {
    kind: "document" as const,
    documentId: ids.document,
    companyId: v.companyId,
    projectId: v.projectId,
  },
  environment: "sandbox" as const,
  state: "succeeded" as const,
  createdAt: v.now,
  expiresAt: v.now + 24 * 60 * minute,
  parts: 1,
  bytes: 6144,
  code: null,
};
const captureConnection = {
  id: ids.capture,
  organizationId: v.organizationId,
  companyId: v.companyId,
  projectId: v.projectId,
  environment: "production" as const,
  state: "active" as const,
  version: 3,
  checkpoint: "000000000012345",
  sourceCursor: "000000000012345",
  sourceMaxNsu: "000000000012345",
  nextAllowedAt: v.now + 60 * minute,
  lastAttemptAt: v.now,
  lastSuccessAt: v.now,
  code: null,
  received: 12,
  operationId: null,
  operationState: null,
  certificateState: "valid",
  certificateExpiresAt: v.now + 200 * 24 * 60 * minute,
};
const registryLookup = {
  cnpj: v.issuerCnpj,
  provider: "opencnpj" as const,
  sourceUrl: "https://opencnpj.org/" as const,
  status: "found" as const,
  freshness: "fresh" as const,
  data: {
    name: "EMPRESA EXEMPLO COMERCIO LTDA",
    status: "ATIVA",
    address: {
      street: "RUA DOS EXEMPLOS",
      number: "100",
      complement: "SALA 2",
      district: "CENTRO",
      city: "SAO PAULO",
      state: "SP",
      postalCode: "01001000",
    },
  },
  sourceUpdatedAt: v.now - 3 * 24 * 60 * minute,
  consultedAt: v.now,
  lastAttemptAt: v.now,
  expiresAt: v.now + 30 * 24 * 60 * minute,
  refreshAfter: v.now + 7 * 24 * 60 * minute,
  version: 1,
};
const manifestFields = {
  version: "2026-12-01",
  source: "Fonte oficial do catálogo (exemplo)",
  sourceUrl: "https://example.invalid/referencias",
  sourceVersion: "2026-12-01",
  retrievedAt: "2026-12-01T03:00:00Z",
  asOf: "2026-12-01",
  coverage: "intervals" as const,
  sourceSha256: hash.source,
  contentSha256: hash.content,
  count: 1,
  termsUrl: "https://example.invalid/termos",
  redistribution: "synthetic" as const,
  terms: "Valores ilustrativos do exemplo; consulte o manifesto devolvido pela API.",
};
const referenceDate = "2026-12-10";
const municipalityEntry = {
  code: "3550308",
  description: "São Paulo",
  state: "SP",
  validFrom: null,
  validTo: null,
};
const ncmEntry = {
  code: "84713012",
  description:
    "Máquinas automáticas para processamento de dados, portáteis, de peso não superior a 3,5 kg",
  state: null,
  validFrom: "2022-04-01",
  validTo: null,
};
const cfopEntry = {
  code: "5102",
  description: "Venda de mercadoria adquirida ou recebida de terceiros",
  state: null,
  validFrom: "2023-01-01",
  validTo: null,
  details: {
    kind: "cfop" as const,
    note: null,
    indNFe: 1 as const,
    indComunica: 0 as const,
    indTransp: 0 as const,
    indDevol: 0 as const,
    indRetor: 0 as const,
    indAnula: 0 as const,
    indRemes: 0 as const,
    indComb: 0 as const,
    indExcIBSCBS: 0 as const,
  },
};
const cstEntry = {
  code: "000",
  description: "Tributação integral",
  state: null,
  validFrom: "2026-01-01",
  validTo: null,
  details: {
    kind: "cst-ibs-cbs" as const,
    ind_gIBSCBS: 1 as const,
    ind_gIBSCBSMono: 0 as const,
    ind_gRed: 0 as const,
    ind_gDif: 0 as const,
    ind_gTransfCred: 0 as const,
    ind_gCredPresIBSZFM: 0 as const,
    ind_gAjusteCompet: 0 as const,
    ind_RedutorBC: 0 as const,
  },
};
const cClassTribEntry = {
  code: "000001",
  description: "Situações tributadas integralmente pelo IBS e CBS",
  state: null,
  validFrom: "2026-01-01",
  validTo: null,
  details: {
    kind: "cclasstrib" as const,
    cst: "000",
    note: null,
    legalBasis: null,
    link: null,
    rateType: "Padrão",
    pRedIBS: "0",
    pRedCBS: "0",
    ind_gTribRegular: 0 as const,
    ind_gCredPresOper: 0 as const,
    ind_gMonoPadrao: 0 as const,
    ind_gMonoReten: 0 as const,
    ind_gMonoRet: 0 as const,
    ind_gpBioDiferenca: 0 as const,
    ind_gEstornoCred: 0 as const,
    tpRBSN: 0,
    tpDoacao: 0,
    annex: null,
    updatedOn: "2026-01-01",
    indNFeABI: 0 as const,
    indNFe: 1 as const,
    indNFCe: 1 as const,
    indCTe: 1 as const,
    indCTeOS: 1 as const,
    indBPe: 1 as const,
    indBPeTA: 0 as const,
    indBPeTM: 0 as const,
    indNF3e: 1 as const,
    indNFSe: 1 as const,
    indNFSeVia: 0 as const,
    indNFCom: 1 as const,
    indNFAg: 0 as const,
    indNFGas: 0 as const,
    indDERE: 0 as const,
    indDIR: 0 as const,
    indDUIMP: 0 as const,
  },
};
const cCredPresEntry = {
  code: "01",
  description: "Crédito presumido ilustrativo",
  state: null,
  validFrom: "2026-01-01",
  validTo: null,
  details: {
    kind: "ccredpres" as const,
    apropriaViaNF: 1 as const,
    apropriaViaEvento: 0 as const,
    indDeduzCredPres: null,
    ind_gCBSCredPres: 1 as const,
    ind_gIBSCredPres: 1 as const,
    aliquotaCBS: null,
    pAliqCredPresCBS: "1",
    pAliqCredPresCBSText: null,
    aliquotaIBS: null,
    pAliqCredPresIBS: "1",
    pAliqCredPresIBSText: null,
    pRedTransicaoIBS: null,
    cClassTribNota: "000001",
    dIniVigCBS: "2026-01-01",
    dFimVigCBS: null,
    dIniVigIBS: "2026-01-01",
    dFimVigIBS: null,
    indDecPag: 0 as const,
    indNFe: 1 as const,
    indNFCe: 0 as const,
    indCTe: 0 as const,
    indNFSe: 0 as const,
  },
};
const referencePage = <M, E>(manifest: M, entry: E) => ({
  manifest,
  date: referenceDate,
  page: [{ ...entry, status: "valid" as const }],
  nextCursor: null,
});
const referenceLookup = <M, E>(manifest: M, entry: E) => ({
  manifest,
  date: referenceDate,
  status: "valid" as const,
  entry,
});
const municipalitiesManifest = { ...manifestFields, dataset: "municipalities" as const };
const ncmManifest = { ...manifestFields, dataset: "ncm" as const };
const cfopManifest = { ...manifestFields, dataset: "cfop" as const };
const cstManifest = { ...manifestFields, dataset: "cst-ibs-cbs" as const };
const cClassTribManifest = {
  ...manifestFields,
  dataset: "cclasstrib" as const,
  parent: { dataset: "cst-ibs-cbs" as const, version: "2026-12-01" },
};
const cCredPresManifest = { ...manifestFields, dataset: "ccredpres" as const };
const referenceList = { ...company, limit: 20, date: referenceDate };
const referenceGet = { ...company, date: referenceDate };

const issuanceRequest = {
  companyId: v.companyId,
  activityCode: "010101",
  competence: "2026-12",
  issueDate: "2026-12-10",
  market: "domestic" as const,
  taker: {
    kind: "national" as const,
    document: v.takerCpf,
    name: "Pessoa Tomadora Exemplo",
    email: "tomador@example.com",
    address: {
      municipalityCode: "3550308",
      postalCode: "01001000",
      street: "Rua dos Exemplos",
      number: "100",
      district: "Centro",
    },
  },
  description: "Desenvolvimento de software sob encomenda, dezembro de 2026.",
  amount: { currency: "BRL", value: "1000.00" },
  issRate: "2.00",
  issWithheld: false,
};
const issuance = {
  id: ids.issuance,
  companyId: v.companyId,
  projectId: v.projectId,
  environment: "sandbox" as const,
  operationId: ids.operation,
  operationState: "succeeded" as const,
  state: "authorized" as const,
  transport: "simulated" as const,
  target: "sefin-nacional",
  series: "1",
  number: 42,
  dpsId: "DPS355030821122233300018100001000000000000042",
  issueDate: "2026-12-10",
  competence: "2026-12",
  market: "domestic" as const,
  amount: { currency: "BRL", value: "1000.00" },
  serviceBrl: "1000.00",
  exchange: null,
  accessKey: v.nfseAccessKey,
  nfseNumber: "42",
  documentId: ids.document,
  code: null,
  rejections: [],
  artifacts: [
    {
      id: ids.issuanceArtifact,
      kind: "nfse" as const,
      sha256: hash.nfse,
      size: 9216,
      signed: true,
      createdAt: v.now + 3000,
    },
  ],
  cancellation: null,
  version: 2,
  createdAt: v.now,
  updatedAt: v.now + 3000,
};
const { documentId: _published, ...unpublishedIssuance } = issuance;
const processingIssuance = {
  ...unpublishedIssuance,
  operationState: "queued" as const,
  state: "processing" as const,
  accessKey: null,
  nfseNumber: null,
  artifacts: [],
  version: 1,
  updatedAt: v.now,
};
const cancellingIssuance = {
  ...issuance,
  cancellation: {
    id: "jr90a7s1d4f8g2h5j9k3l6z0x4c7v1b5",
    operationId: "jo91k3l7z0x4c8v2b5n9m3q6w0e4r7t2",
    state: "processing" as const,
    sequence: 1,
    reasonCode: "1" as const,
    reason: "Erro na descrição do serviço.",
    code: null,
    rejections: [],
    alreadyRegistered: false,
    createdAt: v.now + 60 * minute,
    updatedAt: v.now + 60 * minute,
  },
  version: 3,
  updatedAt: v.now + 60 * minute,
};
const nfeAddress = (cityCode: string, cityName: string) => ({
  street: "Rua dos Exemplos",
  number: "100",
  district: "Centro",
  cityCode,
  cityName,
  state: "SP",
  postalCode: "01001000",
});
const nfeIssuanceRequest = {
  companyId: v.companyId,
  operationNature: "VENDA DE MERCADORIA",
  presence: "9",
  recipient: {
    cnpj: v.recipientCnpj,
    name: "DESTINATARIO EXEMPLO S/A",
    stateRegistration: "244000008113",
    address: nfeAddress("3509502", "Campinas"),
  },
  items: [
    {
      code: "COD-1",
      description: "PRODUTO EXEMPLO",
      ncm: "21069090",
      cfop: "5102",
      unit: "UN",
      quantity: "2.0000",
      unitPrice: "50.00",
      total: "100.00",
      icms: { cst: "40", origin: "0" },
      pis: { cst: "07" },
      cofins: { cst: "07" },
      ibsCbs: {
        cst: "000",
        classification: "000001",
        base: "100.00",
        stateRate: "0.10",
        stateAmount: "0.10",
        municipalRate: "0.00",
        municipalAmount: "0.00",
        ibsAmount: "0.10",
        cbsRate: "0.90",
        cbsAmount: "0.90",
      },
    },
  ],
  totals: {
    icmsBase: "0.00",
    icms: "0.00",
    products: "100.00",
    freight: "0.00",
    insurance: "0.00",
    discount: "0.00",
    pis: "0.00",
    cofins: "0.00",
    other: "0.00",
    invoice: "100.00",
    ibsCbsBase: "100.00",
    ibsState: "0.10",
    ibsMunicipal: "0.00",
    ibs: "0.10",
    cbs: "0.90",
  },
  freightMode: "9",
  payments: [{ method: "15", amount: "100.00" }],
};
const nfeIssuance = {
  id: ids.nfeIssuance,
  projectId: v.projectId,
  companyId: v.companyId,
  environment: "sandbox" as const,
  operationId: ids.operation,
  operationState: "succeeded" as const,
  state: "authorized" as const,
  transport: "simulated" as const,
  series: "1",
  number: 1234,
  issuedAt: "2026-12-10T09:00:00-03:00",
  recipient: { cnpj: v.recipientCnpj, name: "DESTINATARIO EXEMPLO S/A" },
  invoiceAmount: "100.00",
  accessKey: v.accessKey,
  protocol: {
    status: "100",
    number: "935261211222333",
    receivedAt: "2026-12-10T09:00:03-03:00",
    reason: "Autorizado o uso da NF-e",
  },
  recoveredByConsult: false,
  documentId: ids.document,
  code: null,
  rejections: [],
  cancellations: [],
  voiding: null,
  artifacts: [
    {
      id: ids.nfeIssuanceArtifact,
      kind: "nfe" as const,
      cancellationId: null,
      sha256: hash.xml,
      size: 8704,
      createdAt: v.now + 1000,
    },
    {
      id: ids.artifact,
      kind: "nfe-proc" as const,
      cancellationId: null,
      sha256: hash.file,
      size: 9344,
      createdAt: v.now + 3000,
    },
  ],
  version: 4,
  createdAt: v.now,
  updatedAt: v.now + 3000,
};
const processingNfeIssuance = {
  ...nfeIssuance,
  operationState: "queued" as const,
  state: "processing" as const,
  accessKey: null,
  protocol: null,
  documentId: null,
  artifacts: [],
  version: 1,
  updatedAt: v.now,
};
const cancellingNfeIssuance = {
  ...nfeIssuance,
  version: 5,
  updatedAt: v.now + 60_000,
  cancellations: [
    {
      id: ids.nfeCancellation,
      operationId: ids.operation,
      sequence: 1,
      state: "processing" as const,
      justification: "Pedido cancelado pelo comprador.",
      requestedAt: "2026-12-10T10:00:00-03:00",
      protocol: null,
      recoveredByConsult: false,
      code: null,
      rejections: [],
      createdAt: v.now + 60_000,
      updatedAt: v.now + 60_000,
    },
  ],
};
const voidingNfeIssuance = {
  ...nfeIssuance,
  state: "rejected" as const,
  accessKey: null,
  protocol: null,
  documentId: null,
  code: "NFE_AUTHORITY_REJECTED",
  rejections: [{ code: "SIM100", message: "Rejeição simulada pelo sandbox." }],
  voiding: { state: "processing" as const, protocol: null, code: null },
  artifacts: [],
  version: 4,
};
const endpointFields = {
  name: "ERP Exemplo",
  url: "https://erp.example.com/webhooks/freecorps",
  events: ["document.received" as const, "issuance.authorized" as const],
};
const endpoint = {
  id: ids.endpoint,
  ...endpointFields,
  active: true,
  version: 1,
  secretVersion: 1,
  previousUntil: null,
  createdAt: v.now,
};
// Marcador, não um segredo: o formato real (whsec_ + 64 hex) num exemplo
// dispara a varredura de segredos do GitHub como chave do Stripe.
const fictitiousSecret = "whsec_<64-hex-gerados-pelo-servidor>";
const delivery = {
  id: ids.delivery,
  eventId: ids.event,
  type: "document.received" as const,
  resourceVersion: 1,
  state: "delivered" as const,
  attempts: 1,
  resends: 0,
  generation: 1,
  nextAttemptAt: null,
  code: null,
  httpStatus: 200,
  durationMs: 184,
  response: "ok",
  createdAt: v.now,
  canRetry: true,
};

export const operationDocs: { [K in RouteName]: RouteDoc<K> } = {
  createExport: {
    summary: "Criar exportação",
    description:
      "Aceita a exportação de um documento da empresa em partes gzip JSONL e devolve o pedido em `running`. Exige `Idempotency-Key`: repetir o pedido com a mesma chave devolve a mesma exportação. Acompanhe com `getExport` até `succeeded` e baixe as partes por `exportTicket`. A organização pede até duas exportações novas por minuto e tem até duas em `running`; além disso, a resposta é `RATE_LIMITED`.",
    example: {
      request: {
        path: none,
        query: none,
        body: { companyId: v.companyId, documentId: ids.document },
      },
      response: ok({ ...documentExport, state: "running", parts: 0, bytes: 0 }),
    },
  },
  getExport: {
    summary: "Consultar exportação",
    description:
      "Devolve escopo, estado, número de partes, bytes e prazo da exportação. Depois de `expiresAt`, `running` e `succeeded` viram `expired`; `expired` e `revoked` encerram os downloads.",
    example: {
      request: { path: { exportId: ids.export }, query: none, body: none },
      response: ok(documentExport),
    },
  },
  exportParts: {
    summary: "Listar partes da exportação",
    description:
      "Manifesto paginado das partes, com sequência, tamanho e SHA-256 de cada uma; confira o SHA-256 depois do download. Paginação em `data.page` e `data.nextCursor`, `limit` de 1 a 50.",
    example: {
      request: { path: { exportId: ids.export }, query: { limit: 50 }, body: none },
      response: ok({
        page: [{ id: ids.part, sequence: 0, sha256: hash.part, size: 6144 }],
        nextCursor: null,
      }),
    },
  },
  revokeExport: {
    summary: "Revogar exportação",
    description:
      "Interrompe a geração e invalida os downloads da exportação, inclusive tickets já emitidos. Devolve a exportação em `revoked` ou no estado final que já tinha.",
    example: {
      request: { path: { exportId: ids.export }, query: none, body: none },
      response: ok({ ...documentExport, state: "revoked" }),
    },
  },
  exportTicket: {
    summary: "Gerar ticket de download",
    description:
      "Emite um ticket privado, válido por até 60 segundos, para baixar a parte em `GET /v1/export-download` com o cabeçalho `X-Download-Token`. Peça outro ticket se ele expirar; o acesso é revalidado no download.",
    example: {
      request: { path: { partId: ids.part }, query: none, body: none },
      response: ok({
        token: downloadToken,
        expiresAt: v.now + minute,
      }),
    },
  },
  controlCapture: {
    summary: "Controlar captura de NF-e",
    description:
      "Comanda a captura de NF-e 55 da distribuição DF-e da empresa: `activate` cria a conexão do projeto da chave; `sync`, `pause` e `resume` exigem `expectedVersion`, a versão lida em `getCapture`. Uma captura de outro projeto para o mesmo CNPJ responde `STREAM_CONFLICT`; em produção, só com a captura de NF-e liberada para a empresa.",
    example: {
      environment: "production",
      request: {
        path: none,
        query: none,
        body: { companyId: v.companyId, action: "sync", expectedVersion: 3 },
      },
      response: ok({ ...captureConnection, version: 4 }),
    },
  },
  recoverCapture: {
    summary: "Recuperar NF-e pela chave",
    description:
      "Pede à distribuição DF-e a NF-e da chave informada, quando a fila ainda não a trouxe ou trouxe só o resumo. Exige `Idempotency-Key` e devolve a operação `connections.recover`; o desfecho fica em `result` de `getOperation`.",
    example: {
      environment: "production",
      request: {
        path: none,
        query: none,
        body: { companyId: v.companyId, accessKey: v.accessKey },
      },
      response: ok(accepted),
    },
  },
  getCapture: {
    summary: "Consultar captura de NF-e",
    description:
      "Devolve estado, versão, checkpoint, último NSU informado pela Receita, próxima consulta permitida e certificado da captura do projeto da chave. `data` é `null` quando o projeto não tem captura para a empresa, inclusive quando a captura dela pertence ao painel.",
    example: {
      environment: "production",
      request: { path: none, query: company, body: none },
      response: ok(captureConnection),
    },
  },
  controlCteCapture: {
    summary: "Controlar captura de CT-e",
    description:
      "Comanda a captura de CT-e 57 e CT-e OS 67 em que a empresa é tomadora ou outra parte, num stream próprio. As ações e a conexão são as de `controlCapture`. Só no sandbox: em produção, até a liberação própria do CT-e, `activate` responde `ENVIRONMENT_DENIED` quando a captura de NF-e da empresa está ativada no painel, e `NOT_FOUND` quando ela nunca foi ativada ou está desativada, pela empresa ou pela Freecorps. A consulta usa o CNPJ numérico e a UF do endereço da empresa; sem eles, `CAPTURE_COMPANY_UNSUPPORTED`. Não há recuperação pela chave.",
    example: {
      request: {
        path: none,
        query: none,
        body: { companyId: v.companyId, action: "activate" },
      },
      response: ok({ ...captureConnection, environment: "sandbox" }),
    },
  },
  getCteCapture: {
    summary: "Consultar captura de CT-e",
    description:
      "Devolve a conexão da captura de CT-e do projeto da chave, no mesmo formato de `getCapture`. `data` é `null` quando o projeto não tem captura de CT-e para a empresa.",
    example: {
      request: { path: none, query: company, body: none },
      response: ok({ ...captureConnection, environment: "sandbox" }),
    },
  },
  controlNfseCapture: {
    summary: "Controlar captura de NFS-e",
    description:
      "Comanda a captura das NFS-e do Ambiente de Dados Nacional (ADN) em que a empresa é prestadora, tomadora ou intermediária, num stream próprio. As ações e a conexão são as de `controlCapture`. Em produção, só com a captura de NFS-e ativada para a empresa no painel: a ativação da captura de NF-e e a da emissão não valem para ela. Não há recuperação pela chave.",
    example: {
      environment: "production",
      request: {
        path: none,
        query: none,
        body: { companyId: v.companyId, action: "activate" },
      },
      response: ok({ ...captureConnection, sourceMaxNsu: null }),
    },
  },
  getNfseCapture: {
    summary: "Consultar captura de NFS-e",
    description:
      "Devolve a conexão da captura de NFS-e do projeto da chave, no mesmo formato de `getCapture`. O ADN não informa o último NSU da fila: `sourceMaxNsu` é `null`, e `code` igual a `NO_DOCUMENTS` diz que a última consulta chegou ao fim. `data` é `null` quando o projeto não tem captura de NFS-e para a empresa.",
    example: {
      environment: "production",
      request: { path: none, query: company, body: none },
      response: ok({ ...captureConnection, sourceMaxNsu: null }),
    },
  },
  getRegistry: {
    summary: "Consultar cadastro de CNPJ",
    description:
      "Lê somente o cache do cadastro público do CNPJ da própria empresa, sem consultar a fonte; outro CNPJ responde `NOT_FOUND`. `status` distingue `not_consulted` (sem cache), `found`, `not_found`, `unavailable` e `unsupported_format`; `freshness` diz se o cache venceu. Para atualizar, use `refreshRegistry`.",
    example: {
      request: { path: { cnpj: v.issuerCnpj }, query: company, body: none },
      response: ok(registryLookup),
    },
  },
  refreshRegistry: {
    summary: "Atualizar cadastro de CNPJ",
    description:
      "Reserva uma consulta à fonte cadastral do CNPJ da própria empresa e devolve a operação. Exige `Idempotency-Key`. Acompanhe a operação até `succeeded` e leia o resultado com `getRegistry`.",
    example: {
      request: { path: { cnpj: v.issuerCnpj }, query: none, body: company },
      response: ok(accepted),
    },
  },
  listMunicipalities: {
    summary: "Listar municípios",
    description:
      "Busca municípios por prefixo do código ou da descrição, sem acentos e sem distinguir maiúsculas. `date` é a data de referência (padrão: data UTC do pedido); reenvie a data devolvida nas páginas seguintes. Paginação em `data.page` e `data.nextCursor`; mudar os parâmetros com o mesmo cursor responde `INVALID_CURSOR`.",
    example: {
      request: { path: none, query: { ...referenceList, q: "sao paulo" }, body: none },
      response: ok(referencePage(municipalitiesManifest, municipalityEntry)),
    },
  },
  getMunicipality: {
    summary: "Consultar município",
    description:
      "Consulta o município de sete dígitos na data de referência. `status` `not_found` com `entry` nulo indica código ausente da versão.",
    example: {
      request: { path: { code: "3550308" }, query: referenceGet, body: none },
      response: ok(referenceLookup(municipalitiesManifest, municipalityEntry)),
    },
  },
  listNcm: {
    summary: "Listar NCM",
    description:
      "Busca itens NCM de oito dígitos por prefixo do código ou da descrição, com vigência e situação na data de referência. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: { path: none, query: { ...referenceList, q: "8471" }, body: none },
      response: ok(referencePage(ncmManifest, ncmEntry)),
    },
  },
  getNcm: {
    summary: "Consultar NCM",
    description:
      "Consulta o NCM de oito dígitos na data de referência e informa se ele estava vigente (`valid`), fora da vigência ou com vigência desconhecida.",
    example: {
      request: { path: { code: "84713012" }, query: referenceGet, body: none },
      response: ok(referenceLookup(ncmManifest, ncmEntry)),
    },
  },
  listCfop: {
    summary: "Listar CFOP",
    description:
      "Busca CFOP por prefixo do código ou da descrição, com os indicadores da tabela oficial em `details`. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: { path: none, query: { ...referenceList, q: "51" }, body: none },
      response: ok(referencePage(cfopManifest, cfopEntry)),
    },
  },
  getCfop: {
    summary: "Consultar CFOP",
    description:
      "Consulta o CFOP de quatro dígitos na data de referência, com os indicadores da tabela oficial.",
    example: {
      request: { path: { code: "5102" }, query: referenceGet, body: none },
      response: ok(referenceLookup(cfopManifest, cfopEntry)),
    },
  },
  listCstIbsCbs: {
    summary: "Listar CST do IBS e da CBS",
    description:
      "Busca os CST do IBS e da CBS por prefixo do código ou da descrição, com os grupos que cada situação exige ou proíbe. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: { path: none, query: referenceList, body: none },
      response: ok(referencePage(cstManifest, cstEntry)),
    },
  },
  getCstIbsCbs: {
    summary: "Consultar CST do IBS e da CBS",
    description: "Consulta o CST de três dígitos na data de referência.",
    example: {
      request: { path: { code: "000" }, query: referenceGet, body: none },
      response: ok(referenceLookup(cstManifest, cstEntry)),
    },
  },
  listCstIbsCbsClassifications: {
    summary: "Listar classificações de um CST",
    description:
      "Lista as classificações tributárias do CST informado, na versão ativa do cClassTrib ou na pedida em `version`. Não aceita `q`; um CST sem classificação responde página vazia. O manifesto traz a versão do CST a que a tabela pertence. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: {
        path: { code: "000" },
        query: { ...company, limit: 20, date: referenceDate },
        body: none,
      },
      response: ok(referencePage(cClassTribManifest, cClassTribEntry)),
    },
  },
  listCClassTrib: {
    summary: "Listar cClassTrib",
    description:
      "Busca classificações tributárias do IBS e da CBS por prefixo do código ou da descrição. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: { path: none, query: { ...referenceList, q: "000" }, body: none },
      response: ok(referencePage(cClassTribManifest, cClassTribEntry)),
    },
  },
  getCClassTrib: {
    summary: "Consultar cClassTrib",
    description:
      "Consulta a classificação de seis dígitos na data de referência, com o CST a que pertence, percentuais de redução e indicadores por documento fiscal.",
    example: {
      request: { path: { code: "000001" }, query: referenceGet, body: none },
      response: ok(referenceLookup(cClassTribManifest, cClassTribEntry)),
    },
  },
  listCCredPres: {
    summary: "Listar cCredPres",
    description:
      "Busca códigos de crédito presumido do IBS e da CBS por prefixo do código ou da descrição. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: { path: none, query: referenceList, body: none },
      response: ok(referencePage(cCredPresManifest, cCredPresEntry)),
    },
  },
  getCCredPres: {
    summary: "Consultar cCredPres",
    description:
      "Consulta o código de crédito presumido de dois dígitos na data de referência, com vigência e alíquota da CBS e do IBS.",
    example: {
      request: { path: { code: "01" }, query: referenceGet, body: none },
      response: ok(referenceLookup(cCredPresManifest, cCredPresEntry)),
    },
  },
  listCompanies: {
    summary: "Listar empresas",
    description:
      "Lista as empresas que o projeto da chave alcança no ambiente pedido. Formato de paginação próprio desta rota: `data` é a lista e `nextCursor` fica ao lado de `data`, não dentro dele. Empresa arquivada não entra na lista; `getCompany` ainda a devolve, com `archived: true`. A paginação percorre as empresas da chave, então uma página pode vir vazia com `nextCursor`: só `nextCursor: null` indica o fim. `registryStatus` e `fiscalAccess` são marcadores fixos do contrato; o cadastro CNPJ vem de `getRegistry`.",
    example: {
      request: { path: none, query: { limit: 20 }, body: none },
      response: {
        data: [
          {
            id: v.companyId,
            name: "Empresa Exemplo Comércio Ltda",
            cnpj: v.issuerCnpj,
            kind: "declared",
            registryStatus: "not-consulted",
            fiscalAccess: "not-configured",
          },
        ],
        nextCursor: null,
        requestId: v.requestId,
      },
    },
  },
  getCompany: {
    summary: "Consultar empresa",
    description:
      "Devolve a empresa se ela estiver concedida ao projeto da chave; caso contrário, `NOT_FOUND`, sem revelar se ela existe. `archived: true` só vem na empresa arquivada; sem o campo, ela está ativa. Com a empresa arquivada, as leituras seguem, e as operações novas respondem `COMPANY_ARCHIVED`, menos cancelar NFS-e ou NF-e e inutilizar número. Estado reservado: a plataforma ainda não arquiva empresas.",
    example: {
      request: { path: { companyId: v.companyId }, query: none, body: none },
      response: ok({
        id: v.companyId,
        name: "Empresa Exemplo Comércio Ltda",
        cnpj: v.issuerCnpj,
        kind: "declared",
        registryStatus: "not-consulted",
        fiscalAccess: "not-configured",
      }),
    },
  },
  reserveImport: {
    summary: "Reservar importação",
    description:
      "Primeiro passo da importação: declara de 1 a 20 arquivos XML, cada um com nome, tamanho (até 2 MiB) e SHA-256, e devolve o lote com um `fileId` por arquivo. Exige `Idempotency-Key`; o mesmo pedido com a mesma chave devolve o lote anterior com `reused: true`. Depois, para cada arquivo: `createUpload`, `uploadImport` e `confirmImport`.",
    example: {
      request: {
        path: none,
        query: none,
        body: {
          companyId: v.companyId,
          files: [{ name: "nfe-1234.xml", size: 18432, sha256: hash.xml }],
        },
      },
      response: ok({ importId: ids.import, fileIds: [ids.file], reused: false }),
    },
  },
  getImport: {
    summary: "Consultar importação",
    description:
      "Devolve o estado e o resultado de cada arquivo do lote, com o documento e a versão criados, sem URL de download nem ID de armazenamento. Um XML com mais de um documento lista cada um em `documents`.",
    example: {
      request: { path: { importId: ids.import }, query: none, body: none },
      response: ok(importBatch),
    },
  },
  createUpload: {
    summary: "Criar ticket de envio",
    description:
      "Emite a URL de envio e um token restrito ao arquivo, válido por até 15 minutos. Envie os bytes em `POST /v1/import-upload` com o cabeçalho `X-Upload-Token`.",
    example: {
      request: { path: { importId: ids.import, fileId: ids.file }, query: none, body: none },
      response: ok({
        url: "https://api.nfe.freecorps.com.br/v1/import-upload",
        token: uploadToken,
        expiresAt: v.now + 15 * minute,
      }),
    },
  },
  confirmImport: {
    summary: "Confirmar arquivo",
    description:
      "Confere os metadados do arquivo enviado, aceita a operação de processamento e invalida o token. Repetir a confirmação devolve a operação inicial com `reused: true`.",
    example: {
      request: { path: { importId: ids.import, fileId: ids.file }, query: none, body: none },
      response: ok(accepted),
    },
  },
  reprocessImport: {
    summary: "Reprocessar arquivo",
    description:
      "Aceita o processamento do original já armazenado na versão atual do processador, sem novo envio. Exige `Idempotency-Key`; o resultado anterior é preservado no histórico. Serve também ao arquivo cuja operação está em `paused` e não pode ser retomada, como depois da troca da chave de API. Nesse caso `import.completed` não é enviado para a importação, porque ele depende da operação original de cada arquivo: acompanhe o `operationId` devolvido aqui.",
    example: {
      request: { path: { importId: ids.import, fileId: ids.file }, query: none, body: none },
      response: ok(accepted),
    },
  },
  importHistory: {
    summary: "Histórico do arquivo",
    description:
      "Devolve até dez versões recentes do processamento, só as concluídas com operação bem-sucedida. `data` é a lista, sem paginação.",
    example: {
      request: { path: { importId: ids.import, fileId: ids.file }, query: none, body: none },
      response: ok([
        {
          id: ids.history,
          processorVersion: "xml-import/3",
          completedAt: v.now + 2000,
          code: "IMPORTED",
          result: '{"documents":1}',
        },
      ]),
    },
  },
  getOperation: {
    summary: "Consultar operação",
    description:
      "Devolve estado, geração, tentativas e próxima tentativa da operação assíncrona. `result` só aparece em `succeeded`. `uncertain: true` indica efeito externo sem confirmação, que passa por reconciliação antes de nova tentativa. Exige o escopo da operação original.",
    example: {
      request: { path: { operationId: ids.operation }, query: none, body: none },
      response: ok(operation),
    },
  },
  pauseOperation: {
    summary: "Pausar operação",
    description:
      "Pausa a operação na geração informada em `expectedGeneration` e avança a geração. Outra geração, ou operação já em `succeeded` ou `failed`, responde `OPERATION_CONFLICT`; pausar uma operação já pausada não muda nada, salvo em `DOCUMENT_PAUSED`: o evento que voltaria sozinho com o documento passa a `PAUSED_BY_USER` e avança a geração.",
    example: {
      request: {
        path: { operationId: ids.operation },
        query: none,
        body: { expectedGeneration: 1 },
      },
      response: ok({
        ...operation,
        state: "paused",
        code: "PAUSED_BY_USER",
        generation: 2,
        nextAttemptAt: null,
      }),
    },
  },
  retryOperation: {
    summary: "Repetir operação",
    description:
      "Retoma uma operação pausada na geração informada; operação que não está pausada responde `OPERATION_CONFLICT`. Responde `ACCESS_REVOKED` quando a autorização original foi retirada, `RECONCILIATION_REQUIRED` quando um efeito incerto não tem como ser conferido, e `ATTEMPTS_EXHAUSTED` ou `RECOVERY_BUDGET_EXHAUSTED` sem orçamento. A retomada não zera o orçamento de tentativas.",
    example: {
      request: {
        path: { operationId: ids.operation },
        query: none,
        body: { expectedGeneration: 2 },
      },
      response: ok({
        ...operation,
        state: "retry_wait",
        code: null,
        generation: 3,
        nextAttemptAt: v.now + 30_000,
      }),
    },
  },
  listDocuments: {
    summary: "Listar documentos",
    description:
      "Lista os documentos da empresa, com filtros por situação fiscal, origem, período de importação (`from` e `to` em epoch ms) e chave. `indexing` é sempre `false` e permanece por compatibilidade. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: {
        path: none,
        query: { ...company, status: "authorized", limit: 20 },
        body: none,
      },
      response: ok({ page: [documentSummary], nextCursor: null, indexing: false }),
    },
  },
  getDocument: {
    summary: "Consultar documento",
    description:
      "Devolve o envelope `documents/1`: modelo, resumo, payload normalizado, versão publicada e situação fiscal declarada no XML preservado, sem consulta ao fisco. `versionId` lê uma versão anterior. Itens e eventos têm rotas paginadas próprias.",
    example: {
      request: { path: { documentId: ids.document }, query: company, body: none },
      response: ok(documentEnvelope),
    },
  },
  documentJson: {
    summary: "Documento em JSON",
    description:
      "Devolve o mesmo envelope de `getDocument`, para guardar ou exportar; aceita `versionId` de uma versão anterior.",
    example: {
      request: {
        path: { documentId: ids.document },
        query: { ...company, versionId: ids.version },
        body: none,
      },
      response: ok(documentEnvelope),
    },
  },
  documentItems: {
    summary: "Itens do documento",
    description:
      "Lista os itens da NF-e na versão `versionId` (obrigatória), com valores decimais exatos em texto. `limit` de 1 a 25. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: {
        path: { documentId: ids.document },
        query: { ...company, versionId: ids.version, limit: 25 },
        body: none,
      },
      response: ok({
        page: [
          {
            item: "1",
            code: "NB-001",
            description: "Notebook de exemplo",
            ncm: "84713012",
            cfop: "5102",
            cest: null,
            purchaseOrder: null,
            purchaseOrderItem: null,
            unit: "UN",
            quantity: "1.0000",
            unitPrice: "1500.0000000000",
            total: "1500.00",
            tributaryUnit: "UN",
            tributaryQuantity: "1.0000",
            tributaryUnitPrice: "1500.0000000000",
            gtin: { commercial: "SEM GTIN", tributary: "SEM GTIN" },
            nt2026008: { vUnComLiq: null, vProdLiq: null, vICMSPrevisto: null },
            taxes: [
              {
                path: "ICMS/ICMS00/vICMS",
                representation: "decimal",
                value: "270.00",
                basis: "declared",
              },
            ],
          },
        ],
        nextCursor: null,
        versionId: ids.version,
      }),
    },
  },
  documentEvents: {
    summary: "Eventos do documento",
    description:
      "Lista os eventos vinculados ao documento, como cancelamento e carta de correção. `kind=event` (padrão) traz os eventos completos; `event-summary`, os resumos de evento da distribuição DF-e, só na NF-e 55. `limit` de 1 a 20. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: {
        path: { documentId: ids.document },
        query: { ...company, kind: "event", limit: 20 },
        body: none,
      },
      response: ok({
        page: [
          {
            version: {
              ...documentVersion,
              schema: JSON.stringify({
                id: "procEventoNFe",
                version: "1.00",
                package: "events-1.00-alphanumeric",
                catalogSha256: "4dc3f5885f305cbf40102f44b62c8caafea9decdde9298b094e4b0acf582fa25",
              }),
              kind: "event",
              itemCount: 0,
            },
            payload: cancellationEvent,
          },
        ],
        nextCursor: null,
      }),
    },
  },
  documentVersions: {
    summary: "Versões do documento",
    description:
      "Lista as versões publicadas do documento, com origem, processador e payload, incluindo resultados anteriores: reprocessar nunca apaga uma versão. `limit` de 1 a 20. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: { path: { documentId: ids.document }, query: { ...company, limit: 20 }, body: none },
      response: ok({
        page: [{ version: documentVersion, payload: invoicePayload }],
        nextCursor: null,
      }),
    },
  },
  documentFiles: {
    summary: "Arquivos do documento",
    description:
      "Lista os XML originais distintos que formaram o documento, com nome, tamanho, SHA-256 e disponibilidade. Baixe cada um por `downloadOriginal`. `limit` de 1 a 20. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: { path: { documentId: ids.document }, query: { ...company, limit: 20 }, body: none },
      response: ok({
        page: [
          {
            id: ids.artifact,
            name: "nfe-1234.xml",
            sha256: hash.xml,
            size: 18432,
            source: "imported-xml",
            importedAt: v.now,
            originalAvailable: true,
          },
        ],
        nextCursor: null,
      }),
    },
  },
  listArtifacts: {
    summary: "Listar artefatos",
    description:
      "Lista os arquivos importados que não viraram documento, com o código do diagnóstico. O original continua preservado e pode ser baixado por `downloadOriginal`. `limit` de 1 a 20. Paginação em `data.page` e `data.nextCursor`.",
    example: {
      request: { path: none, query: { ...company, limit: 20 }, body: none },
      response: ok({
        page: [
          {
            id: ids.unclassified,
            name: "arquivo-desconhecido.xml",
            sha256: hash.file,
            importedAt: v.now,
            size: 2048,
            code: "XML_SCHEMA_UNSUPPORTED",
            originalAvailable: true,
          },
        ],
        nextCursor: null,
      }),
    },
  },
  reprocessDocument: {
    summary: "Reprocessar documento",
    description:
      "Aceita o reprocessamento do documento a partir do XML original preservado, com o processador atual; a versão anterior continua no histórico. Exige `Idempotency-Key` e responde 202 com a operação. Uma nota de lote NFS-e ABRASF fica só para leitura e responde `OPERATION_CONFLICT`.",
    example: {
      request: { path: { documentId: ids.document }, query: company, body: none },
      response: ok(accepted),
    },
  },
  createIssuance: {
    summary: "Emitir NFS-e",
    description:
      "Aceita a emissão de uma NFS-e pela DPS da empresa e responde 202 com a emissão, em geral em `processing`, e `Location`. Exige `Idempotency-Key`: repetir com a mesma chave devolve a mesma emissão com `reused: true`, sem nova DPS. No sandbox o transporte é simulado e a nota não tem validade fiscal; em produção, só com a emissão real liberada para a empresa. Acompanhe por `getIssuance` ou pelos webhooks `issuance.*`.",
    example: {
      request: { path: none, query: none, body: issuanceRequest },
      response: ok({ reused: false, issuance: processingIssuance }),
    },
  },
  listIssuances: {
    summary: "Listar emissões",
    description:
      "Lista as emissões da empresa, mais novas primeiro, com filtro opcional por estado. Paginação em `data.page` e `data.nextCursor`, `limit` até 50.",
    example: {
      request: { path: none, query: { ...company, state: "authorized", limit: 20 }, body: none },
      response: ok({ page: [issuance], nextCursor: null }),
    },
  },
  getIssuance: {
    summary: "Consultar emissão",
    description:
      "Devolve a emissão com estado, numeração da DPS, valores, câmbio congelado (na exportação), rejeições, artefatos preservados e cancelamento. `processing` ainda aguarda o fisco; não trate como autorizada. Publicado o documento fiscal da nota, logo depois da autorização, a emissão traz `documentId`.",
    example: {
      request: { path: { issuanceId: ids.issuance }, query: company, body: none },
      response: ok(issuance),
    },
  },
  getIssuanceReadiness: {
    summary: "Consultar prontidão da emissão",
    description:
      "Diz se a empresa pode emitir NFS-e no ambiente da chave antes do pedido. `ready` é `false` quando alguma verificação que não depende do pedido o recusaria; `blockers` traz cada uma na ordem em que o `createIssuance` recusa, com o código de erro que ele responderia e uma causa estável: empresa arquivada, produção não liberada, bloqueada ou com a emissão fiscal desligada na instalação, plano ausente, fora da vigência ou sem produção, inventário de capacidade pendente, empresa de demonstração, perfil NFS-e ausente, município sem adesão ao Emissor Nacional na leitura do ADN das últimas 24 horas (não optante do Simples), certificado A1 ausente, vencido ou inutilizável, termos de uso pendentes. `transport` e `fiscalValidity` dizem se a nota teria validade fiscal: no sandbox ela é simulada. `profile` lista as atividades do perfil (até 50), cujo `code` vai em `activityCode`, e diz se o pedido precisa de `issuerEmail`, quando leva `issRate` e se a exportação exige `invoiceDate`. Atividade, rota, IBS/CBS, datas, valores, a alíquota e o `cTribMun` contra os parâmetros municipais e o volume contra estoque, cotas e taxa dependem do pedido e só ele confere. Sem plano sob a política de capacidade, ou com a organização arquivada, a própria leitura é recusada, como toda chamada REST da organização. Exige `documents:issue`.",
    example: {
      request: { path: none, query: company, body: none },
      response: ok({
        companyId: v.companyId,
        environment: "sandbox",
        transport: "simulated",
        fiscalValidity: false,
        ready: true,
        blockers: [],
        profile: {
          version: 3,
          issuerEmailRequired: false,
          issRate: "always",
          invoiceDate: "not-allowed",
          activities: [
            {
              code: "010101",
              label: "Desenvolvimento de software sob encomenda",
              cnae: "6201501",
              lc116Item: "01.01",
              cTribNac: "010101",
              nbs: null,
              description: null,
            },
          ],
        },
      }),
    },
  },
  cancelNfeIssuance: {
    summary: "Cancelar NF-e",
    description:
      "Pede o cancelamento (evento 110111) de uma NF-e autorizada, com a justificativa de 15 a 255 caracteres, até 24 horas depois da autorização. Exige `Idempotency-Key` e o escopo `nfe:cancel`, e responde 202 com a emissão e o pedido em `cancellations`, em `processing`. A emissão só vira `cancelled` com o protocolo do evento; uma rejeição deixa a nota `authorized` e um novo pedido pode seguir. O pedido que a homologação deixa retido sem decisão (o autorizador registrou outro evento da chave) só fecha por decisão de Proprietário ou Administrador no painel, como rejeição com `code` `NFE_HOLD_RELEASED`: nada foi registrado aqui, nada foi enviado por isso, e a nota pode já estar cancelada no autorizador. O evento sai pelo autorizador que decidiu a emissão: o simulado, cuja justificativa aceita os marcadores, ou a homologação da SEFAZ (tpAmb 2), assinado com o A1 ativo da empresa, que sem ele responde `CERTIFICATE_UNAVAILABLE`; empresa que deixou a homologação responde `NFE_EVENT_TRANSPORT_UNAVAILABLE`. Nos dois, sem validade fiscal. O desfecho chega por `getNfeIssuance` ou pelos webhooks `nfe_issuance.cancelled` e `nfe_issuance.cancellation_rejected`.",
    example: {
      request: {
        path: { issuanceId: ids.nfeIssuance },
        query: none,
        body: { companyId: v.companyId, justification: "Pedido cancelado pelo comprador." },
      },
      response: ok({ reused: false, issuance: cancellingNfeIssuance }),
    },
  },
  voidNfeIssuance: {
    summary: "Inutilizar número de NF-e rejeitada",
    description:
      "Pede a inutilização do número de uma emissão `rejected`, com a justificativa de 15 a 255 caracteres. Só números que a plataforma sabe não autorizados: denegada, autorizada, em processamento, ocupada por outra NF-e (rejeição 539) ou já em outra inutilização responde erro. O pedido sai pelo autorizador que decidiu a emissão, como o cancelamento, com as mesmas recusas de A1 e de homologação. Exige `Idempotency-Key` e o escopo `nfe:cancel`, e responde 202 com a emissão e `voiding` em `processing`. A emissão só vira `voided` com o protocolo da inutilização; uma rejeição libera o número para outro pedido. A faixa que a homologação deixa retida sem decisão (241, 256 ou rejeição depois de um reenvio) só se libera por decisão de Proprietário ou Administrador no painel, com o pedido rejeitado e `code` `NFE_HOLD_RELEASED`: nada foi enviado por isso, e o número pode já estar inutilizado no autorizador. O desfecho chega por `getNfeIssuance` ou pelos webhooks `nfe_issuance.voided` e `nfe_issuance.voiding_rejected`. Faixas de vários números são pedidas no painel, por Proprietário ou Administrador.",
    example: {
      request: {
        path: { issuanceId: ids.nfeIssuance },
        query: none,
        body: { companyId: v.companyId, justification: "Numero rejeitado pelo autorizador." },
      },
      response: ok({ reused: false, issuance: voidingNfeIssuance }),
    },
  },
  cancelIssuance: {
    summary: "Cancelar NFS-e",
    description:
      "Pede o cancelamento de uma NFS-e autorizada com o código de motivo (`1` erro na emissão, `2` serviço não prestado, `9` outros) e a justificativa. Exige `Idempotency-Key` e responde 202 com a emissão e o cancelamento em `processing`; o desfecho chega por `getIssuance` ou pelos webhooks `issuance.cancelled` e `issuance.cancellation_rejected`.",
    example: {
      request: {
        path: { issuanceId: ids.issuance },
        query: none,
        body: { companyId: v.companyId, reasonCode: "1", reason: "Erro na descrição do serviço." },
      },
      response: ok({ reused: false, issuance: cancellingIssuance }),
    },
  },
  createNfeIssuance: {
    summary: "Emitir NF-e",
    description:
      "Aceita a emissão de uma NF-e modelo 55 da empresa e responde 202 com a emissão em `processing` e `Location`. Só no sandbox e sem validade fiscal: com o autorizador simulado ou, para empresas habilitadas no deployment, na homologação da SEFAZ (tpAmb 2) com o A1 ativo da empresa, que sem ele responde `CERTIFICATE_UNAVAILABLE`; em produção responde `NFE_ISSUANCE_PRODUCTION_UNAVAILABLE`. O emitente vem da empresa e do perfil NF-e; série e número são reservados no aceite e nunca reutilizados. Exige `Idempotency-Key` e o escopo `nfe:issue`: repetir com a mesma chave e o mesmo corpo devolve a mesma emissão com `reused: true`; outro corpo responde `IDEMPOTENCY_CONFLICT`. Acompanhe por `getNfeIssuance` ou pelos webhooks `nfe_issuance.*`.",
    example: {
      request: { path: none, query: none, body: nfeIssuanceRequest },
      response: ok({ reused: false, issuance: processingNfeIssuance }),
    },
  },
  listNfeIssuances: {
    summary: "Listar emissões de NF-e",
    description:
      "Lista as emissões de NF-e da empresa, mais novas primeiro, com filtro opcional por estado. Paginação em `data.page` e `data.nextCursor`, `limit` até 50.",
    example: {
      request: { path: none, query: { ...company, state: "authorized", limit: 20 }, body: none },
      response: ok({ page: [nfeIssuance], nextCursor: null }),
    },
  },
  getNfeIssuance: {
    summary: "Consultar emissão de NF-e",
    description:
      "Devolve a emissão com estado, série e número, chave de acesso, protocolo, rejeições, XML preservados e o documento publicado. `processing` ainda aguarda o autorizador; `rejected` e `denied` mantêm o número, que não volta à sequência.",
    example: {
      request: { path: { issuanceId: ids.nfeIssuance }, query: company, body: none },
      response: ok(nfeIssuance),
    },
  },
  listWebhookEndpoints: {
    summary: "Listar destinos",
    description:
      "Lista os destinos do projeto da chave para a empresa, sem segredos. `data` é a lista, sem paginação.",
    example: {
      request: { path: none, query: company, body: none },
      response: ok([endpoint]),
    },
  },
  getWebhookEndpoint: {
    summary: "Consultar destino",
    description: "Devolve os metadados do destino, sem o segredo.",
    example: {
      request: { path: { endpointId: ids.endpoint }, query: none, body: none },
      response: ok(endpoint),
    },
  },
  createWebhookEndpoint: {
    summary: "Criar destino",
    description:
      "Cria o destino HTTPS que recebe os eventos escolhidos. Além de `webhooks:manage`, a chave precisa do escopo de cada evento. O `secret` de assinatura não aparece em nenhuma consulta: guarde-o no cofre do receptor. Aceita `Idempotency-Key` opcional, de 8 a 128 caracteres alfanuméricos, `_` ou `-`: repetir o mesmo pedido com a mesma chave devolve o mesmo destino e o mesmo segredo; sem a chave, cada pedido cria outro destino. Depois de rotacionar o segredo ou excluir o destino, a repetição responde `ENDPOINT_CHANGED`. Endereço recusado responde `INVALID_REQUEST` com `field: url`.",
    example: {
      request: { path: none, query: none, body: { companyId: v.companyId, ...endpointFields } },
      response: ok({ endpoint, secret: fictitiousSecret }),
    },
  },
  editWebhookEndpoint: {
    summary: "Editar destino",
    description:
      "Troca nome, URL, eventos e `active` do destino. `expectedVersion` é a versão lida; outra versão responde `ENDPOINT_CHANGED`. Além de `webhooks:manage`, a chave precisa do escopo de cada evento, salvo para deixar o destino desativado sem trocar os eventos. O segredo não muda; para trocá-lo, use `rotateWebhookSecret`.",
    example: {
      request: {
        path: { endpointId: ids.endpoint },
        query: none,
        body: { ...endpointFields, active: false, expectedVersion: 1 },
      },
      response: ok({ ...endpoint, active: false, version: 2 }),
    },
  },
  rotateWebhookSecret: {
    summary: "Rotacionar segredo",
    description:
      "Gera um novo segredo de assinatura, devolvido só nesta resposta. Durante `overlapMs` (até 24 horas) as entregas levam as duas assinaturas, para o receptor trocar o segredo sem perder eventos; `previousUntil` marca o fim da sobreposição.",
    example: {
      request: {
        path: { endpointId: ids.endpoint },
        query: none,
        body: { expectedVersion: 1, overlapMs: 60 * minute },
      },
      response: ok({
        endpoint: { ...endpoint, version: 2, secretVersion: 2, previousUntil: v.now + 60 * minute },
        secret: fictitiousSecret,
      }),
    },
  },
  deleteWebhookEndpoint: {
    summary: "Excluir destino",
    description:
      "Exclui o destino: ele para de receber eventos, nenhuma entrega pendente sai depois da exclusão, o segredo é apagado e o destino some da listagem e dos limites. `expectedVersion` é a versão lida; outra versão responde `ENDPOINT_CHANGED`. O histórico de entregas continua em `listWebhookDeliveries`, e a leitura do destino passa a responder `NOT_FOUND`. Repetir a exclusão devolve o mesmo destino excluído, sem erro.",
    example: {
      request: { path: { endpointId: ids.endpoint }, query: none, body: { expectedVersion: 1 } },
      response: ok({ ...endpoint, active: false, version: 2 }),
    },
  },
  testWebhookEndpoint: {
    summary: "Testar destino",
    description:
      "Enfileira um evento `webhook.test` para o destino e devolve o `eventId`. Exige `Idempotency-Key` de 8 a 128 caracteres alfanuméricos, `_` ou `-`. Acompanhe a entrega em `listWebhookDeliveries`.",
    example: {
      request: { path: { endpointId: ids.endpoint }, query: none, body: none },
      response: ok({ eventId: ids.event }),
    },
  },
  listWebhookDeliveries: {
    summary: "Listar entregas",
    description:
      "Lista as entregas do destino com estado, tentativas, status HTTP, duração e próxima tentativa. Formato de paginação próprio desta rota: `data.items` e `data.nextCursor`.",
    example: {
      request: { path: none, query: { endpointId: ids.endpoint, limit: 20 }, body: none },
      response: ok({ items: [delivery], nextCursor: null }),
    },
  },
  retryWebhookDelivery: {
    summary: "Reenviar entrega",
    description:
      "Reenvia uma entrega com `canRetry: true` em `retry_wait`, `failed`, `paused` ou `delivered` na geração informada. Exige destino ativo e `Idempotency-Key`. Cada reenvio inicia um novo ciclo imediato e conta no limite de três por entrega. Em `retry_wait`, substitui a tentativa agendada. O evento mantém os mesmos bytes e o receptor deduplica pelo `eventId`.",
    example: {
      request: {
        path: { deliveryId: ids.delivery },
        query: none,
        body: { expectedGeneration: 1 },
      },
      response: ok({
        ...delivery,
        state: "queued",
        resends: 1,
        generation: 2,
        nextAttemptAt: v.now,
        canRetry: false,
        httpStatus: null,
        durationMs: null,
        response: null,
      }),
    },
  },
  getCapabilities: {
    summary: "Consultar capacidades",
    description:
      "Devolve a versão do contrato, o ambiente da chave, os modelos e capacidades que ele atende para ao menos uma das empresas da chave, os eventos de webhook e os limites. A lista de eventos traz só os que os escopos da chave alcançam e o ambiente dela atende. Não concede acesso: cada chamada ainda confere empresa, escopo e concessão.",
    example: {
      request: { path: none, query: none, body: none },
      response: ok({
        apiVersion: "10.0.0",
        environment: "sandbox",
        models: ["55", "57", "65", "67", "nfse"],
        capabilities: [
          "companies.read",
          "documents.import",
          "documents.read",
          "documents.issue",
          "documents.cancel",
          "webhooks",
          "references.read",
          "registry.read",
        ],
        webhookEvents: [...webhookEvents],
        limits: { importFiles: 20, importBytes: 2097152, pageSize: 50 },
      }),
    },
  },
};

export const transferDocs: Record<TransferOperationId, TransferDoc> = {
  downloadExportPart: {
    summary: "Baixar parte da exportação",
    description:
      "Devolve os bytes gzip JSONL da parte com o ticket de `exportTicket` no cabeçalho `X-Download-Token`, sem API key. O ticket vale por até 60 segundos e o acesso é revalidado; ticket expirado pede outro.",
    example: { parameters: { "X-Download-Token": downloadToken } },
  },
  uploadImport: {
    summary: "Enviar arquivo",
    description:
      "Recebe o XML original com o token de `createUpload` no cabeçalho `X-Upload-Token`, sem API key. Confere tamanho e SHA-256 declarados na reserva antes de armazenar. Depois, chame `confirmImport`.",
    example: {
      parameters: { "X-Upload-Token": uploadToken },
      response: { data: { uploaded: true }, requestId: v.requestId },
    },
  },
  downloadOriginal: {
    summary: "Baixar XML original",
    description:
      "Devolve os bytes originais do arquivo como foram importados ou capturados, como anexo. A autorização é revalidada a cada download.",
    example: {
      parameters: { artifactId: ids.artifact, companyId: v.companyId, "X-Environment": "sandbox" },
    },
  },
  downloadDanfe: {
    summary: "Baixar DANFE",
    description:
      "Devolve o PDF do DANFE de uma NF-e 55 com XML completo, gerado do XML preservado; a primeira chamada pode gerar o arquivo. Documento sem DANFE responde `DANFE_UNAVAILABLE`.",
    example: {
      parameters: { documentId: ids.document, companyId: v.companyId, "X-Environment": "sandbox" },
    },
  },
  downloadIssuanceArtifact: {
    summary: "Baixar arquivo da emissão",
    description:
      "Devolve um artefato preservado da emissão: XML da DPS, da NFS-e, do pedido ou do retorno do evento, ou o PDF do DANFSe. A autorização é revalidada a cada download.",
    example: {
      parameters: {
        issuanceId: ids.issuance,
        artifactId: ids.issuanceArtifact,
        companyId: v.companyId,
        "X-Environment": "sandbox",
      },
    },
  },
  downloadNfeIssuanceArtifact: {
    summary: "Baixar XML da emissão de NF-e",
    description:
      "Devolve um XML preservado da emissão de NF-e listado em artifacts: NFe, nfeProc, evento e procEventoNFe do cancelamento ou XML da inutilização. Autorização revalidada a cada download.",
    example: {
      parameters: {
        issuanceId: ids.nfeIssuance,
        artifactId: ids.nfeIssuanceArtifact,
        companyId: v.companyId,
        "X-Environment": "sandbox",
      },
    },
  },
};

/**
 * Description of each request parameter and of the top-level body fields, by name (#661). One
 * meaning per name across the routes; `fieldDocsByOperation` replaces it where the same name means
 * something narrower. A parameter whose schema already carries `.describe()` in `external.ts` keeps
 * that text. The generation refuses a parameter left without a description.
 */
export const fieldDocs: Record<string, string> = {
  "X-Environment":
    "Ambiente da chave: `sandbox` ou `production`. Ausente, desconhecido ou diferente do ambiente da chave, responde `ENVIRONMENT_DENIED`.",
  "Idempotency-Key":
    "Chave escolhida pelo seu sistema para esta escrita. Repetida com o mesmo pedido, devolve o resultado já aceito, sem novo efeito; guarde-a para repetir depois de um timeout.",
  "X-Download-Token":
    "Ticket de `exportTicket`, de 72 caracteres, válido por até 60 segundos. Não o registre em log.",
  "X-Upload-Token":
    "Ticket de `createUpload` para este arquivo, de 72 caracteres. Não o registre em log.",
  companyId:
    "ID da empresa. Precisa estar entre as empresas concedidas à chave; fora delas, a resposta é `NOT_FOUND`.",
  cursor:
    "Cursor opaco da próxima página, como veio em `nextCursor`. Omita na primeira página e repita os mesmos filtros nas seguintes.",
  limit: "Quantidade máxima de itens na página; o máximo da rota está no schema.",
  documentId: "ID do documento fiscal.",
  versionId: "ID da versão do documento a ler; sem ele, a versão atual.",
  exportId: "ID da exportação, devolvido por `createExport`.",
  partId: "ID da parte da exportação, listado por `exportParts`.",
  importId: "ID da importação, devolvido por `reserveImport`.",
  fileId: "ID do arquivo da importação, na ordem de `fileIds` devolvida por `reserveImport`.",
  operationId: "ID da operação assíncrona, o `operationId` da resposta que a aceitou.",
  issuanceId: "ID da emissão NFS-e, devolvido por `createIssuance`.",
  endpointId: "ID do destino de webhook.",
  deliveryId: "ID da entrega de webhook, listado por `listWebhookDeliveries`.",
  cnpj: "CNPJ da empresa, 14 posições sem pontuação; as 12 primeiras aceitam letras maiúsculas (CNPJ alfanumérico).",
  q: "Busca por prefixo do código ou da descrição, sem distinguir acentos nem maiúsculas.",
  date: "Data de vigência, AAAA-MM-DD. Sem ela, vale a data UTC da requisição; nas páginas seguintes, reenvie a data devolvida.",
  version:
    "Versão publicada da tabela; sem ela, vale a versão ativa. Uma versão que não existe responde `NOT_FOUND`.",
  status: "Filtra pela situação fiscal do documento.",
  source:
    "Filtra pela origem do XML: `imported-xml` (importação), `distribution-xml` (captura da distribuição DF-e) ou `issued-xml` (NF-e ou NFS-e emitida pela plataforma).",
  from: "Início do período, em milissegundos UTC, inclusivo. O período é o da primeira importação do documento, não o da emissão.",
  to: "Fim do período, em milissegundos UTC, inclusivo. O período é o da primeira importação do documento, não o da emissão.",
  key: "Chave de acesso de 44 posições da NF-e ou do CT-e, chave de acesso de 50 posições da NFS-e nacional ou a identidade `nfse:...` da NFS-e ABRASF importada.",
  state: "Filtra pelo estado da emissão.",
  expectedVersion:
    "Versão do recurso que o seu sistema leu. Se ele mudou depois da leitura, a escrita é recusada com conflito (409).",
  expectedGeneration:
    "Geração (`generation`) que o seu sistema leu. Se ela mudou depois da leitura, a ação é recusada com `OPERATION_CONFLICT`.",
  files: "Arquivos XML da importação, de 1 a 20, com nome, tamanho em bytes e SHA-256 do conteúdo.",
  name: "Nome do destino, para reconhecê-lo no painel.",
  url: "Endereço HTTPS que recebe os eventos assinados.",
  events: "Eventos que o destino assina.",
  active: "`false` desliga o destino; `true` o religa.",
  overlapMs:
    "Por quantos milissegundos o segredo anterior continua aceito ao lado do novo, até 24 horas.",
};

/** Descriptions narrower than `fieldDocs` for a name in one operation. */
export const fieldDocsByOperation: Partial<
  Record<RouteName | TransferOperationId, Record<string, string>>
> = {
  createExport: { documentId: "ID do documento fiscal a exportar." },
  createWebhookEndpoint: {
    "Idempotency-Key":
      "Opcional. Chave escolhida pelo seu sistema para este cadastro: repetida com o mesmo pedido, devolve o mesmo destino e o mesmo segredo. Sem ela, ou vazia, repetir o pedido cria outro destino; confira `listWebhookEndpoints` antes.",
  },
  controlCapture: {
    action:
      "`activate` liga a captura da empresa, `sync` pede uma consulta agora, `pause` pausa e `resume` retoma.",
    expectedVersion:
      "Versão da conexão que o seu sistema leu; obrigatória em `sync`, `pause` e `resume`. Se ela mudou, a ação é recusada com `OPERATION_CONFLICT`.",
  },
  controlCteCapture: {
    action:
      "`activate` liga a captura de CT-e da empresa, `sync` pede uma consulta agora, `pause` pausa e `resume` retoma.",
    expectedVersion:
      "Versão da conexão que o seu sistema leu; obrigatória em `sync`, `pause` e `resume`. Se ela mudou, a ação é recusada com `OPERATION_CONFLICT`.",
  },
  controlNfseCapture: {
    action:
      "`activate` liga a captura de NFS-e da empresa, `sync` pede uma consulta agora, `pause` pausa e `resume` retoma.",
    expectedVersion:
      "Versão da conexão que o seu sistema leu; obrigatória em `sync`, `pause` e `resume`. Se ela mudou, a ação é recusada com `OPERATION_CONFLICT`.",
  },
  getCompany: {
    companyId: "ID da empresa, entre as concedidas à chave.",
    cursor: "Aceito e validado como na lista de empresas, sem efeito na leitura de uma empresa.",
    limit: "Aceito e validado como na lista de empresas, sem efeito na leitura de uma empresa.",
  },
  getMunicipality: { code: "Código IBGE do município, 7 dígitos." },
  getNcm: { code: "Código NCM, 8 dígitos." },
  getCfop: { code: "CFOP, 4 dígitos." },
  getCstIbsCbs: { code: "CST do IBS/CBS, 3 dígitos." },
  listCstIbsCbsClassifications: {
    code: "CST do IBS/CBS, 3 dígitos, cujas classificações tributárias (cClassTrib) a lista traz.",
  },
  getCClassTrib: { code: "Classificação tributária do IBS/CBS (cClassTrib), 6 dígitos." },
  getCCredPres: { code: "Código de crédito presumido (cCredPres), 2 dígitos." },
  documentItems: {
    versionId:
      "ID da versão do documento cujos itens a página traz, como em `version.id` de `getDocument`.",
  },
  createIssuance: {
    activityCode:
      "Código da atividade no perfil NFS-e da empresa; `getIssuanceReadiness` lista as atividades.",
    market: "`domestic` para o mercado interno, `export` para a exportação de serviço.",
    taker: "Tomador do serviço, nacional ou estrangeiro conforme `kind`.",
    description: "Discriminação do serviço, como vai na DPS.",
    amount:
      "Valor do serviço: a moeda (BRL no mercado interno) e o valor em decimal exato, como texto.",
    issWithheld: "`true` quando o tomador retém o ISS.",
  },
  cancelIssuance: {
    reasonCode:
      "Motivo do cancelamento: `1` erro na emissão, `2` serviço não prestado, `9` outros. O canal de Campinas não aceita o `1`.",
    reason: "Justificativa do cancelamento, de 15 a 255 caracteres.",
  },
  downloadOriginal: {
    artifactId: "ID do arquivo original, como em `documentFiles` ou `listArtifacts`.",
  },
  downloadIssuanceArtifact: {
    artifactId: "ID do artefato, listado em `artifacts` da emissão.",
  },
  createNfeIssuance: {
    operationNature: "Natureza da operação (natOp).",
    presence: "Indicador de presença do comprador (indPres).",
    recipient: "Destinatário com CNPJ, inscrição estadual e endereço.",
    items: "Itens da nota, de 1 a 990, com ICMS, PIS, COFINS e IBS/CBS.",
    totals: "Totais da nota; conferidos contra a soma dos itens.",
    freightMode: "Modalidade do frete (modFrete).",
    payments: "Formas de pagamento; somam o valor da nota.",
  },
  downloadNfeIssuanceArtifact: {
    artifactId: "ID do XML, listado em `artifacts` da emissão de NF-e.",
  },
  cancelNfeIssuance: {
    justification: "Justificativa do cancelamento (xJust), de 15 a 255 caracteres.",
  },
  voidNfeIssuance: {
    justification: "Justificativa da inutilização (xJust), de 15 a 255 caracteres.",
  },
};

/**
 * Resource groups of the contract (#661), in the order the docs site and client generators show
 * them. An operation joins the group of the first segment of its path after `/v1`; a segment no
 * group lists leaves the operation without a tag, and the generation stops.
 */
export const operationTags: { name: string; description: string; segments: string[] }[] = [
  {
    name: "Documentos",
    description:
      "Documentos fiscais normalizados, com itens, eventos, versões, XML original e DANFE.",
    segments: ["documents", "document-artifacts"],
  },
  {
    name: "Importação",
    description: "Envio de XML de documentos fiscais, do ticket de envio ao documento importado.",
    segments: ["imports", "import-upload"],
  },
  {
    name: "Operações",
    description: "Trabalho assíncrono aceito pela API: estado, pausa e nova tentativa.",
    segments: ["operations"],
  },
  {
    name: "Emissão NFS-e",
    description: "Emissão e cancelamento de NFS-e, a prontidão da empresa e os arquivos da nota.",
    segments: ["issuances", "issuance-readiness"],
  },
  {
    name: "Emissão NF-e",
    description:
      "Emissão de NF-e modelo 55 no sandbox, simulada ou na homologação da SEFAZ, e os XML da nota (NFe assinado e nfeProc).",
    segments: ["nfe-issuances"],
  },
  {
    name: "Webhooks",
    description: "Destinos que recebem os eventos e o histórico de entregas.",
    segments: ["webhook-endpoints", "webhook-deliveries"],
  },
  {
    name: "Exportação",
    description: "Exportação de documentos em lote, em partes baixadas por ticket.",
    segments: ["exports", "export-parts", "export-download"],
  },
  {
    name: "Captura",
    description:
      "Captura da distribuição de documentos, por empresa: NF-e com controle, estado e recuperação pela chave; NFS-e do Ambiente Nacional com controle e estado; CT-e com controle e estado, só no sandbox.",
    segments: ["connections"],
  },
  {
    name: "Empresas",
    description: "Empresas que a chave alcança pela concessão do projeto.",
    segments: ["companies"],
  },
  {
    name: "Consultas",
    description:
      "Cadastro de CNPJ e tabelas de referência fiscal: municípios, NCM, CFOP e IBS/CBS.",
    segments: ["registry", "references"],
  },
  {
    name: "Capacidades",
    description:
      "Modelos e capacidades que o ambiente da chave atende para ao menos uma das suas empresas.",
    segments: ["capabilities"],
  },
];
