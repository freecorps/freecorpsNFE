// SPDX-License-Identifier: MIT
// Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA
// Gerado por `bun run contracts:generate` (scripts/lib/sdk-resources.mjs). Não edite.
import type { RequestOf, ResponseOf, RouteName } from "../../contracts/src/external.js";
import type { CallOptions } from "./index.js";

/** Query and body of a route in one object; the SDK splits them again by the query names. */
type Params<K extends RouteName> = Flat<
  Fields<RequestOf<K>["query"]> & Fields<RequestOf<K>["body"]>
>;
/** Drops the `Record<string, never>` of an empty query or body. */
type Fields<T> = { [P in keyof T as string extends P ? never : P]: T[P] };
type Flat<T> = { [P in keyof T]: T[P] };
/** Binary downloads take only a signal: they never retry and send no idempotency key. */
type TransferOptions = Pick<CallOptions, "signal">;

export interface CapabilitiesResource {
  /** `GET /v1/capabilities` · `getCapabilities` · retry read */
  readonly get: (options?: CallOptions) => Promise<ResponseOf<"getCapabilities">>;
}
export interface CompaniesResource {
  /** `GET /v1/companies` · `listCompanies` · retry read */
  readonly list: (
    params?: Params<"listCompanies">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listCompanies">>;
  /** `GET /v1/companies/{companyId}` · `getCompany` · retry read */
  readonly get: (
    companyId: string,
    params?: Params<"getCompany">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getCompany">>;
}
export interface ConnectionsResource {
  /** `POST /v1/connections/nfe` · `controlCapture` · retry never */
  readonly controlCapture: (
    params: Params<"controlCapture">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"controlCapture">>;
  /** `GET /v1/connections/nfe` · `getCapture` · retry read */
  readonly getCapture: (
    params: Params<"getCapture">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getCapture">>;
  /** `POST /v1/connections/nfe/recover` · `recoverCapture` · retry idempotent */
  readonly recoverCapture: (
    params: Params<"recoverCapture">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"recoverCapture">>;
  /** `POST /v1/connections/cte` · `controlCteCapture` · retry never */
  readonly controlCteCapture: (
    params: Params<"controlCteCapture">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"controlCteCapture">>;
  /** `GET /v1/connections/cte` · `getCteCapture` · retry read */
  readonly getCteCapture: (
    params: Params<"getCteCapture">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getCteCapture">>;
  /** `POST /v1/connections/nfse` · `controlNfseCapture` · retry never */
  readonly controlNfseCapture: (
    params: Params<"controlNfseCapture">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"controlNfseCapture">>;
  /** `GET /v1/connections/nfse` · `getNfseCapture` · retry read */
  readonly getNfseCapture: (
    params: Params<"getNfseCapture">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getNfseCapture">>;
}
export interface DocumentsResource {
  /** `GET /v1/documents` · `listDocuments` · retry read */
  readonly list: (
    params: Params<"listDocuments">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listDocuments">>;
  /** `GET /v1/documents/{documentId}` · `getDocument` · retry read */
  readonly get: (
    documentId: string,
    params: Params<"getDocument">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getDocument">>;
  /** `GET /v1/documents/{documentId}/json` · `documentJson` · retry read */
  readonly json: (
    documentId: string,
    params: Params<"documentJson">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"documentJson">>;
  /** `GET /v1/documents/{documentId}/items` · `documentItems` · retry read */
  readonly items: (
    documentId: string,
    params: Params<"documentItems">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"documentItems">>;
  /** `GET /v1/documents/{documentId}/events` · `documentEvents` · retry read */
  readonly events: (
    documentId: string,
    params: Params<"documentEvents">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"documentEvents">>;
  /** `GET /v1/documents/{documentId}/versions` · `documentVersions` · retry read */
  readonly versions: (
    documentId: string,
    params: Params<"documentVersions">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"documentVersions">>;
  /** `GET /v1/documents/{documentId}/files` · `documentFiles` · retry read */
  readonly files: (
    documentId: string,
    params: Params<"documentFiles">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"documentFiles">>;
  /** `GET /v1/document-artifacts` · `listArtifacts` · retry read */
  readonly listArtifacts: (
    params: Params<"listArtifacts">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listArtifacts">>;
  /** `POST /v1/documents/{documentId}/reprocess` · `reprocessDocument` · retry idempotent */
  readonly reprocess: (
    documentId: string,
    params: Params<"reprocessDocument">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"reprocessDocument">>;
  /** `GET /v1/document-artifacts/{artifactId}/original` · `downloadOriginal` · retry never */
  readonly downloadOriginal: (
    artifactId: string,
    params: { companyId: string },
    options?: TransferOptions,
  ) => Promise<Uint8Array>;
  /** `GET /v1/documents/{documentId}/danfe` · `downloadDanfe` · retry never */
  readonly downloadDanfe: (
    documentId: string,
    params: { companyId: string },
    options?: TransferOptions,
  ) => Promise<Uint8Array>;
}
export interface ExportsResource {
  /** `POST /v1/exports` · `createExport` · retry idempotent */
  readonly create: (
    params: Params<"createExport">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"createExport">>;
  /** `GET /v1/exports/{exportId}` · `getExport` · retry read */
  readonly get: (exportId: string, options?: CallOptions) => Promise<ResponseOf<"getExport">>;
  /** `GET /v1/exports/{exportId}/parts` · `exportParts` · retry read */
  readonly parts: (
    exportId: string,
    params?: Params<"exportParts">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"exportParts">>;
  /** `POST /v1/exports/{exportId}/revoke` · `revokeExport` · retry never */
  readonly revoke: (exportId: string, options?: CallOptions) => Promise<ResponseOf<"revokeExport">>;
  /** `POST /v1/export-parts/{partId}/ticket` · `exportTicket` · retry never */
  readonly ticket: (partId: string, options?: CallOptions) => Promise<ResponseOf<"exportTicket">>;
}
export interface ImportsResource {
  /** `POST /v1/imports` · `reserveImport` · retry idempotent */
  readonly reserve: (
    params: Params<"reserveImport">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"reserveImport">>;
  /** `GET /v1/imports/{importId}` · `getImport` · retry read */
  readonly get: (importId: string, options?: CallOptions) => Promise<ResponseOf<"getImport">>;
  /** `POST /v1/imports/{importId}/files/{fileId}/upload` · `createUpload` · retry never */
  readonly createUpload: (
    importId: string,
    fileId: string,
    options?: CallOptions,
  ) => Promise<ResponseOf<"createUpload">>;
  /** `POST /v1/imports/{importId}/files/{fileId}/confirm` · `confirmImport` · retry never */
  readonly confirm: (
    importId: string,
    fileId: string,
    options?: CallOptions,
  ) => Promise<ResponseOf<"confirmImport">>;
  /** `POST /v1/imports/{importId}/files/{fileId}/reprocess` · `reprocessImport` · retry idempotent */
  readonly reprocess: (
    importId: string,
    fileId: string,
    options?: CallOptions,
  ) => Promise<ResponseOf<"reprocessImport">>;
  /** `GET /v1/imports/{importId}/files/{fileId}/history` · `importHistory` · retry read */
  readonly history: (
    importId: string,
    fileId: string,
    options?: CallOptions,
  ) => Promise<ResponseOf<"importHistory">>;
}
export interface IssuancesResource {
  /** `POST /v1/issuances` · `createIssuance` · retry idempotent */
  readonly create: (
    params: Params<"createIssuance">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"createIssuance">>;
  /** `GET /v1/issuances` · `listIssuances` · retry read */
  readonly list: (
    params: Params<"listIssuances">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listIssuances">>;
  /** `GET /v1/issuances/{issuanceId}` · `getIssuance` · retry read */
  readonly get: (
    issuanceId: string,
    params: Params<"getIssuance">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getIssuance">>;
  /** `GET /v1/issuance-readiness` · `getIssuanceReadiness` · retry read */
  readonly getReadiness: (
    params: Params<"getIssuanceReadiness">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getIssuanceReadiness">>;
  /** `POST /v1/issuances/{issuanceId}/cancellation` · `cancelIssuance` · retry idempotent */
  readonly cancel: (
    issuanceId: string,
    params: Params<"cancelIssuance">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"cancelIssuance">>;
  /** `GET /v1/issuances/{issuanceId}/artifacts/{artifactId}` · `downloadIssuanceArtifact` · retry never */
  readonly downloadArtifact: (
    issuanceId: string,
    artifactId: string,
    params: { companyId: string },
    options?: TransferOptions,
  ) => Promise<Uint8Array>;
}
export interface NfesResource {
  /** `POST /v1/nfe-issuances/{issuanceId}/cancellation` · `cancelNfeIssuance` · retry idempotent */
  readonly cancelIssuance: (
    issuanceId: string,
    params: Params<"cancelNfeIssuance">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"cancelNfeIssuance">>;
  /** `POST /v1/nfe-issuances/{issuanceId}/voiding` · `voidNfeIssuance` · retry idempotent */
  readonly voidIssuance: (
    issuanceId: string,
    params: Params<"voidNfeIssuance">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"voidNfeIssuance">>;
  /** `POST /v1/nfe-issuances` · `createNfeIssuance` · retry idempotent */
  readonly createIssuance: (
    params: Params<"createNfeIssuance">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"createNfeIssuance">>;
  /** `GET /v1/nfe-issuances` · `listNfeIssuances` · retry read */
  readonly listIssuances: (
    params: Params<"listNfeIssuances">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listNfeIssuances">>;
  /** `GET /v1/nfe-issuances/{issuanceId}` · `getNfeIssuance` · retry read */
  readonly getIssuance: (
    issuanceId: string,
    params: Params<"getNfeIssuance">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getNfeIssuance">>;
  /** `GET /v1/nfe-issuances/{issuanceId}/artifacts/{artifactId}` · `downloadNfeIssuanceArtifact` · retry never */
  readonly downloadIssuanceArtifact: (
    issuanceId: string,
    artifactId: string,
    params: { companyId: string },
    options?: TransferOptions,
  ) => Promise<Uint8Array>;
}
export interface OperationsResource {
  /** `GET /v1/operations/{operationId}` · `getOperation` · retry read */
  readonly get: (operationId: string, options?: CallOptions) => Promise<ResponseOf<"getOperation">>;
  /** `POST /v1/operations/{operationId}/pause` · `pauseOperation` · retry never */
  readonly pause: (
    operationId: string,
    params: Params<"pauseOperation">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"pauseOperation">>;
  /** `POST /v1/operations/{operationId}/retry` · `retryOperation` · retry never */
  readonly retry: (
    operationId: string,
    params: Params<"retryOperation">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"retryOperation">>;
}
export interface ReferencesResource {
  /** `GET /v1/references/municipalities` · `listMunicipalities` · retry read */
  readonly listMunicipalities: (
    params: Params<"listMunicipalities">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listMunicipalities">>;
  /** `GET /v1/references/municipalities/{code}` · `getMunicipality` · retry read */
  readonly getMunicipality: (
    code: string,
    params: Params<"getMunicipality">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getMunicipality">>;
  /** `GET /v1/references/ncm` · `listNcm` · retry read */
  readonly listNcm: (
    params: Params<"listNcm">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listNcm">>;
  /** `GET /v1/references/ncm/{code}` · `getNcm` · retry read */
  readonly getNcm: (
    code: string,
    params: Params<"getNcm">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getNcm">>;
  /** `GET /v1/references/cfop` · `listCfop` · retry read */
  readonly listCfop: (
    params: Params<"listCfop">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listCfop">>;
  /** `GET /v1/references/cfop/{code}` · `getCfop` · retry read */
  readonly getCfop: (
    code: string,
    params: Params<"getCfop">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getCfop">>;
  /** `GET /v1/references/cst-ibs-cbs` · `listCstIbsCbs` · retry read */
  readonly listCstIbsCbs: (
    params: Params<"listCstIbsCbs">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listCstIbsCbs">>;
  /** `GET /v1/references/cst-ibs-cbs/{code}` · `getCstIbsCbs` · retry read */
  readonly getCstIbsCbs: (
    code: string,
    params: Params<"getCstIbsCbs">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getCstIbsCbs">>;
  /** `GET /v1/references/cst-ibs-cbs/{code}/classifications` · `listCstIbsCbsClassifications` · retry read */
  readonly listCstIbsCbsClassifications: (
    code: string,
    params: Params<"listCstIbsCbsClassifications">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listCstIbsCbsClassifications">>;
  /** `GET /v1/references/cclasstrib` · `listCClassTrib` · retry read */
  readonly listCClassTrib: (
    params: Params<"listCClassTrib">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listCClassTrib">>;
  /** `GET /v1/references/cclasstrib/{code}` · `getCClassTrib` · retry read */
  readonly getCClassTrib: (
    code: string,
    params: Params<"getCClassTrib">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getCClassTrib">>;
  /** `GET /v1/references/ccredpres` · `listCCredPres` · retry read */
  readonly listCCredPres: (
    params: Params<"listCCredPres">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listCCredPres">>;
  /** `GET /v1/references/ccredpres/{code}` · `getCCredPres` · retry read */
  readonly getCCredPres: (
    code: string,
    params: Params<"getCCredPres">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getCCredPres">>;
}
export interface RegistryResource {
  /** `GET /v1/registry/cnpj/{cnpj}` · `getRegistry` · retry read */
  readonly get: (
    cnpj: string,
    params: Params<"getRegistry">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getRegistry">>;
  /** `POST /v1/registry/cnpj/{cnpj}/refresh` · `refreshRegistry` · retry idempotent */
  readonly refresh: (
    cnpj: string,
    params: Params<"refreshRegistry">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"refreshRegistry">>;
}
export interface WebhooksResource {
  /** `GET /v1/webhook-endpoints` · `listWebhookEndpoints` · retry read */
  readonly listEndpoints: (
    params: Params<"listWebhookEndpoints">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listWebhookEndpoints">>;
  /** `POST /v1/webhook-endpoints` · `createWebhookEndpoint` · retry with-key */
  readonly createEndpoint: (
    params: Params<"createWebhookEndpoint">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"createWebhookEndpoint">>;
  /** `GET /v1/webhook-endpoints/{endpointId}` · `getWebhookEndpoint` · retry read */
  readonly getEndpoint: (
    endpointId: string,
    options?: CallOptions,
  ) => Promise<ResponseOf<"getWebhookEndpoint">>;
  /** `PATCH /v1/webhook-endpoints/{endpointId}` · `editWebhookEndpoint` · retry never */
  readonly editEndpoint: (
    endpointId: string,
    params: Params<"editWebhookEndpoint">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"editWebhookEndpoint">>;
  /** `POST /v1/webhook-endpoints/{endpointId}/rotate-secret` · `rotateWebhookSecret` · retry never */
  readonly rotateSecret: (
    endpointId: string,
    params: Params<"rotateWebhookSecret">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"rotateWebhookSecret">>;
  /** `POST /v1/webhook-endpoints/{endpointId}/delete` · `deleteWebhookEndpoint` · retry never */
  readonly deleteEndpoint: (
    endpointId: string,
    params: Params<"deleteWebhookEndpoint">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"deleteWebhookEndpoint">>;
  /** `POST /v1/webhook-endpoints/{endpointId}/test` · `testWebhookEndpoint` · retry idempotent */
  readonly testEndpoint: (
    endpointId: string,
    options?: CallOptions,
  ) => Promise<ResponseOf<"testWebhookEndpoint">>;
  /** `GET /v1/webhook-deliveries` · `listWebhookDeliveries` · retry read */
  readonly listDeliveries: (
    params: Params<"listWebhookDeliveries">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"listWebhookDeliveries">>;
  /** `POST /v1/webhook-deliveries/{deliveryId}/retry` · `retryWebhookDelivery` · retry idempotent */
  readonly retryDelivery: (
    deliveryId: string,
    params: Params<"retryWebhookDelivery">,
    options?: CallOptions,
  ) => Promise<ResponseOf<"retryWebhookDelivery">>;
}

/** The resources of `FreecorpsClient`. */
export interface Resources {
  readonly capabilities: CapabilitiesResource;
  readonly companies: CompaniesResource;
  readonly connections: ConnectionsResource;
  readonly documents: DocumentsResource;
  readonly exports: ExportsResource;
  readonly imports: ImportsResource;
  readonly issuances: IssuancesResource;
  readonly nfes: NfesResource;
  readonly operations: OperationsResource;
  readonly references: ReferencesResource;
  readonly registry: RegistryResource;
  readonly webhooks: WebhooksResource;
}

/**
 * How each method calls the client: the operation, its path parameters in argument order,
 * its query names (every other field goes to the body) and whether it takes a params object.
 * A transfer delegates to the client method of the same name.
 */
export const resourceOperations = {
  capabilities: {
    get: { operation: "getCapabilities", path: [], query: [], params: false, transfer: false },
  },
  companies: {
    list: {
      operation: "listCompanies",
      path: [],
      query: ["cursor", "limit"],
      params: true,
      transfer: false,
    },
    get: {
      operation: "getCompany",
      path: ["companyId"],
      query: ["cursor", "limit"],
      params: true,
      transfer: false,
    },
  },
  connections: {
    controlCapture: {
      operation: "controlCapture",
      path: [],
      query: [],
      params: true,
      transfer: false,
    },
    getCapture: {
      operation: "getCapture",
      path: [],
      query: ["companyId"],
      params: true,
      transfer: false,
    },
    recoverCapture: {
      operation: "recoverCapture",
      path: [],
      query: [],
      params: true,
      transfer: false,
    },
    controlCteCapture: {
      operation: "controlCteCapture",
      path: [],
      query: [],
      params: true,
      transfer: false,
    },
    getCteCapture: {
      operation: "getCteCapture",
      path: [],
      query: ["companyId"],
      params: true,
      transfer: false,
    },
    controlNfseCapture: {
      operation: "controlNfseCapture",
      path: [],
      query: [],
      params: true,
      transfer: false,
    },
    getNfseCapture: {
      operation: "getNfseCapture",
      path: [],
      query: ["companyId"],
      params: true,
      transfer: false,
    },
  },
  documents: {
    list: {
      operation: "listDocuments",
      path: [],
      query: ["companyId", "cursor", "limit", "status", "source", "from", "to", "key"],
      params: true,
      transfer: false,
    },
    get: {
      operation: "getDocument",
      path: ["documentId"],
      query: ["companyId", "versionId"],
      params: true,
      transfer: false,
    },
    json: {
      operation: "documentJson",
      path: ["documentId"],
      query: ["companyId", "versionId"],
      params: true,
      transfer: false,
    },
    items: {
      operation: "documentItems",
      path: ["documentId"],
      query: ["companyId", "cursor", "limit", "versionId"],
      params: true,
      transfer: false,
    },
    events: {
      operation: "documentEvents",
      path: ["documentId"],
      query: ["companyId", "cursor", "limit", "kind"],
      params: true,
      transfer: false,
    },
    versions: {
      operation: "documentVersions",
      path: ["documentId"],
      query: ["companyId", "cursor", "limit"],
      params: true,
      transfer: false,
    },
    files: {
      operation: "documentFiles",
      path: ["documentId"],
      query: ["companyId", "cursor", "limit"],
      params: true,
      transfer: false,
    },
    listArtifacts: {
      operation: "listArtifacts",
      path: [],
      query: ["companyId", "cursor", "limit"],
      params: true,
      transfer: false,
    },
    reprocess: {
      operation: "reprocessDocument",
      path: ["documentId"],
      query: ["companyId"],
      params: true,
      transfer: false,
    },
    downloadOriginal: {
      operation: "downloadOriginal",
      path: ["artifactId"],
      query: ["companyId"],
      params: true,
      transfer: true,
    },
    downloadDanfe: {
      operation: "downloadDanfe",
      path: ["documentId"],
      query: ["companyId"],
      params: true,
      transfer: true,
    },
  },
  exports: {
    create: { operation: "createExport", path: [], query: [], params: true, transfer: false },
    get: { operation: "getExport", path: ["exportId"], query: [], params: false, transfer: false },
    parts: {
      operation: "exportParts",
      path: ["exportId"],
      query: ["cursor", "limit"],
      params: true,
      transfer: false,
    },
    revoke: {
      operation: "revokeExport",
      path: ["exportId"],
      query: [],
      params: false,
      transfer: false,
    },
    ticket: {
      operation: "exportTicket",
      path: ["partId"],
      query: [],
      params: false,
      transfer: false,
    },
  },
  imports: {
    reserve: { operation: "reserveImport", path: [], query: [], params: true, transfer: false },
    get: { operation: "getImport", path: ["importId"], query: [], params: false, transfer: false },
    createUpload: {
      operation: "createUpload",
      path: ["importId", "fileId"],
      query: [],
      params: false,
      transfer: false,
    },
    confirm: {
      operation: "confirmImport",
      path: ["importId", "fileId"],
      query: [],
      params: false,
      transfer: false,
    },
    reprocess: {
      operation: "reprocessImport",
      path: ["importId", "fileId"],
      query: [],
      params: false,
      transfer: false,
    },
    history: {
      operation: "importHistory",
      path: ["importId", "fileId"],
      query: [],
      params: false,
      transfer: false,
    },
  },
  issuances: {
    create: { operation: "createIssuance", path: [], query: [], params: true, transfer: false },
    list: {
      operation: "listIssuances",
      path: [],
      query: ["companyId", "cursor", "limit", "state"],
      params: true,
      transfer: false,
    },
    get: {
      operation: "getIssuance",
      path: ["issuanceId"],
      query: ["companyId"],
      params: true,
      transfer: false,
    },
    getReadiness: {
      operation: "getIssuanceReadiness",
      path: [],
      query: ["companyId"],
      params: true,
      transfer: false,
    },
    cancel: {
      operation: "cancelIssuance",
      path: ["issuanceId"],
      query: [],
      params: true,
      transfer: false,
    },
    downloadArtifact: {
      operation: "downloadIssuanceArtifact",
      path: ["issuanceId", "artifactId"],
      query: ["companyId"],
      params: true,
      transfer: true,
    },
  },
  nfes: {
    cancelIssuance: {
      operation: "cancelNfeIssuance",
      path: ["issuanceId"],
      query: [],
      params: true,
      transfer: false,
    },
    voidIssuance: {
      operation: "voidNfeIssuance",
      path: ["issuanceId"],
      query: [],
      params: true,
      transfer: false,
    },
    createIssuance: {
      operation: "createNfeIssuance",
      path: [],
      query: [],
      params: true,
      transfer: false,
    },
    listIssuances: {
      operation: "listNfeIssuances",
      path: [],
      query: ["companyId", "cursor", "limit", "state"],
      params: true,
      transfer: false,
    },
    getIssuance: {
      operation: "getNfeIssuance",
      path: ["issuanceId"],
      query: ["companyId"],
      params: true,
      transfer: false,
    },
    downloadIssuanceArtifact: {
      operation: "downloadNfeIssuanceArtifact",
      path: ["issuanceId", "artifactId"],
      query: ["companyId"],
      params: true,
      transfer: true,
    },
  },
  operations: {
    get: {
      operation: "getOperation",
      path: ["operationId"],
      query: [],
      params: false,
      transfer: false,
    },
    pause: {
      operation: "pauseOperation",
      path: ["operationId"],
      query: [],
      params: true,
      transfer: false,
    },
    retry: {
      operation: "retryOperation",
      path: ["operationId"],
      query: [],
      params: true,
      transfer: false,
    },
  },
  references: {
    listMunicipalities: {
      operation: "listMunicipalities",
      path: [],
      query: ["companyId", "cursor", "limit", "q", "date", "version"],
      params: true,
      transfer: false,
    },
    getMunicipality: {
      operation: "getMunicipality",
      path: ["code"],
      query: ["companyId", "date", "version"],
      params: true,
      transfer: false,
    },
    listNcm: {
      operation: "listNcm",
      path: [],
      query: ["companyId", "cursor", "limit", "q", "date", "version"],
      params: true,
      transfer: false,
    },
    getNcm: {
      operation: "getNcm",
      path: ["code"],
      query: ["companyId", "date", "version"],
      params: true,
      transfer: false,
    },
    listCfop: {
      operation: "listCfop",
      path: [],
      query: ["companyId", "cursor", "limit", "q", "date", "version"],
      params: true,
      transfer: false,
    },
    getCfop: {
      operation: "getCfop",
      path: ["code"],
      query: ["companyId", "date", "version"],
      params: true,
      transfer: false,
    },
    listCstIbsCbs: {
      operation: "listCstIbsCbs",
      path: [],
      query: ["companyId", "cursor", "limit", "q", "date", "version"],
      params: true,
      transfer: false,
    },
    getCstIbsCbs: {
      operation: "getCstIbsCbs",
      path: ["code"],
      query: ["companyId", "date", "version"],
      params: true,
      transfer: false,
    },
    listCstIbsCbsClassifications: {
      operation: "listCstIbsCbsClassifications",
      path: ["code"],
      query: ["companyId", "cursor", "limit", "date", "version"],
      params: true,
      transfer: false,
    },
    listCClassTrib: {
      operation: "listCClassTrib",
      path: [],
      query: ["companyId", "cursor", "limit", "q", "date", "version"],
      params: true,
      transfer: false,
    },
    getCClassTrib: {
      operation: "getCClassTrib",
      path: ["code"],
      query: ["companyId", "date", "version"],
      params: true,
      transfer: false,
    },
    listCCredPres: {
      operation: "listCCredPres",
      path: [],
      query: ["companyId", "cursor", "limit", "q", "date", "version"],
      params: true,
      transfer: false,
    },
    getCCredPres: {
      operation: "getCCredPres",
      path: ["code"],
      query: ["companyId", "date", "version"],
      params: true,
      transfer: false,
    },
  },
  registry: {
    get: {
      operation: "getRegistry",
      path: ["cnpj"],
      query: ["companyId"],
      params: true,
      transfer: false,
    },
    refresh: {
      operation: "refreshRegistry",
      path: ["cnpj"],
      query: [],
      params: true,
      transfer: false,
    },
  },
  webhooks: {
    listEndpoints: {
      operation: "listWebhookEndpoints",
      path: [],
      query: ["companyId"],
      params: true,
      transfer: false,
    },
    createEndpoint: {
      operation: "createWebhookEndpoint",
      path: [],
      query: [],
      params: true,
      transfer: false,
    },
    getEndpoint: {
      operation: "getWebhookEndpoint",
      path: ["endpointId"],
      query: [],
      params: false,
      transfer: false,
    },
    editEndpoint: {
      operation: "editWebhookEndpoint",
      path: ["endpointId"],
      query: [],
      params: true,
      transfer: false,
    },
    rotateSecret: {
      operation: "rotateWebhookSecret",
      path: ["endpointId"],
      query: [],
      params: true,
      transfer: false,
    },
    deleteEndpoint: {
      operation: "deleteWebhookEndpoint",
      path: ["endpointId"],
      query: [],
      params: true,
      transfer: false,
    },
    testEndpoint: {
      operation: "testWebhookEndpoint",
      path: ["endpointId"],
      query: [],
      params: false,
      transfer: false,
    },
    listDeliveries: {
      operation: "listWebhookDeliveries",
      path: [],
      query: ["endpointId", "cursor", "limit"],
      params: true,
      transfer: false,
    },
    retryDelivery: {
      operation: "retryWebhookDelivery",
      path: ["deliveryId"],
      query: [],
      params: true,
      transfer: false,
    },
  },
} as const;

/**
 * Where each paginated list keeps its page and the next cursor (#661), read from the contract:
 * `page` is `data.page` with `data.nextCursor`; `top-level`, `data` as the list with `nextCursor`
 * beside it; `items`, `data.items` with `data.nextCursor`. `client.paginate` follows the cursor
 * by it. Lists without a cursor are not here.
 */
export const paginatedRoutes = {
  exportParts: "page",
  listMunicipalities: "page",
  listNcm: "page",
  listCfop: "page",
  listCstIbsCbs: "page",
  listCstIbsCbsClassifications: "page",
  listCClassTrib: "page",
  listCCredPres: "page",
  listCompanies: "top-level",
  listDocuments: "page",
  documentItems: "page",
  documentEvents: "page",
  documentVersions: "page",
  documentFiles: "page",
  listArtifacts: "page",
  listIssuances: "page",
  listNfeIssuances: "page",
  listWebhookDeliveries: "items",
} as const;
