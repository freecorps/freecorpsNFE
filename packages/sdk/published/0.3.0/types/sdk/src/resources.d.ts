import type { RequestOf, ResponseOf, RouteName } from "../../contracts/src/external.js";
import type { CallOptions } from "./index.js";
/** Query and body of a route in one object; the SDK splits them again by the query names. */
type Params<K extends RouteName> = Flat<Fields<RequestOf<K>["query"]> & Fields<RequestOf<K>["body"]>>;
/** Drops the `Record<string, never>` of an empty query or body. */
type Fields<T> = {
    [P in keyof T as string extends P ? never : P]: T[P];
};
type Flat<T> = {
    [P in keyof T]: T[P];
};
/** Binary downloads take only a signal: they never retry and send no idempotency key. */
type TransferOptions = Pick<CallOptions, "signal">;
export interface CapabilitiesResource {
    /** `GET /v1/capabilities` · `getCapabilities` · retry read */
    readonly get: (options?: CallOptions) => Promise<ResponseOf<"getCapabilities">>;
}
export interface CompaniesResource {
    /** `GET /v1/companies` · `listCompanies` · retry read */
    readonly list: (params?: Params<"listCompanies">, options?: CallOptions) => Promise<ResponseOf<"listCompanies">>;
    /** `GET /v1/companies/{companyId}` · `getCompany` · retry read */
    readonly get: (companyId: string, params?: Params<"getCompany">, options?: CallOptions) => Promise<ResponseOf<"getCompany">>;
}
export interface ConnectionsResource {
    /** `POST /v1/connections/nfe` · `controlCapture` · retry never */
    readonly controlCapture: (params: Params<"controlCapture">, options?: CallOptions) => Promise<ResponseOf<"controlCapture">>;
    /** `GET /v1/connections/nfe` · `getCapture` · retry read */
    readonly getCapture: (params: Params<"getCapture">, options?: CallOptions) => Promise<ResponseOf<"getCapture">>;
    /** `POST /v1/connections/nfe/recover` · `recoverCapture` · retry idempotent */
    readonly recoverCapture: (params: Params<"recoverCapture">, options?: CallOptions) => Promise<ResponseOf<"recoverCapture">>;
}
export interface DocumentsResource {
    /** `GET /v1/documents` · `listDocuments` · retry read */
    readonly list: (params: Params<"listDocuments">, options?: CallOptions) => Promise<ResponseOf<"listDocuments">>;
    /** `GET /v1/documents/{documentId}` · `getDocument` · retry read */
    readonly get: (documentId: string, params: Params<"getDocument">, options?: CallOptions) => Promise<ResponseOf<"getDocument">>;
    /** `GET /v1/documents/{documentId}/json` · `documentJson` · retry read */
    readonly json: (documentId: string, params: Params<"documentJson">, options?: CallOptions) => Promise<ResponseOf<"documentJson">>;
    /** `GET /v1/documents/{documentId}/items` · `documentItems` · retry read */
    readonly items: (documentId: string, params: Params<"documentItems">, options?: CallOptions) => Promise<ResponseOf<"documentItems">>;
    /** `GET /v1/documents/{documentId}/events` · `documentEvents` · retry read */
    readonly events: (documentId: string, params: Params<"documentEvents">, options?: CallOptions) => Promise<ResponseOf<"documentEvents">>;
    /** `GET /v1/documents/{documentId}/versions` · `documentVersions` · retry read */
    readonly versions: (documentId: string, params: Params<"documentVersions">, options?: CallOptions) => Promise<ResponseOf<"documentVersions">>;
    /** `GET /v1/documents/{documentId}/files` · `documentFiles` · retry read */
    readonly files: (documentId: string, params: Params<"documentFiles">, options?: CallOptions) => Promise<ResponseOf<"documentFiles">>;
    /** `GET /v1/document-artifacts` · `listArtifacts` · retry read */
    readonly listArtifacts: (params: Params<"listArtifacts">, options?: CallOptions) => Promise<ResponseOf<"listArtifacts">>;
    /** `POST /v1/documents/{documentId}/reprocess` · `reprocessDocument` · retry idempotent */
    readonly reprocess: (documentId: string, params: Params<"reprocessDocument">, options?: CallOptions) => Promise<ResponseOf<"reprocessDocument">>;
    /** `GET /v1/document-artifacts/{artifactId}/original` · `downloadOriginal` · retry never */
    readonly downloadOriginal: (artifactId: string, params: {
        companyId: string;
    }, options?: TransferOptions) => Promise<Uint8Array>;
    /** `GET /v1/documents/{documentId}/danfe` · `downloadDanfe` · retry never */
    readonly downloadDanfe: (documentId: string, params: {
        companyId: string;
    }, options?: TransferOptions) => Promise<Uint8Array>;
}
export interface ExportsResource {
    /** `POST /v1/exports` · `createExport` · retry idempotent */
    readonly create: (params: Params<"createExport">, options?: CallOptions) => Promise<ResponseOf<"createExport">>;
    /** `GET /v1/exports/{exportId}` · `getExport` · retry read */
    readonly get: (exportId: string, options?: CallOptions) => Promise<ResponseOf<"getExport">>;
    /** `GET /v1/exports/{exportId}/parts` · `exportParts` · retry read */
    readonly parts: (exportId: string, params?: Params<"exportParts">, options?: CallOptions) => Promise<ResponseOf<"exportParts">>;
    /** `POST /v1/exports/{exportId}/revoke` · `revokeExport` · retry never */
    readonly revoke: (exportId: string, options?: CallOptions) => Promise<ResponseOf<"revokeExport">>;
    /** `POST /v1/export-parts/{partId}/ticket` · `exportTicket` · retry never */
    readonly ticket: (partId: string, options?: CallOptions) => Promise<ResponseOf<"exportTicket">>;
}
export interface ImportsResource {
    /** `POST /v1/imports` · `reserveImport` · retry idempotent */
    readonly reserve: (params: Params<"reserveImport">, options?: CallOptions) => Promise<ResponseOf<"reserveImport">>;
    /** `GET /v1/imports/{importId}` · `getImport` · retry read */
    readonly get: (importId: string, options?: CallOptions) => Promise<ResponseOf<"getImport">>;
    /** `POST /v1/imports/{importId}/files/{fileId}/upload` · `createUpload` · retry never */
    readonly createUpload: (importId: string, fileId: string, options?: CallOptions) => Promise<ResponseOf<"createUpload">>;
    /** `POST /v1/imports/{importId}/files/{fileId}/confirm` · `confirmImport` · retry never */
    readonly confirm: (importId: string, fileId: string, options?: CallOptions) => Promise<ResponseOf<"confirmImport">>;
    /** `POST /v1/imports/{importId}/files/{fileId}/reprocess` · `reprocessImport` · retry idempotent */
    readonly reprocess: (importId: string, fileId: string, options?: CallOptions) => Promise<ResponseOf<"reprocessImport">>;
    /** `GET /v1/imports/{importId}/files/{fileId}/history` · `importHistory` · retry read */
    readonly history: (importId: string, fileId: string, options?: CallOptions) => Promise<ResponseOf<"importHistory">>;
}
export interface IssuancesResource {
    /** `POST /v1/issuances` · `createIssuance` · retry idempotent */
    readonly create: (params: Params<"createIssuance">, options?: CallOptions) => Promise<ResponseOf<"createIssuance">>;
    /** `GET /v1/issuances` · `listIssuances` · retry read */
    readonly list: (params: Params<"listIssuances">, options?: CallOptions) => Promise<ResponseOf<"listIssuances">>;
    /** `GET /v1/issuances/{issuanceId}` · `getIssuance` · retry read */
    readonly get: (issuanceId: string, params: Params<"getIssuance">, options?: CallOptions) => Promise<ResponseOf<"getIssuance">>;
    /** `POST /v1/issuances/{issuanceId}/cancellation` · `cancelIssuance` · retry idempotent */
    readonly cancel: (issuanceId: string, params: Params<"cancelIssuance">, options?: CallOptions) => Promise<ResponseOf<"cancelIssuance">>;
    /** `GET /v1/issuances/{issuanceId}/artifacts/{artifactId}` · `downloadIssuanceArtifact` · retry never */
    readonly downloadArtifact: (issuanceId: string, artifactId: string, params: {
        companyId: string;
    }, options?: TransferOptions) => Promise<Uint8Array>;
}
export interface OperationsResource {
    /** `GET /v1/operations/{operationId}` · `getOperation` · retry read */
    readonly get: (operationId: string, options?: CallOptions) => Promise<ResponseOf<"getOperation">>;
    /** `POST /v1/operations/{operationId}/pause` · `pauseOperation` · retry never */
    readonly pause: (operationId: string, params: Params<"pauseOperation">, options?: CallOptions) => Promise<ResponseOf<"pauseOperation">>;
    /** `POST /v1/operations/{operationId}/retry` · `retryOperation` · retry never */
    readonly retry: (operationId: string, params: Params<"retryOperation">, options?: CallOptions) => Promise<ResponseOf<"retryOperation">>;
}
export interface ReferencesResource {
    /** `GET /v1/references/municipalities` · `listMunicipalities` · retry read */
    readonly listMunicipalities: (params: Params<"listMunicipalities">, options?: CallOptions) => Promise<ResponseOf<"listMunicipalities">>;
    /** `GET /v1/references/municipalities/{code}` · `getMunicipality` · retry read */
    readonly getMunicipality: (code: string, params: Params<"getMunicipality">, options?: CallOptions) => Promise<ResponseOf<"getMunicipality">>;
    /** `GET /v1/references/ncm` · `listNcm` · retry read */
    readonly listNcm: (params: Params<"listNcm">, options?: CallOptions) => Promise<ResponseOf<"listNcm">>;
    /** `GET /v1/references/ncm/{code}` · `getNcm` · retry read */
    readonly getNcm: (code: string, params: Params<"getNcm">, options?: CallOptions) => Promise<ResponseOf<"getNcm">>;
    /** `GET /v1/references/cfop` · `listCfop` · retry read */
    readonly listCfop: (params: Params<"listCfop">, options?: CallOptions) => Promise<ResponseOf<"listCfop">>;
    /** `GET /v1/references/cfop/{code}` · `getCfop` · retry read */
    readonly getCfop: (code: string, params: Params<"getCfop">, options?: CallOptions) => Promise<ResponseOf<"getCfop">>;
    /** `GET /v1/references/cst-ibs-cbs` · `listCstIbsCbs` · retry read */
    readonly listCstIbsCbs: (params: Params<"listCstIbsCbs">, options?: CallOptions) => Promise<ResponseOf<"listCstIbsCbs">>;
    /** `GET /v1/references/cst-ibs-cbs/{code}` · `getCstIbsCbs` · retry read */
    readonly getCstIbsCbs: (code: string, params: Params<"getCstIbsCbs">, options?: CallOptions) => Promise<ResponseOf<"getCstIbsCbs">>;
    /** `GET /v1/references/cst-ibs-cbs/{code}/classifications` · `listCstIbsCbsClassifications` · retry read */
    readonly listCstIbsCbsClassifications: (code: string, params: Params<"listCstIbsCbsClassifications">, options?: CallOptions) => Promise<ResponseOf<"listCstIbsCbsClassifications">>;
    /** `GET /v1/references/cclasstrib` · `listCClassTrib` · retry read */
    readonly listCClassTrib: (params: Params<"listCClassTrib">, options?: CallOptions) => Promise<ResponseOf<"listCClassTrib">>;
    /** `GET /v1/references/cclasstrib/{code}` · `getCClassTrib` · retry read */
    readonly getCClassTrib: (code: string, params: Params<"getCClassTrib">, options?: CallOptions) => Promise<ResponseOf<"getCClassTrib">>;
    /** `GET /v1/references/ccredpres` · `listCCredPres` · retry read */
    readonly listCCredPres: (params: Params<"listCCredPres">, options?: CallOptions) => Promise<ResponseOf<"listCCredPres">>;
    /** `GET /v1/references/ccredpres/{code}` · `getCCredPres` · retry read */
    readonly getCCredPres: (code: string, params: Params<"getCCredPres">, options?: CallOptions) => Promise<ResponseOf<"getCCredPres">>;
}
export interface RegistryResource {
    /** `GET /v1/registry/cnpj/{cnpj}` · `getRegistry` · retry read */
    readonly get: (cnpj: string, params: Params<"getRegistry">, options?: CallOptions) => Promise<ResponseOf<"getRegistry">>;
    /** `POST /v1/registry/cnpj/{cnpj}/refresh` · `refreshRegistry` · retry idempotent */
    readonly refresh: (cnpj: string, params: Params<"refreshRegistry">, options?: CallOptions) => Promise<ResponseOf<"refreshRegistry">>;
}
export interface WebhooksResource {
    /** `GET /v1/webhook-endpoints` · `listWebhookEndpoints` · retry read */
    readonly listEndpoints: (params: Params<"listWebhookEndpoints">, options?: CallOptions) => Promise<ResponseOf<"listWebhookEndpoints">>;
    /** `POST /v1/webhook-endpoints` · `createWebhookEndpoint` · retry never */
    readonly createEndpoint: (params: Params<"createWebhookEndpoint">, options?: CallOptions) => Promise<ResponseOf<"createWebhookEndpoint">>;
    /** `GET /v1/webhook-endpoints/{endpointId}` · `getWebhookEndpoint` · retry read */
    readonly getEndpoint: (endpointId: string, options?: CallOptions) => Promise<ResponseOf<"getWebhookEndpoint">>;
    /** `PATCH /v1/webhook-endpoints/{endpointId}` · `editWebhookEndpoint` · retry never */
    readonly editEndpoint: (endpointId: string, params: Params<"editWebhookEndpoint">, options?: CallOptions) => Promise<ResponseOf<"editWebhookEndpoint">>;
    /** `POST /v1/webhook-endpoints/{endpointId}/rotate-secret` · `rotateWebhookSecret` · retry never */
    readonly rotateSecret: (endpointId: string, params: Params<"rotateWebhookSecret">, options?: CallOptions) => Promise<ResponseOf<"rotateWebhookSecret">>;
    /** `POST /v1/webhook-endpoints/{endpointId}/test` · `testWebhookEndpoint` · retry idempotent */
    readonly testEndpoint: (endpointId: string, options?: CallOptions) => Promise<ResponseOf<"testWebhookEndpoint">>;
    /** `GET /v1/webhook-deliveries` · `listWebhookDeliveries` · retry read */
    readonly listDeliveries: (params: Params<"listWebhookDeliveries">, options?: CallOptions) => Promise<ResponseOf<"listWebhookDeliveries">>;
    /** `POST /v1/webhook-deliveries/{deliveryId}/retry` · `retryWebhookDelivery` · retry idempotent */
    readonly retryDelivery: (deliveryId: string, params: Params<"retryWebhookDelivery">, options?: CallOptions) => Promise<ResponseOf<"retryWebhookDelivery">>;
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
export declare const resourceOperations: {
    readonly capabilities: {
        readonly get: {
            readonly operation: "getCapabilities";
            readonly path: readonly [];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
    };
    readonly companies: {
        readonly list: {
            readonly operation: "listCompanies";
            readonly path: readonly [];
            readonly query: readonly ["cursor", "limit"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly get: {
            readonly operation: "getCompany";
            readonly path: readonly ["companyId"];
            readonly query: readonly ["cursor", "limit"];
            readonly params: true;
            readonly transfer: false;
        };
    };
    readonly connections: {
        readonly controlCapture: {
            readonly operation: "controlCapture";
            readonly path: readonly [];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
        readonly getCapture: {
            readonly operation: "getCapture";
            readonly path: readonly [];
            readonly query: readonly ["companyId"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly recoverCapture: {
            readonly operation: "recoverCapture";
            readonly path: readonly [];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
    };
    readonly documents: {
        readonly list: {
            readonly operation: "listDocuments";
            readonly path: readonly [];
            readonly query: readonly ["companyId", "cursor", "limit", "status", "source", "from", "to", "key"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly get: {
            readonly operation: "getDocument";
            readonly path: readonly ["documentId"];
            readonly query: readonly ["companyId", "versionId"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly json: {
            readonly operation: "documentJson";
            readonly path: readonly ["documentId"];
            readonly query: readonly ["companyId", "versionId"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly items: {
            readonly operation: "documentItems";
            readonly path: readonly ["documentId"];
            readonly query: readonly ["companyId", "cursor", "limit", "versionId"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly events: {
            readonly operation: "documentEvents";
            readonly path: readonly ["documentId"];
            readonly query: readonly ["companyId", "cursor", "limit", "kind"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly versions: {
            readonly operation: "documentVersions";
            readonly path: readonly ["documentId"];
            readonly query: readonly ["companyId", "cursor", "limit"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly files: {
            readonly operation: "documentFiles";
            readonly path: readonly ["documentId"];
            readonly query: readonly ["companyId", "cursor", "limit"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly listArtifacts: {
            readonly operation: "listArtifacts";
            readonly path: readonly [];
            readonly query: readonly ["companyId", "cursor", "limit"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly reprocess: {
            readonly operation: "reprocessDocument";
            readonly path: readonly ["documentId"];
            readonly query: readonly ["companyId"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly downloadOriginal: {
            readonly operation: "downloadOriginal";
            readonly path: readonly ["artifactId"];
            readonly query: readonly ["companyId"];
            readonly params: true;
            readonly transfer: true;
        };
        readonly downloadDanfe: {
            readonly operation: "downloadDanfe";
            readonly path: readonly ["documentId"];
            readonly query: readonly ["companyId"];
            readonly params: true;
            readonly transfer: true;
        };
    };
    readonly exports: {
        readonly create: {
            readonly operation: "createExport";
            readonly path: readonly [];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
        readonly get: {
            readonly operation: "getExport";
            readonly path: readonly ["exportId"];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
        readonly parts: {
            readonly operation: "exportParts";
            readonly path: readonly ["exportId"];
            readonly query: readonly ["cursor", "limit"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly revoke: {
            readonly operation: "revokeExport";
            readonly path: readonly ["exportId"];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
        readonly ticket: {
            readonly operation: "exportTicket";
            readonly path: readonly ["partId"];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
    };
    readonly imports: {
        readonly reserve: {
            readonly operation: "reserveImport";
            readonly path: readonly [];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
        readonly get: {
            readonly operation: "getImport";
            readonly path: readonly ["importId"];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
        readonly createUpload: {
            readonly operation: "createUpload";
            readonly path: readonly ["importId", "fileId"];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
        readonly confirm: {
            readonly operation: "confirmImport";
            readonly path: readonly ["importId", "fileId"];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
        readonly reprocess: {
            readonly operation: "reprocessImport";
            readonly path: readonly ["importId", "fileId"];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
        readonly history: {
            readonly operation: "importHistory";
            readonly path: readonly ["importId", "fileId"];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
    };
    readonly issuances: {
        readonly create: {
            readonly operation: "createIssuance";
            readonly path: readonly [];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
        readonly list: {
            readonly operation: "listIssuances";
            readonly path: readonly [];
            readonly query: readonly ["companyId", "cursor", "limit", "state"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly get: {
            readonly operation: "getIssuance";
            readonly path: readonly ["issuanceId"];
            readonly query: readonly ["companyId"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly cancel: {
            readonly operation: "cancelIssuance";
            readonly path: readonly ["issuanceId"];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
        readonly downloadArtifact: {
            readonly operation: "downloadIssuanceArtifact";
            readonly path: readonly ["issuanceId", "artifactId"];
            readonly query: readonly ["companyId"];
            readonly params: true;
            readonly transfer: true;
        };
    };
    readonly operations: {
        readonly get: {
            readonly operation: "getOperation";
            readonly path: readonly ["operationId"];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
        readonly pause: {
            readonly operation: "pauseOperation";
            readonly path: readonly ["operationId"];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
        readonly retry: {
            readonly operation: "retryOperation";
            readonly path: readonly ["operationId"];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
    };
    readonly references: {
        readonly listMunicipalities: {
            readonly operation: "listMunicipalities";
            readonly path: readonly [];
            readonly query: readonly ["companyId", "cursor", "limit", "q", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly getMunicipality: {
            readonly operation: "getMunicipality";
            readonly path: readonly ["code"];
            readonly query: readonly ["companyId", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly listNcm: {
            readonly operation: "listNcm";
            readonly path: readonly [];
            readonly query: readonly ["companyId", "cursor", "limit", "q", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly getNcm: {
            readonly operation: "getNcm";
            readonly path: readonly ["code"];
            readonly query: readonly ["companyId", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly listCfop: {
            readonly operation: "listCfop";
            readonly path: readonly [];
            readonly query: readonly ["companyId", "cursor", "limit", "q", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly getCfop: {
            readonly operation: "getCfop";
            readonly path: readonly ["code"];
            readonly query: readonly ["companyId", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly listCstIbsCbs: {
            readonly operation: "listCstIbsCbs";
            readonly path: readonly [];
            readonly query: readonly ["companyId", "cursor", "limit", "q", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly getCstIbsCbs: {
            readonly operation: "getCstIbsCbs";
            readonly path: readonly ["code"];
            readonly query: readonly ["companyId", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly listCstIbsCbsClassifications: {
            readonly operation: "listCstIbsCbsClassifications";
            readonly path: readonly ["code"];
            readonly query: readonly ["companyId", "cursor", "limit", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly listCClassTrib: {
            readonly operation: "listCClassTrib";
            readonly path: readonly [];
            readonly query: readonly ["companyId", "cursor", "limit", "q", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly getCClassTrib: {
            readonly operation: "getCClassTrib";
            readonly path: readonly ["code"];
            readonly query: readonly ["companyId", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly listCCredPres: {
            readonly operation: "listCCredPres";
            readonly path: readonly [];
            readonly query: readonly ["companyId", "cursor", "limit", "q", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly getCCredPres: {
            readonly operation: "getCCredPres";
            readonly path: readonly ["code"];
            readonly query: readonly ["companyId", "date", "version"];
            readonly params: true;
            readonly transfer: false;
        };
    };
    readonly registry: {
        readonly get: {
            readonly operation: "getRegistry";
            readonly path: readonly ["cnpj"];
            readonly query: readonly ["companyId"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly refresh: {
            readonly operation: "refreshRegistry";
            readonly path: readonly ["cnpj"];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
    };
    readonly webhooks: {
        readonly listEndpoints: {
            readonly operation: "listWebhookEndpoints";
            readonly path: readonly [];
            readonly query: readonly ["companyId"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly createEndpoint: {
            readonly operation: "createWebhookEndpoint";
            readonly path: readonly [];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
        readonly getEndpoint: {
            readonly operation: "getWebhookEndpoint";
            readonly path: readonly ["endpointId"];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
        readonly editEndpoint: {
            readonly operation: "editWebhookEndpoint";
            readonly path: readonly ["endpointId"];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
        readonly rotateSecret: {
            readonly operation: "rotateWebhookSecret";
            readonly path: readonly ["endpointId"];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
        readonly testEndpoint: {
            readonly operation: "testWebhookEndpoint";
            readonly path: readonly ["endpointId"];
            readonly query: readonly [];
            readonly params: false;
            readonly transfer: false;
        };
        readonly listDeliveries: {
            readonly operation: "listWebhookDeliveries";
            readonly path: readonly [];
            readonly query: readonly ["endpointId", "cursor", "limit"];
            readonly params: true;
            readonly transfer: false;
        };
        readonly retryDelivery: {
            readonly operation: "retryWebhookDelivery";
            readonly path: readonly ["deliveryId"];
            readonly query: readonly [];
            readonly params: true;
            readonly transfer: false;
        };
    };
};
export {};
