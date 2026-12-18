import { v, type Infer } from "convex/values";
import { environment } from "./projectValues";

/**
 * NF-e 55 issuance (ADR 0016, slice 3: simulated sandbox). Separate from the NFS-e issuance:
 * own tables, scopes, task, webhooks and transport. Money is exact decimal text, checked by
 * `@freecorps/fiscal-nfe/issuance-request` before any number is reserved.
 *
 * `documents:issue` and `documents:cancel` serve the NFS-e only (ADR 0016, §8): an API key issues
 * NF-e only after it gains `nfe:issue`. `nfe:cancel` is reserved for the cancellation and the
 * voiding of #595; today it only reads.
 */
export const NFE_ISSUE_SCOPE = "nfe:issue" as const;
export const NFE_CANCEL_SCOPE = "nfe:cancel" as const;
export const nfeIssueTask = {
  name: "nfe.issue",
  workload: "issuance",
  scope: NFE_ISSUE_SCOPE,
  executor: "nfeIssuanceWorker:issue",
  reconciler: "nfeIssuanceWorker:issue",
  checkpoint: "nfeIssuanceProcessing:checkpointIssue",
} as const;
/**
 * Publication of the authorized `nfeProc` in the documents, by the import's own functions
 * (ADR 0016, §3: same path as an imported NF-e). Only `nfeIssuanceProcessing.checkpointIssue`
 * creates it, as a continuation of the issuance; `operations.reserve` never does.
 */
export const nfeDocumentTask = {
  name: "nfe.issue_document",
  workload: "import",
  scope: NFE_ISSUE_SCOPE,
  executor: "importWorker:execute",
  reconciler: "importWorker:execute",
  checkpoint: "importProcessing:checkpoint",
  onSucceeded: "importProcessing:published",
} as const;

export const SNAPSHOT_VERSION = "nfe-issuance-snapshot/1";
/** `verProc` of the NF-e (TVerProc, up to 20 characters). */
export const NFE_VER_PROC = "freecorpsNFE/1";
/** Highest `nNF` of the layout (9 digits) and the series range of the profile (0 to 889). */
export const MAX_NFE_NUMBER = 999_999_999;
export const MAX_NFE_SERIES = 889;
/** The request's canonical JSON, stored in the snapshot; the operation keeps only its hash. */
export const MAX_NFE_REQUEST_BYTES = 256 * 1024;

/**
 * Where the NF-e goes. `simulated`: synthetic authority of the sandbox, no network, no
 * certificate of the company; the signature uses a synthetic certificate, without fiscal value.
 * `sefaz-homologacao`: the SEFAZ homologation of the company's UF (`tpAmb` 2, no fiscal value),
 * signed and sent with the company's A1 from the vault, only for the companies the deployment
 * lists (`nfeTransportFor`). Production has no transport in this delivery (ADR 0016, §7).
 */
export const NFE_HOMOLOGATION_TRANSPORT = "sefaz-homologacao" as const;
/**
 * Ceiling of each call to the SEFAZ in one attempt, in milliseconds. One attempt may ask the
 * receipt and the key, check the status and submit, and all of it must end inside the
 * operation's lease (`LEASE_MS`, 60 s, never renewed): past it, the decision of a call that
 * answered could no longer be written, and another claim could consult while it is in flight.
 * The worker also cuts each call at the lease minus `margin`, and only submits when the whole
 * `submit` ceiling still fits.
 */
export const NFE_SEFAZ_TIMEOUTS = {
  receipt: 10_000,
  consult: 10_000,
  status: 5_000,
  submit: 25_000,
  margin: 5_000,
} as const;
/** How long an issuance waits, with nothing sent, while the authority's service is down. */
export const NFE_AUTHORITY_WAIT_MS = 5 * 60_000;
export const nfeTransport = v.union(v.literal("simulated"), v.literal(NFE_HOMOLOGATION_TRANSPORT));
export type NfeTransport = Infer<typeof nfeTransport>;

/**
 * ADR 0016, §5. `processing` covers queue, submission, receipt and reconciliation; `rejected` is a
 * definitive rejection or a local error after the reservation (the number goes to the voiding of
 * #595); `denied` is the authority's denial. `cancelled` and `voided` come with #595.
 */
export const nfeIssuanceState = v.union(
  v.literal("processing"),
  v.literal("authorized"),
  v.literal("rejected"),
  v.literal("denied"),
  v.literal("cancelled"),
  v.literal("voided"),
);
export type NfeIssuanceState = Infer<typeof nfeIssuanceState>;
export const NFE_ISSUANCE_STATES = [
  "processing",
  "authorized",
  "rejected",
  "denied",
  "cancelled",
  "voided",
] as const satisfies readonly NfeIssuanceState[];

/** `nfe`: the signed NFe every submission repeats. `nfe-proc`: the denied `nfeProc`. */
export const nfeArtifactKind = v.union(v.literal("nfe"), v.literal("nfe-proc"));
export const nfeIssuanceEventKind = v.union(
  v.literal("accepted"),
  v.literal("nfe_saved"),
  v.literal("submitted"),
  v.literal("consulted"),
  v.literal("authorized"),
  v.literal("denied"),
  v.literal("rejected"),
);
export const rejectionItem = v.object({ code: v.union(v.string(), v.null()), message: v.string() });
export const nfeProtocolFields = v.object({
  status: v.string(),
  number: v.union(v.string(), v.null()),
  receivedAt: v.union(v.string(), v.null()),
  reason: v.union(v.string(), v.null()),
});

const text = v.string();
const address = v.object({
  street: text,
  number: text,
  complement: v.optional(text),
  district: text,
  cityCode: text,
  cityName: text,
  state: text,
  postalCode: text,
  phone: v.optional(text),
});
/**
 * Request of an NF-e as the integrator sends it: everything but the issuer, which the platform
 * fills from the company and its NF-e profile. Shape only; `checkNfeRequest` checks every value,
 * the accepted groups and the totals.
 */
export const nfeIssuanceInput = v.object({
  operationNature: text,
  presence: text,
  recipient: v.object({
    cnpj: text,
    name: text,
    stateRegistration: text,
    email: v.optional(text),
    address,
  }),
  items: v.array(
    v.object({
      code: text,
      gtin: v.optional(text),
      description: text,
      ncm: text,
      cfop: text,
      unit: text,
      quantity: text,
      unitPrice: text,
      total: text,
      freight: v.optional(text),
      insurance: v.optional(text),
      discount: v.optional(text),
      other: v.optional(text),
      icms: v.object({
        cst: text,
        origin: text,
        baseReduction: v.optional(text),
        base: v.optional(text),
        rate: v.optional(text),
        amount: v.optional(text),
      }),
      pis: v.object({
        cst: text,
        base: v.optional(text),
        rate: v.optional(text),
        amount: v.optional(text),
      }),
      cofins: v.object({
        cst: text,
        base: v.optional(text),
        rate: v.optional(text),
        amount: v.optional(text),
      }),
      ibsCbs: v.object({
        cst: text,
        classification: text,
        base: text,
        stateRate: text,
        stateAmount: text,
        municipalRate: text,
        municipalAmount: text,
        ibsAmount: text,
        cbsRate: text,
        cbsAmount: text,
      }),
    }),
  ),
  totals: v.object({
    icmsBase: text,
    icms: text,
    products: text,
    freight: text,
    insurance: text,
    discount: text,
    pis: text,
    cofins: text,
    other: text,
    invoice: text,
    ibsCbsBase: text,
    ibsState: text,
    ibsMunicipal: text,
    ibs: text,
    cbs: text,
  }),
  freightMode: text,
  payments: v.array(v.object({ method: text, amount: text })),
  additionalInfo: v.optional(text),
});
export type NfeIssuanceInput = Infer<typeof nfeIssuanceInput>;

export const nfeProfileFields = {
  stateRegistration: v.string(),
  /** Código de regime tributário: only "3" (regime normal) in this delivery. */
  taxRegime: v.string(),
  series: v.string(),
  /** IBGE code of the issuer's municipality; its first two digits are the UF of the company. */
  cityCode: v.string(),
  phone: v.optional(v.string()),
};
export const nfeProfileView = v.object({
  stateRegistration: v.string(),
  taxRegime: v.string(),
  series: v.string(),
  cityCode: v.string(),
  phone: v.union(v.string(), v.null()),
  version: v.number(),
  updatedAt: v.number(),
});
export const nfeSequenceView = v.object({
  environment,
  series: v.string(),
  start: v.number(),
  next: v.number(),
  locked: v.boolean(),
  startSetAt: v.union(v.number(), v.null()),
});

/** The first ID of a rehydrated row (ADR 0009, §6); absent otherwise. */
const originalIdField = { originalId: v.optional(v.string()) };
/**
 * A preserved XML of the issuance. `nfe`: the signed NFe sent to the authority. `nfe-proc`: the
 * NFe with the authority's protocol; for an authorization it is the original kept among the
 * documents (`documentArtifacts`), for a denial among the issuance's own artifacts. The id
 * belongs to either table; the download resolves it inside this issuance only.
 */
export const nfeArtifactView = v.object({
  id: v.string(),
  ...originalIdField,
  kind: nfeArtifactKind,
  sha256: v.string(),
  size: v.number(),
  createdAt: v.number(),
});
export const nfeIssuanceView = v.object({
  id: v.id("nfeIssuances"),
  ...originalIdField,
  projectId: v.id("projects"),
  companyId: v.id("companies"),
  environment,
  operationId: v.id("operations"),
  operationState: v.string(),
  state: nfeIssuanceState,
  transport: nfeTransport,
  series: v.string(),
  number: v.number(),
  issuedAt: v.string(),
  recipient: v.object({ cnpj: v.string(), name: v.string() }),
  invoiceAmount: v.string(),
  accessKey: v.union(v.string(), v.null()),
  protocol: v.union(nfeProtocolFields, v.null()),
  recoveredByConsult: v.boolean(),
  /** The published document of the authorized `nfeProc`; null until its processing publishes. */
  documentId: v.union(v.id("fiscalDocuments"), v.null()),
  code: v.union(v.string(), v.null()),
  rejections: v.array(rejectionItem),
  artifacts: v.array(nfeArtifactView),
  version: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
});
export type NfeIssuanceView = Infer<typeof nfeIssuanceView>;
