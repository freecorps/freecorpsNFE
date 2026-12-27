/**
 * The error codes each public REST operation can answer, as the OpenAPI publishes them by status
 * (#661). Kept apart from `external.ts`, like `operationDocs.ts`, so the SDK does not carry it.
 *
 * The list of an operation is the transport's codes (`transportErrors`), plus `NOT_FOUND` when the
 * operation selects a resource (a path id, `companyId` or `endpointId`), plus the codes its domain
 * throws on the way to the answer (`operationErrors.add`), minus what it never reaches
 * (`operationErrors.omit`). The REST isolation sweep (`restIsolation.test.ts`) and the transport
 * refusals (`restErrorCauses.test.ts`) fail when a route answers a code its list does not declare.
 */
import { publicErrorStatus, type RouteName } from "./external.js";
import type { TransferOperationId } from "./operationDocs.js";

export type PublicErrorCode = keyof typeof publicErrorStatus;
export type OperationId = RouteName | TransferOperationId;

/**
 * What every route authenticated by an API key can answer, from `lib/externalHttp.ts` and the
 * access helpers: the contract's validation (400), the key (401), its scopes, plan and environment
 * (403), the cold custody of the organization (409, ADR 0009), the rate limits and quotas (429)
 * and the unavailability of the platform (503).
 */
export const transportErrors = [
  "INVALID_REQUEST",
  "INVALID_API_KEY",
  "SCOPE_DENIED",
  "ENVIRONMENT_DENIED",
  "ORGANIZATION_ARCHIVED",
  "RATE_LIMITED",
  "UNAVAILABLE",
] as const satisfies readonly PublicErrorCode[];

/**
 * Fields that select a resource the key may not reach, in the query or the body: out of reach
 * reads as `NOT_FOUND`, as does any path id.
 */
const selectors = new Set(["companyId", "endpointId"]);

type ErrorSpec = { add?: readonly PublicErrorCode[]; omit?: readonly PublicErrorCode[] };

/** The reads a key keeps in cold custody (`usage.ts`, ADR 0009, §2): no `ORGANIZATION_ARCHIVED`. */
const custody: ErrorSpec = { omit: ["ORGANIZATION_ARCHIVED"] };
const paged: ErrorSpec = { add: ["INVALID_CURSOR"] };
const idempotent: ErrorSpec = { add: ["IDEMPOTENCY_CONFLICT"] };
/** New work an archived company refuses (#1040); its reads, exports and cancellations go on. */
const work = (...codes: PublicErrorCode[]): ErrorSpec => ({ add: [...codes, "COMPANY_ARCHIVED"] });
/** The webhook writes read at most 8 KiB of body (`webhookRest.ts`); past it, 413. */
const webhookWrite = (...codes: PublicErrorCode[]): ErrorSpec => ({
  add: [...codes, "FILE_TOO_LARGE"],
});

/**
 * The codes of each operation beyond the transport's, from its route and domain (`*Rest.ts`,
 * `lib/*Core.ts`, `lib/*Access.ts`). A code the route can only reach in theory stays out.
 */
export const operationErrors: Record<OperationId, ErrorSpec> = {
  createExport: idempotent,
  getExport: {},
  exportParts: paged,
  revokeExport: {},
  exportTicket: {},
  controlCapture: {
    add: [
      "CAPTURE_DEMONSTRATION_DENIED",
      "CERTIFICATE_UNAVAILABLE",
      "STREAM_CONFLICT",
      "OPERATION_CONFLICT",
      "CAPTURE_PAUSED",
      "SOURCE_COOLDOWN",
      "COMPANY_ARCHIVED",
    ],
  },
  recoverCapture: {
    add: [
      "CAPTURE_DEMONSTRATION_DENIED",
      "CERTIFICATE_UNAVAILABLE",
      "IDEMPOTENCY_CONFLICT",
      "COMPANY_ARCHIVED",
    ],
  },
  getCapture: {},
  controlCteCapture: {
    add: [
      "CAPTURE_DEMONSTRATION_DENIED",
      "CAPTURE_COMPANY_UNSUPPORTED",
      "CERTIFICATE_UNAVAILABLE",
      "STREAM_CONFLICT",
      "OPERATION_CONFLICT",
      "CAPTURE_PAUSED",
      "COMPANY_ARCHIVED",
    ],
  },
  getCteCapture: {},
  // No `STREAM_CONFLICT` between organizations: reading does not consume the ADN's queue. Another
  // project of the same organization still owns the company's only stream.
  controlNfseCapture: {
    add: [
      "CAPTURE_DEMONSTRATION_DENIED",
      "CAPTURE_COMPANY_UNSUPPORTED",
      "CERTIFICATE_UNAVAILABLE",
      "STREAM_CONFLICT",
      "OPERATION_CONFLICT",
      "CAPTURE_PAUSED",
      "COMPANY_ARCHIVED",
    ],
  },
  getNfseCapture: {},
  getRegistry: {},
  // A restricted CNPJ uses the same NOT_FOUND already declared by the path selector.
  refreshRegistry: work("IDEMPOTENCY_CONFLICT"),
  listMunicipalities: paged,
  getMunicipality: {},
  listNcm: paged,
  getNcm: {},
  listCfop: paged,
  getCfop: {},
  listCstIbsCbs: paged,
  getCstIbsCbs: {},
  listCstIbsCbsClassifications: paged,
  listCClassTrib: paged,
  getCClassTrib: {},
  listCCredPres: paged,
  getCCredPres: {},
  // `rest.ts` checks `limit` with its own pattern after the contract (`+5` passes one, not both).
  listCompanies: { add: ["INVALID_CURSOR", "INVALID_PAGINATION"], omit: custody.omit },
  getCompany: { add: ["INVALID_CURSOR", "INVALID_PAGINATION"], omit: custody.omit },
  reserveImport: work("IDEMPOTENCY_CONFLICT"),
  getImport: {},
  createUpload: { add: ["UPLOAD_EXPIRED"] },
  confirmImport: { add: ["UPLOAD_EXPIRED", "INVALID_FILE"] },
  reprocessImport: work("OPERATION_CONFLICT", "IDEMPOTENCY_CONFLICT"),
  importHistory: {},
  getOperation: {},
  pauseOperation: { add: ["OPERATION_CONFLICT"] },
  retryOperation: {
    add: [
      "OPERATION_CONFLICT",
      "ACCESS_REVOKED",
      "RECOVERY_BUDGET_EXHAUSTED",
      "RECONCILIATION_REQUIRED",
      "ATTEMPTS_EXHAUSTED",
      "COMPANY_ARCHIVED",
    ],
  },
  listDocuments: paged,
  getDocument: {},
  documentJson: {},
  documentItems: paged,
  documentEvents: paged,
  documentVersions: paged,
  documentFiles: paged,
  listArtifacts: paged,
  // The document routes read at most 1 KiB of body (`documentRest.ts`); past it, 413.
  reprocessDocument: work("OPERATION_CONFLICT", "IDEMPOTENCY_CONFLICT", "FILE_TOO_LARGE"),
  createIssuance: {
    add: [
      "COMPANY_ARCHIVED",
      "ISSUANCE_PRODUCTION_DISABLED",
      "ISSUANCE_DEMONSTRATION_DENIED",
      "NFSE_PROFILE_REQUIRED",
      "NFSE_ACTIVITY_NOT_FOUND",
      "NFSE_ROUTE_UNSUPPORTED",
      "NFSE_ROUTE_PROFILE_INCOMPLETE",
      "ISSUANCE_FIELD_INVALID",
      "ISSUANCE_TAKER_DOCUMENT_INVALID",
      "ISSUANCE_TAKER_NIF_INVALID",
      "ISSUANCE_TAKER_INVALID",
      "ISSUANCE_EXPORT_TAKER_REQUIRED",
      "ISSUANCE_EXPORT_CURRENCY_REQUIRED",
      "ISSUANCE_CURRENCY_INVALID",
      "ISSUANCE_CURRENCY_UNSUPPORTED",
      "ISSUANCE_AMOUNT_INVALID",
      "ISSUANCE_ISS_RATE_INVALID",
      "ISSUANCE_ISS_RATE_REQUIRED",
      "ISSUANCE_ISS_RATE_NOT_ALLOWED",
      "ISSUANCE_ISS_NOT_LEVIED",
      "ISSUANCE_WITHHOLDING_INVALID",
      "ISSUANCE_COMPETENCE_INVALID",
      "ISSUANCE_COMPETENCE_FUTURE",
      "ISSUANCE_DATE_INVALID",
      "ISSUANCE_DATE_FUTURE",
      "ISSUANCE_INVOICE_DATE_REQUIRED",
      "ISSUANCE_INVOICE_DATE_NOT_ALLOWED",
      "ISSUANCE_ISSUER_EMAIL_REQUIRED",
      "CERTIFICATE_UNAVAILABLE",
      "IDEMPOTENCY_CONFLICT",
      "DPS_NUMBER_EXHAUSTED",
    ],
  },
  // `issuanceRest.ts` checks `limit` with its own pattern after the contract.
  listIssuances: { add: ["INVALID_CURSOR", "INVALID_PAGINATION"] },
  getIssuance: {},
  getIssuanceReadiness: {},
  cancelIssuance: {
    add: [
      "ISSUANCE_PRODUCTION_DISABLED",
      "CANCEL_REASON_INVALID",
      "ISSUANCE_NOT_CANCELLABLE",
      "ISSUANCE_TRANSPORT_CHANGED",
      "CERTIFICATE_UNAVAILABLE",
      "IDEMPOTENCY_CONFLICT",
    ],
  },
  createNfeIssuance: {
    add: [
      "COMPANY_ARCHIVED",
      "NFE_ISSUANCE_PRODUCTION_UNAVAILABLE",
      "ISSUANCE_DEMONSTRATION_DENIED",
      "NFE_PROFILE_REQUIRED",
      "NFE_PROFILE_INVALID",
      "NFE_AUTHORIZER_UF_UNSUPPORTED",
      "CERTIFICATE_UNAVAILABLE",
      "NFE_NUMBER_EXHAUSTED",
      "NFE_ISSUE_FIELD_INVALID",
      "NFE_ISSUE_TEXT_INVALID",
      "NFE_ISSUE_VALUE_INVALID",
      "NFE_ISSUE_CNPJ_INVALID",
      "NFE_ISSUE_STATE_INVALID",
      "NFE_ISSUE_CITY_STATE_MISMATCH",
      "NFE_ISSUE_GTIN_INVALID",
      "NFE_ISSUE_OPERATION_UNSUPPORTED",
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "NFE_ISSUE_ITEM_TOTAL_MISMATCH",
      "NFE_ISSUE_TAX_AMOUNT_MISMATCH",
      "NFE_ISSUE_TOTAL_MISMATCH",
      "NFE_ISSUE_PAYMENT_UNSUPPORTED",
      "NFE_ISSUE_PAYMENT_MISMATCH",
      "IDEMPOTENCY_CONFLICT",
    ],
  },
  // `nfeIssuanceRest.ts` checks `limit` with its own pattern after the contract.
  listNfeIssuances: {
    add: ["NFE_ISSUANCE_PRODUCTION_UNAVAILABLE", "INVALID_CURSOR", "INVALID_PAGINATION"],
  },
  getNfeIssuance: { add: ["NFE_ISSUANCE_PRODUCTION_UNAVAILABLE"] },
  cancelNfeIssuance: {
    add: [
      "NFE_ISSUANCE_PRODUCTION_UNAVAILABLE",
      "NFE_JUSTIFICATION_INVALID",
      "NFE_ISSUANCE_NOT_CANCELLABLE",
      "NFE_CANCEL_DEADLINE_EXPIRED",
      "NFE_EVENT_TRANSPORT_UNAVAILABLE",
      "NFE_AUTHORIZER_UF_UNSUPPORTED",
      "CERTIFICATE_UNAVAILABLE",
      "IDEMPOTENCY_CONFLICT",
    ],
  },
  voidNfeIssuance: {
    add: [
      "NFE_ISSUANCE_PRODUCTION_UNAVAILABLE",
      "NFE_JUSTIFICATION_INVALID",
      "NFE_VOIDING_NUMBER_NOT_VOIDABLE",
      "NFE_VOIDING_NUMBER_PENDING",
      "NFE_EVENT_TRANSPORT_UNAVAILABLE",
      "NFE_AUTHORIZER_UF_UNSUPPORTED",
      "CERTIFICATE_UNAVAILABLE",
      "IDEMPOTENCY_CONFLICT",
    ],
  },
  listWebhookEndpoints: custody,
  getWebhookEndpoint: {},
  createWebhookEndpoint: webhookWrite(
    "IDEMPOTENCY_CONFLICT",
    "ENDPOINT_CHANGED",
    "ENDPOINT_LIMIT",
    "COMPANY_ARCHIVED",
  ),
  editWebhookEndpoint: webhookWrite("ENDPOINT_CHANGED", "ENDPOINT_LIMIT", "COMPANY_ARCHIVED"),
  // Rotating the secret stays allowed in cold custody (`webhookRest.ts`).
  rotateWebhookSecret: {
    ...webhookWrite("ENDPOINT_CHANGED", "ROTATION_IN_PROGRESS"),
    omit: custody.omit,
  },
  deleteWebhookEndpoint: webhookWrite("ENDPOINT_CHANGED"),
  testWebhookEndpoint: webhookWrite(),
  listWebhookDeliveries: paged,
  retryWebhookDelivery: webhookWrite("OPERATION_CONFLICT"),
  getCapabilities: custody,
  // The tickets carry no API key, but the key that issued them is checked again: a revoked one
  // answers INVALID_API_KEY. SCOPE_DENIED comes from the plan, not the key's scopes: the download
  // charges `downloadsBytes` (PLAN_REQUIRED) and the upload reserves `filesBytes` (PLAN_INACTIVE,
  // PLAN_REQUIRED, CAPACITY_INVENTORY_REQUIRED). The upload keeps the environment of its batch.
  // A missing part answers NOT_FOUND (`exportDownloads.ts`), never ORIGINAL_UNAVAILABLE.
  downloadExportPart: { add: ["NOT_FOUND"] },
  uploadImport: {
    add: ["NOT_FOUND", "UPLOAD_EXPIRED", "ACCESS_REVOKED", "INVALID_FILE", "FILE_TOO_LARGE"],
    omit: ["ENVIRONMENT_DENIED"],
  },
  downloadOriginal: { add: ["ORIGINAL_UNAVAILABLE"] },
  downloadDanfe: { add: ["DANFE_UNAVAILABLE", "ORIGINAL_UNAVAILABLE"] },
  downloadIssuanceArtifact: { add: ["ORIGINAL_UNAVAILABLE"] },
  downloadNfeIssuanceArtifact: {
    add: ["NFE_ISSUANCE_PRODUCTION_UNAVAILABLE", "ORIGINAL_UNAVAILABLE"],
  },
};

/**
 * Codes no operation declares, and why: they never reach a response of a contract operation.
 * `operationErrors.test.ts` keeps every other code of the vocabulary declared somewhere.
 */
export const undeclaredErrors: Partial<Record<PublicErrorCode, string>> = {
  METHOD_NOT_ALLOWED:
    "O endereço público responde 405 a um método que não encaminha, fora de qualquer operação.",
  INVALID_QUERY:
    "A validação estrita do contrato recusa antes, com INVALID_REQUEST, a consulta que o domínio recusaria com INVALID_QUERY.",
  ALREADY_ACCEPTED: "Só o cancelamento de arquivo do painel responde esse código.",
  NFE_VOIDING_INVALID:
    "Só a faixa de números da NF-e, pedida no painel, responde esse código, também para a série acima de 889; a REST não recebe série nem faixa.",
  NFE_VOIDING_NUMBER_UNKNOWN:
    "Só a faixa de números da NF-e, pedida no painel, responde esse código; a REST inutiliza o número de uma emissão que ela lê.",
  NFE_VOIDING_RANGE_MIXED: "Só a faixa de números da NF-e, pedida no painel, responde esse código.",
  NFE_VOIDING_RANGE_TOO_LARGE:
    "Só a faixa de números da NF-e, pedida no painel, responde esse código.",
};

/**
 * The error codes of an operation, in the order of `publicErrorStatus`. `fields` are the names the
 * operation receives, with where: `path`, `query`, `header` or `body`.
 */
export function errorCodes(
  operationId: OperationId,
  fields: readonly { name: string; in: string }[],
): PublicErrorCode[] {
  const spec = operationErrors[operationId];
  if (!spec) throw new Error(`Operação sem erros declarados: ${operationId}`);
  const codes = new Set<PublicErrorCode>([...transportErrors, ...(spec.add ?? [])]);
  if (fields.some((f) => f.in === "path" || (f.in !== "header" && selectors.has(f.name))))
    codes.add("NOT_FOUND");
  for (const code of spec.omit ?? []) codes.delete(code);
  return (Object.keys(publicErrorStatus) as PublicErrorCode[]).filter((code) => codes.has(code));
}

/** The codes of an operation grouped by HTTP status, in ascending order. */
export function errorsByStatus(codes: readonly PublicErrorCode[]) {
  const groups = new Map<number, PublicErrorCode[]>();
  for (const code of codes) {
    const status = publicErrorStatus[code];
    groups.set(status, [...(groups.get(status) ?? []), code]);
  }
  return [...groups].sort(([a], [b]) => a - b);
}

/** What each status means for the caller, before the list of codes. */
export const errorStatusText: Record<number, string> = {
  400: "Pedido inválido; `error.reason` e `error.field` dizem a causa e o campo.",
  401: "Chave ausente, inválida, revogada ou expirada.",
  403: "A chave, o plano ou o ambiente não permitem a operação.",
  404: "Recurso inexistente ou fora do alcance da chave; as duas situações respondem igual. `error.reason` `SCOPE_NOT_GRANTED`: a concessão da empresa ao projeto não tem o escopo da operação.",
  405: "Método não suportado pela API.",
  409: "Conflito com o estado do recurso, da empresa ou da organização.",
  413: "Corpo acima do limite da rota.",
  429: "Limite de requisições ou cota do plano atingidos; `error.retryable` diz se vale repetir.",
  503: "Indisponibilidade temporária; repita com espera crescente.",
};
