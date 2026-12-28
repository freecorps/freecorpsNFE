import type { DpsLayout } from "@freecorps/fiscal-nfse";
import { DPS_LAYOUT_DEFAULT } from "@freecorps/fiscal-nfse/pure";
import { v, type Infer } from "convex/values";
import { exchangeQuote, exchangeReference, exchangeRounding } from "./nfseProfileValues";
import { environment } from "./projectValues";

/**
 * NFS-e issuance (ADR 0004, phase 2). Money and rates are exact decimal text; the snapshot is
 * frozen when the request is accepted and never rebuilt.
 *
 * Issuing needs `documents:issue` and cancelling `documents:cancel`: on the API key, in the
 * project's active grant for the company and environment, and for members in the project grant.
 * The task scope is checked again by `operations` on every attempt.
 */
export const ISSUE_SCOPE = "documents:issue" as const;
export const CANCEL_SCOPE = "documents:cancel" as const;
export const issueTask = {
  name: "documents.issue",
  workload: "issuance",
  scope: ISSUE_SCOPE,
  executor: "issuanceWorker:issue",
  reconciler: "issuanceWorker:reconcileIssue",
  checkpoint: "issuanceProcessing:checkpointIssue",
} as const;
/**
 * By task, the action `operationWorker.run` calls before the checkpoint, for what a mutation
 * cannot read: true when it did the checkpoint itself. By name and not in `taskSpec`, because the
 * operations already accepted keep the task they were stored with; and not in the executor,
 * because an issuance resumed with its answer stored never runs it (#1346).
 */
export const checkpointReaders: Record<string, string | undefined> = {
  [issueTask.name]: "issuanceWorker:adoptCaptured",
};
/**
 * Publication of the authorized NFS-e XML in `documents/1`, by the import's own functions, as the
 * NF-e of #593 (`nfeDocumentTask`). Only `issuanceProcessing.checkpointIssue` creates it, as a
 * continuation of the issuance, under the issuance's scope; `operations.reserve` never does.
 */
export const nfseDocumentTask = {
  name: "documents.issue_document",
  workload: "import",
  scope: ISSUE_SCOPE,
  executor: "importWorker:execute",
  reconciler: "importWorker:execute",
  checkpoint: "importProcessing:checkpoint",
  onSucceeded: "importProcessing:published",
} as const;
export const cancelTask = {
  name: "documents.cancel",
  workload: "issuance",
  scope: CANCEL_SCOPE,
  executor: "issuanceWorker:cancel",
  reconciler: "issuanceWorker:reconcileCancel",
  checkpoint: "issuanceProcessing:checkpointCancel",
} as const;
/**
 * A later read of the registered cancellation event (#1056), when the one made right after "evento
 * já registrado" did not serve it. It only reads the invoice's events: nothing is submitted. Only
 * `issuanceProcessing.startCancelEventRead` creates it, as a continuation of the cancellation.
 */
export const cancelEventTask = {
  name: "documents.cancel_event",
  workload: "issuance",
  scope: CANCEL_SCOPE,
  executor: "issuanceWorker:readCancelEvent",
  reconciler: "issuanceWorker:readCancelEvent",
  checkpoint: "issuanceProcessing:checkpointCancelEvent",
} as const;
/**
 * How long after the last read each new one waits (#1056). The authority already confirmed the
 * cancellation, so the event exists there: what is missing is it being served. After the last one
 * the document keeps saying that the cancellation is confirmed and unread.
 */
const HOUR = 3_600_000;
export const CANCEL_EVENT_READS = [HOUR, 24 * HOUR, 7 * 24 * HOUR, 30 * 24 * HOUR];
/**
 * Publication of the registered cancellation event in `documents/1`, as `nfseDocumentTask` does
 * for the authorized XML (#986). Under `documents:cancel`, the scope of the operation it
 * continues: a key that only cancels still publishes its event. Only
 * `issuanceProcessing.checkpointCancel` creates it.
 */
export const nfseCancelDocumentTask = {
  name: "documents.cancel_document",
  workload: "import",
  scope: CANCEL_SCOPE,
  executor: "importWorker:execute",
  reconciler: "importWorker:execute",
  checkpoint: "importProcessing:checkpoint",
  onSucceeded: "importProcessing:published",
} as const;

/**
 * Application version written in `verAplic` of the DPS and of the events. The XSD (TSVerAplic)
 * caps it at 20 characters: the 25-character value used before was refused with L9999.
 */
export const VER_APLIC = "freecorpsNFE/1";
export const SNAPSHOT_VERSION = "issuance-snapshot/1";
/** Currencies with a BACEN code known to the core package (comExt.tpMoeda). */
export const FOREIGN_CURRENCIES = ["USD", "CAD", "EUR", "GBP"] as const;

/**
 * Where the DPS goes. `simulated`: deterministic synthetic tax authority, no network, no
 * certificate. `producao-restrita`: the real restricted production of the target, chosen by
 * the deployment variable `FNFE_NFSE_SANDBOX_TRANSPORT` for the companies listed in
 * `FNFE_NFSE_RESTRICTED_COMPANIES` (`restrictedTransportAllowed`). `producao`: real production,
 * only for the `production` environment with the company gate open; the certificate vault still
 * refuses it, because no fiscal production deployment exists (phase 4).
 */
export const transportMode = v.union(
  v.literal("simulated"),
  v.literal("producao-restrita"),
  v.literal("producao"),
);
export type TransportMode = Infer<typeof transportMode>;
/** The `tpAmb` of the DPS: only real production is 1; the simulator stands for the restricted one. */
export const tpAmbOf = (transport: TransportMode) =>
  transport === "producao" ? (1 as const) : (2 as const);

/**
 * The XSD the DPS and the events of a note follow. The Sefin's produção restrita runs the NT 009
 * layout since 2026-10-20 and refused the production one with E1235 on 2026-11-02 (#197); its
 * package was republished on 2026-11-24 (indDest out of IBSCBS, vFatura in comExt) and on
 * 2026-12-08 (only `versao` 1.02), the same package the production took that day at `/v2`. The IMA
 * keeps the v1.01-20260209 layout, and so does the production of the Sefin at the old address:
 * layout and address go together, chosen at acceptance and frozen as `sefinApi`.
 * What a layout refuses at acceptance (`cnpjFitsLayout`, #1374) follows from here.
 */
export const dpsLayoutOf = (target: string, tpAmb: 1 | 2, sefinApi?: SefinApi): DpsLayout =>
  target !== "campinas-adn" && (tpAmb === 2 || sefinApi === "v2")
    ? "nfse-1.02-prodrest-20261208"
    : DPS_LAYOUT_DEFAULT;

/** The address of the production Sefin a note belongs to; absent, the old one (layout 1.01). */
export type SefinApi = "v2";
/**
 * The address frozen in an issuance's snapshot: its consultations, resends and cancellation never
 * follow a later change of the deployment, because each address only knows its own layout.
 */
export const sefinApiOf = (snapshot: string) =>
  (JSON.parse(snapshot) as { sefinApi?: SefinApi }).sefinApi;

const nationalTaker = v.object({
  kind: v.literal("national"),
  /** CPF (11) or CNPJ (14) digits; punctuation is accepted and removed. */
  document: v.string(),
  name: v.string(),
  email: v.optional(v.string()),
  address: v.object({
    /** IBGE code of the taker's municipality, 7 digits. */
    municipalityCode: v.string(),
    postalCode: v.string(),
    street: v.string(),
    number: v.string(),
    /** Address complement (`xCpl`), up to 156 characters. */
    complement: v.optional(v.string()),
    district: v.string(),
  }),
});
const foreignTaker = v.object({
  kind: v.literal("foreign"),
  /** Foreign tax id. Without it, `nifAbsence` explains why (1 waived, 2 not required). */
  nif: v.optional(v.string()),
  nifAbsence: v.optional(v.union(v.literal(1), v.literal(2))),
  name: v.string(),
  email: v.optional(v.string()),
  /**
   * The DPS XSD requires the whole foreign address (TCEnderExt and TCEndereco); the request is
   * refused without postal code, state, street, number or district. The validator keeps them
   * optional so that snapshots frozen before this rule still load.
   */
  address: v.object({
    /** ISO 3166-1 alpha-2. */
    country: v.string(),
    city: v.string(),
    postalCode: v.optional(v.string()),
    state: v.optional(v.string()),
    street: v.optional(v.string()),
    number: v.optional(v.string()),
    /** Address complement (`xCpl`), up to 156 characters. */
    complement: v.optional(v.string()),
    district: v.optional(v.string()),
  }),
});
export const issuanceTaker = v.union(nationalTaker, foreignTaker);
export const issuanceInput = v.object({
  /** `code` of an activity of the company's NFS-e profile. */
  activityCode: v.string(),
  /** Competence month, `AAAA-MM`. */
  competence: v.string(),
  /**
   * Civil date of the issue in Brasília, `AAAA-MM-DD`; today when absent. Also the PTAX reference,
   * unless the profile's exchange rule takes the invoice date.
   */
  issueDate: v.optional(v.string()),
  /**
   * Date of the invoice of an export, `AAAA-MM-DD`, not in the future (#381). Required when the
   * profile's exchange rule takes the invoice date as the PTAX reference, refused otherwise.
   */
  invoiceDate: v.optional(v.string()),
  /**
   * E-mail of the provider written in the DPS (`prest/email`). Optional when the NFS-e profile
   * holds one, which is then used; the request's e-mail wins when both exist.
   */
  issuerEmail: v.optional(v.string()),
  market: v.union(v.literal("domestic"), v.literal("export")),
  taker: issuanceTaker,
  description: v.string(),
  /** Service value in `currency`, decimal text with at most 2 places. Foreign: converted by PTAX. */
  amount: v.object({ currency: v.string(), value: v.string() }),
  /** ISS rate of the competence, percent as decimal text (`"2"`, `"2.0100"`). */
  issRate: v.optional(v.string()),
  /** ISS withheld by the taker (tpRetISSQN 2). */
  issWithheld: v.boolean(),
});
export type IssuanceInput = Infer<typeof issuanceInput>;

export const cancelReason = v.union(v.literal("1"), v.literal("2"), v.literal("9"));
export const issuanceState = v.union(
  v.literal("processing"),
  v.literal("authorized"),
  v.literal("rejected"),
  v.literal("cancelled"),
);
export const cancellationState = v.union(
  v.literal("processing"),
  v.literal("registered"),
  v.literal("rejected"),
);
export const rejectionItem = v.object({ code: v.union(v.string(), v.null()), message: v.string() });
/**
 * Exchange rule of the profile frozen in the snapshot at acceptance (#369), with every choice
 * made. Snapshots frozen before #369 carry none and convert by the default (sale, half-up, issue
 * date); those frozen before #381 carry no reference, which is the issue date.
 */
export const frozenExchangeRule = v.object({
  quote: exchangeQuote,
  rounding: exchangeRounding,
  reference: exchangeReference,
});
export type FrozenExchangeRule = Infer<typeof frozenExchangeRule>;
export const exchangeFields = v.object({
  currency: v.string(),
  /** Amount in the original currency, as frozen in the snapshot. */
  amount: v.string(),
  /** PTAX rate of the frozen rule (sale or purchase), 6 places. */
  rate: v.string(),
  /** Date of the bulletin used, `AAAA-MM-DD`. */
  quoteDate: v.string(),
  brlAmount: v.string(),
  source: v.union(v.literal("ptax-bcb"), v.literal("simulated")),
  frozenAt: v.number(),
});
export const artifactKind = v.union(
  v.literal("dps"),
  v.literal("nfse"),
  v.literal("cancel-request"),
  v.literal("cancel-event"),
  /** DANFSe in PDF rendered by the platform from the authorized XML (`nfse`). */
  v.literal("danfse"),
);
/**
 * What is stored: also the NFS-e the authority returned and the reader refused (#1373), kept as
 * evidence while the issuance waits. It is not an authorized invoice, so no view nor export has it.
 */
export const storedArtifactKind = v.union(...artifactKind.members, v.literal("nfse-refused"));
export const issuanceEventKind = v.union(
  v.literal("accepted"),
  v.literal("exchange_frozen"),
  v.literal("dps_saved"),
  v.literal("submitted"),
  v.literal("authorized"),
  v.literal("danfse_saved"),
  v.literal("danfse_failed"),
  v.literal("rejected"),
  v.literal("cancel_requested"),
  v.literal("cancel_submitted"),
  v.literal("cancelled"),
  v.literal("cancel_rejected"),
  /** "Evento já registrado" and the read of the events did not serve it (#1001). */
  v.literal("cancel_event_unread"),
  /** A later read served it (#1056). */
  v.literal("cancel_event_read"),
);

/** The first ID of a rehydrated issuance or artifact (ADR 0009, §6); absent otherwise. */
const originalIdField = { originalId: v.optional(v.string()) };
export const artifactView = v.object({
  id: v.id("issuanceArtifacts"),
  ...originalIdField,
  kind: artifactKind,
  sha256: v.string(),
  size: v.number(),
  signed: v.boolean(),
  createdAt: v.number(),
});
export const cancellationView = v.object({
  id: v.id("issuanceCancellations"),
  operationId: v.id("operations"),
  state: cancellationState,
  sequence: v.number(),
  reasonCode: cancelReason,
  reason: v.string(),
  code: v.union(v.string(), v.null()),
  rejections: v.array(rejectionItem),
  alreadyRegistered: v.boolean(),
  createdAt: v.number(),
  updatedAt: v.number(),
});
export const issuanceView = v.object({
  id: v.id("issuances"),
  ...originalIdField,
  organizationId: v.id("organizations"),
  projectId: v.id("projects"),
  companyId: v.id("companies"),
  environment,
  operationId: v.id("operations"),
  operationState: v.string(),
  state: issuanceState,
  transport: transportMode,
  target: v.string(),
  series: v.string(),
  number: v.number(),
  dpsId: v.string(),
  issueDate: v.string(),
  competence: v.string(),
  market: v.union(v.literal("domestic"), v.literal("export")),
  amount: v.object({ currency: v.string(), value: v.string() }),
  serviceBrl: v.union(v.string(), v.null()),
  /** Rule the conversion follows, frozen at acceptance; null for a service in reais. */
  exchangeRule: v.union(frozenExchangeRule, v.null()),
  /** Invoice date frozen at acceptance, when the rule takes it as the PTAX reference. */
  invoiceDate: v.union(v.string(), v.null()),
  exchange: v.union(exchangeFields, v.null()),
  accessKey: v.union(v.string(), v.null()),
  nfseNumber: v.union(v.string(), v.null()),
  documentId: v.union(v.id("fiscalDocuments"), v.null()),
  code: v.union(v.string(), v.null()),
  rejections: v.array(rejectionItem),
  /** By kind; those of the cancellation requests, newest first. */
  artifacts: v.array(artifactView),
  /** Present only when the files of the oldest cancellation requests were left out (#1350). */
  historyTruncated: v.optional(v.literal(true)),
  cancellation: v.union(cancellationView, v.null()),
  version: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
});
export type IssuanceView = Infer<typeof issuanceView>;
/**
 * A row of the console's list: what its table shows. It reads no artifact, and the operation and
 * the cancellation only where the state label depends on them; the detail and the REST keep the
 * whole `issuanceView`.
 */
export const issuanceListView = v.object({
  id: v.id("issuances"),
  state: issuanceState,
  /** Only while `processing`: a final state is its own label. */
  operationState: v.union(v.string(), v.null()),
  /** Of the last cancellation, only for an authorized issuance. */
  cancellation: v.union(
    v.object({
      state: cancellationState,
      /** Of the cancellation's operation, only while `processing`. */
      operationState: v.union(v.string(), v.null()),
    }),
    v.null(),
  ),
  transport: transportMode,
  target: v.string(),
  series: v.string(),
  number: v.number(),
  issueDate: v.string(),
  competence: v.string(),
  market: v.union(v.literal("domestic"), v.literal("export")),
  amount: v.object({ currency: v.string(), value: v.string() }),
  nfseNumber: v.union(v.string(), v.null()),
  code: v.union(v.string(), v.null()),
  /**
   * As stored on the row, no read: the table shows the first code of a rejected one. The console
   * of before this row reads `rejections[0]` too, so it stays.
   */
  rejections: v.array(rejectionItem),
  takerName: v.string(),
});
export type IssuanceListView = Infer<typeof issuanceListView>;
