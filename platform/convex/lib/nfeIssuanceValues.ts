import { v, type Infer } from "convex/values";
import { environment } from "./projectValues";

/**
 * NF-e 55 issuance (ADR 0016, slice 3: simulated sandbox). Separate from the NFS-e issuance:
 * own tables, scopes, task, webhooks and transport. Money is exact decimal text, checked by
 * `@freecorps/fiscal-nfe/issuance-request` before any number is reserved.
 *
 * `documents:issue` and `documents:cancel` serve the NFS-e only (ADR 0016, §8): an API key issues
 * NF-e only after it gains `nfe:issue`, and cancels or voids only with `nfe:cancel` (#595).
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

/** Cancellation (event 110111) of an authorized NF-e (#595). */
export const nfeCancelTask = {
  name: "nfe.cancel",
  workload: "issuance",
  scope: NFE_CANCEL_SCOPE,
  executor: "nfeEventWorker:cancel",
  reconciler: "nfeEventWorker:cancel",
  checkpoint: "nfeEventProcessing:checkpointCancel",
} as const;
/** Voiding (inutilização) of a range of rejected numbers (#595). */
export const nfeVoidTask = {
  name: "nfe.void",
  workload: "issuance",
  scope: NFE_CANCEL_SCOPE,
  executor: "nfeEventWorker:voidRange",
  reconciler: "nfeEventWorker:voidRange",
  checkpoint: "nfeEventProcessing:checkpointVoid",
} as const;
/**
 * Publication of the registered cancellation's `procEventoNFe` in the documents, by the import's
 * functions, as the authorization's `nfeProc` (`nfeDocumentTask`). Under `nfe:cancel`, the scope
 * of the operation it continues: a key that only cancels still publishes its event.
 */
export const nfeCancelDocumentTask = {
  name: "nfe.cancel_document",
  workload: "import",
  scope: NFE_CANCEL_SCOPE,
  executor: "importWorker:execute",
  reconciler: "importWorker:execute",
  checkpoint: "importProcessing:checkpoint",
  onSucceeded: "importProcessing:published",
} as const;
/**
 * The general deadline to cancel an authorized NF-e, counted from the authorization protocol's
 * `dhRecbto` (Ajuste SINIEF 07/05, cláusula décima segunda, and Ato COTEPE 33/08: 24 hours). The
 * authority may still answer 501 inside it; outside it, the platform refuses before any event.
 */
export const NFE_CANCEL_DEADLINE_MS = 24 * 60 * 60 * 1000;
/**
 * Numbers in one voiding request. Every covered issuance is read and patched in the accepting and
 * in the checkpoint transaction, each with its snapshot of up to 256 KiB: 20 keeps both well below
 * the 16 MiB a Convex transaction reads and writes.
 */
export const MAX_NFE_VOIDING_RANGE = 20;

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
/**
 * How long after a resend's rejection the key must still read "não consta" for it to count (#1405).
 * A batch still being processed also reads that, and the consultation made right after the
 * rejection only repeats, seconds later, the one that allowed the resend. The SEFAZ gives no
 * ceiling for a batch: this is the platform's margin, not a guarantee of the authority.
 */
export const RESEND_REJECTION_CONFIRM_MS = 5 * 60_000;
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

/**
 * `nfe`: the signed NFe every submission repeats. `nfe-proc`: the denied `nfeProc`.
 * `cancel-event`: a signed cancellation event. `void-request` and `void-proc`: the signed
 * `inutNFe` and the homologated `ProcInutNFe`. The registered `procEventoNFe` of a cancellation,
 * like the authorized `nfeProc`, is an original of the documents (`cancel-proc` in the view).
 */
export const nfeArtifactKind = v.union(
  v.literal("nfe"),
  v.literal("nfe-proc"),
  v.literal("cancel-event"),
  v.literal("void-request"),
  v.literal("void-proc"),
);
/** A cancellation or a voiding request: `registered` only after the authority's protocol. */
export const nfeEventState = v.union(
  v.literal("processing"),
  v.literal("registered"),
  v.literal("rejected"),
);
export const nfeIssuanceEventKind = v.union(
  v.literal("accepted"),
  v.literal("nfe_saved"),
  v.literal("submitted"),
  v.literal("consulted"),
  v.literal("authorized"),
  v.literal("denied"),
  v.literal("rejected"),
  v.literal("cancel_requested"),
  v.literal("cancel_submitted"),
  v.literal("cancelled"),
  v.literal("cancel_rejected"),
  v.literal("void_requested"),
  v.literal("void_submitted"),
  v.literal("voided"),
  v.literal("void_rejected"),
  v.literal("cancel_released"),
  v.literal("void_released"),
);
export const rejectionItem = v.object({ code: v.union(v.string(), v.null()), message: v.string() });
/** The rejection of a resend, received at `at` and not yet proved to be the issuance's (#1405). */
export const nfeResendRejection = v.object({ ...rejectionItem.fields, at: v.number() });
/**
 * Why a request is held without a decision (#919): the authority answered something that neither
 * registers nor frees it, and only a person who checked the authority can end it. Written by the
 * worker with the answer; the operation keeps reconciling until it pauses.
 */
export const nfeEventHold = v.object({
  code: v.union(
    v.literal("NFE_EVENT_MISMATCH"),
    v.literal("NFE_VOIDING_CONFLICT"),
    v.literal("NFE_VOIDING_REJECTED_AFTER_RESEND"),
  ),
  rejections: v.array(rejectionItem),
  at: v.number(),
});
/**
 * The person's decision that ended a hold, with the evidence they declared (#919). Only the
 * actor's reference: the name is resolved from the membership when read, never copied here.
 */
export const nfeEventRelease = v.object({
  actor: v.string(),
  evidence: v.string(),
  heldCode: v.string(),
  at: v.number(),
});
/** The `code` of a request closed by a release: nothing registered here, a new request may follow. */
export const NFE_HOLD_RELEASED = "NFE_HOLD_RELEASED";
/** What the console shows of a hold and of its release; the REST views stay as they were. */
export const nfeEventDecisionView = v.object({
  hold: v.union(nfeEventHold, v.null()),
  release: v.union(
    v.object({
      evidence: v.string(),
      heldCode: v.string(),
      at: v.number(),
      /** The member who decided, while they still belong to the organization. */
      decidedBy: v.union(v.string(), v.null()),
    }),
    v.null(),
  ),
  /** The request's operation is paused. */
  paused: v.boolean(),
  /** Its last attempt ended on this hold: with `paused`, the only case a release accepts. */
  current: v.boolean(),
});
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
      // checkNfeRequest decides which group the item brings, by the profile's regime and the date.
      simplesActivity: v.optional(text),
      ibsCbsSimples: v.optional(
        v.object({
          cst: text,
          classification: text,
          ibsRate: text,
          ibsAmount: text,
          cbsRate: text,
          cbsAmount: text,
        }),
      ),
      ibsCbs: v.optional(
        v.object({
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
      ),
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
    ibsSimples: v.optional(text),
    cbsSimples: v.optional(text),
  }),
  freightMode: text,
  payments: v.array(v.object({ method: text, amount: text })),
  additionalInfo: v.optional(text),
});
export type NfeIssuanceInput = Infer<typeof nfeIssuanceInput>;

export const nfeProfileFields = {
  stateRegistration: v.string(),
  /** Código de regime tributário: "1" (Simples Nacional) or "3" (regime normal). */
  taxRegime: v.string(),
  /** Only in CRT 1: IBS and CBS by the regular regime (`tpRegimeIBSCBS` 1). Absent is no. */
  regularIbsCbs: v.optional(v.boolean()),
  series: v.string(),
  /** IBGE code of the issuer's municipality; its first two digits are the UF of the company. */
  cityCode: v.string(),
  phone: v.optional(v.string()),
};
export const nfeProfileView = v.object({
  stateRegistration: v.string(),
  taxRegime: v.string(),
  regularIbsCbs: v.boolean(),
  series: v.string(),
  cityCode: v.string(),
  phone: v.union(v.string(), v.null()),
  version: v.number(),
  updatedAt: v.number(),
});
/** One organization decodes at most this many logos per minute. */
export const NFE_LOGOS_PER_MINUTE = 10;
export const nfeLogoFields = {
  bytes: v.bytes(),
  sha256: v.string(),
  format: v.union(v.literal("png"), v.literal("jpeg")),
  width: v.number(),
  height: v.number(),
  size: v.number(),
};
export const nfeLogoView = v.object({ ...nfeLogoFields, updatedAt: v.number() });
export const nfeSequenceView = v.object({
  environment,
  series: v.string(),
  start: v.number(),
  /** Null once the last number of the series was reserved: the next issuance is refused. */
  next: v.union(v.number(), v.null()),
  locked: v.boolean(),
  startSetAt: v.union(v.number(), v.null()),
});

/** The first ID of a rehydrated row (ADR 0009, §6); absent otherwise. */
const originalIdField = { originalId: v.optional(v.string()) };
/**
 * A preserved XML of the issuance. `nfe`: the signed NFe sent to the authority. `nfe-proc`: the
 * NFe with the authority's protocol; for an authorization it is the original kept among the
 * documents (`documentArtifacts`), for a denial among the issuance's own artifacts.
 * `cancel-event`: a signed cancellation event; `cancel-proc`: the registered `procEventoNFe`, an
 * original of the documents. The id belongs to either table; the download resolves it inside
 * this issuance only. The voiding's XML is the console's (`nfeVoidingView`).
 */
/** One cancellation request of the issuance, newest first in the view. */
export const nfeCancellationView = v.object({
  id: v.id("nfeCancellations"),
  ...originalIdField,
  operationId: v.id("operations"),
  sequence: v.number(),
  state: nfeEventState,
  justification: v.string(),
  requestedAt: v.string(),
  protocol: v.union(nfeProtocolFields, v.null()),
  recoveredByConsult: v.boolean(),
  code: v.union(v.string(), v.null()),
  rejections: v.array(rejectionItem),
  createdAt: v.number(),
  updatedAt: v.number(),
});
/**
 * What an issuance shows of the voiding that holds its number: the state and the authority's
 * protocol, never the range, the justification nor the request, which may cover issuances of
 * other projects (they are the console's, `nfeVoidingView`).
 */
export const nfeIssuanceVoidingView = v.object({
  state: nfeEventState,
  protocol: v.union(nfeProtocolFields, v.null()),
  code: v.union(v.string(), v.null()),
});
/** A voiding request, as the console shows it to the company's members. */
export const nfeVoidingView = v.object({
  id: v.id("nfeVoidings"),
  ...originalIdField,
  operationId: v.id("operations"),
  operationState: v.string(),
  series: v.string(),
  first: v.number(),
  last: v.number(),
  state: nfeEventState,
  justification: v.string(),
  protocol: v.union(nfeProtocolFields, v.null()),
  duplicate: v.boolean(),
  code: v.union(v.string(), v.null()),
  rejections: v.array(rejectionItem),
  decision: nfeEventDecisionView,
  artifacts: v.array(
    v.object({
      id: v.string(),
      kind: v.union(v.literal("void-request"), v.literal("void-proc")),
      sha256: v.string(),
      size: v.number(),
      createdAt: v.number(),
    }),
  ),
  createdAt: v.number(),
  updatedAt: v.number(),
});
export const nfeArtifactView = v.object({
  id: v.string(),
  ...originalIdField,
  kind: v.union(
    v.literal("nfe"),
    v.literal("nfe-proc"),
    v.literal("cancel-event"),
    v.literal("cancel-proc"),
    v.literal("void-request"),
    v.literal("void-proc"),
  ),
  /** The cancellation request a `cancel-event` or `cancel-proc` belongs to. */
  cancellationId: v.union(v.id("nfeCancellations"), v.null()),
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
  /** The cancellation requests, newest first (#595). */
  cancellations: v.array(nfeCancellationView),
  voiding: v.union(nfeIssuanceVoidingView, v.null()),
  artifacts: v.array(nfeArtifactView),
  /** Present only when the oldest cancellation requests or their files were left out (#1350). */
  historyTruncated: v.optional(v.literal(true)),
  version: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
});
export type NfeIssuanceView = Infer<typeof nfeIssuanceView>;
/**
 * A row of the console's list: what its table shows. It reads no artifact, cancellation, voiding
 * or document, and the operation only while the label depends on it; the detail and the REST keep
 * the whole `nfeIssuanceView`.
 */
export const nfeIssuanceListView = v.object({
  id: v.id("nfeIssuances"),
  state: nfeIssuanceState,
  /** Only while `processing`: a final state is its own label. */
  operationState: v.union(v.string(), v.null()),
  series: v.string(),
  number: v.number(),
  issuedAt: v.string(),
  recipient: v.object({ cnpj: v.string(), name: v.string() }),
  invoiceAmount: v.string(),
  /**
   * As stored on the row, no read. The table shows the first code in every state on purpose: a
   * denied or voided issuance keeps the code of the answer that ended it. The console of before
   * this row reads `rejections[0]` too, so it stays.
   */
  rejections: v.array(rejectionItem),
});
export type NfeIssuanceListView = Infer<typeof nfeIssuanceListView>;
