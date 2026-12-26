import { v, type Infer } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { requirePlatformEnvironment } from "./environment";
import { internalAction, internalMutation } from "./_generated/server";
import { deliverMail } from "./lib/accountMail";
import { certificateHead } from "./lib/certificateAccess";
import {
  ALERT_MAIL_ATTEMPTS,
  ALERT_MAIL_HOURLY_LIMIT,
  ALERT_MAIL_RETRY_DELAY,
  SUPERVISION_INTERVAL,
  captureAlertDestination,
  raiseCaptureAlert,
  superviseCompany,
  supervisionFindings,
} from "./lib/captureSupervision";
import {
  CAPTURE_HOUR,
  captureAlertDelivery,
  captureAlertKind,
  captureBatchMode,
  captureMode,
  captureService,
  captureState,
} from "./lib/captureValues";
import { currentBatch, sourceEnd } from "./lib/captureCore";
import {
  UNEXPLAINED_STOP,
  integrationTodo,
  knownCaptureCode,
  stopMessage,
  type CaptureAction,
} from "./lib/captureMessages";
import { originOf } from "./lib/operationAccess";
import { baseEnvironment } from "./lib/environmentAccess";
import {
  captureFiscalHalted,
  captureRelease,
  fiscalCaptureEnabled,
} from "./lib/fiscalCaptureRelease";
import { DAY } from "./lib/operationalAudit";
import { closureOf } from "./lib/organizationClosure";

/**
 * The periodic check of a released company's production capture (#422,
 * `lib/captureSupervision.ts`). Each run consumes its generation, records what it finds as
 * Freecorps alerts (once per finding) and schedules the next run; a duplicate or stale run finds
 * another generation and does nothing. Withdrawn, purged, closed or off the hosted site, the
 * company stops being checked until a new release arms it again.
 *
 * The evaluation runs as a subtransaction (`evaluate`) with its own limits: an unexpected record,
 * a parse error or a read past the cap rolls back only it. The run still schedules the next one
 * and records the failure as a `capture_supervisor_error` log line and one `supervisor` alert per
 * failing streak, so the chain never stops in silence.
 */
export const check = internalMutation({
  args: { companyId: v.id("companies"), generation: v.number() },
  returns: v.null(),
  handler: async (ctx, { companyId, generation }) => {
    const row = await ctx.db
      .query("captureSupervision")
      .withIndex("by_companyId", (q) => q.eq("companyId", companyId))
      .unique();
    if (!row || row.generation !== generation) return null;
    const now = Date.now();
    const next = generation + 1;
    let outcome: "stop" | "checked" | "failed";
    let error = "";
    try {
      outcome = await ctx.runMutation(
        internal.captureSupervisor.evaluate,
        { companyId, organizationId: row.organizationId, now },
        { transactionLimits: EVALUATION_LIMITS },
      );
    } catch (thrown) {
      outcome = "failed";
      error = redactedError(thrown);
    }
    if (outcome === "stop") {
      await ctx.db.patch("captureSupervision", row._id, {
        generation: next,
        scheduledId: undefined,
        checkedAt: now,
        failingSince: undefined,
      });
      return null;
    }
    const scheduledId = await ctx.scheduler.runAfter(
      SUPERVISION_INTERVAL,
      internal.captureSupervisor.check,
      { companyId, generation: next },
    );
    const failingSince = outcome === "failed" ? (row.failingSince ?? generation) : undefined;
    await ctx.db.patch("captureSupervision", row._id, {
      generation: next,
      scheduledId,
      checkedAt: now,
      failingSince,
    });
    if (failingSince === undefined) return null;
    const signal = {
      organizationId: row.organizationId,
      companyId,
      generation,
      failingSince,
    };
    console.error(JSON.stringify({ type: "capture_supervisor_error", ...signal, error }));
    try {
      await ctx.runMutation(internal.captureSupervisor.reportFailure, signal);
    } catch (thrown) {
      console.error(
        JSON.stringify({
          type: "capture_supervisor_error",
          ...signal,
          stage: "alert",
          error: redactedError(thrown),
        }),
      );
    }
    return null;
  },
});

/** What one evaluation may consume, far above a company's few records, below the run's budget. */
const EVALUATION_LIMITS = {
  documentsRead: 1000,
  documentsWritten: 50,
  functionsScheduled: 20,
};
/** The error of a failed run for the log: one bounded line, with any CNPJ-shaped digits masked. */
function redactedError(thrown: unknown) {
  const message = thrown instanceof Error ? `${thrown.name}: ${thrown.message}` : String(thrown);
  return message
    .replace(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/g, "[cnpj]")
    .replace(/\s+/g, " ")
    .slice(0, 300);
}

/**
 * The evaluation of one run of `check`, called only by it as a subtransaction: `stop` when the
 * company is no longer supervised; otherwise it raises the alerts of what it finds.
 */
export const evaluate = internalMutation({
  args: { companyId: v.id("companies"), organizationId: v.id("organizations"), now: v.number() },
  returns: v.union(v.literal("stop"), v.literal("checked")),
  handler: async (ctx, { companyId, organizationId, now }) => {
    const company = await ctx.db.get("companies", companyId);
    const release = company ? await captureRelease(ctx, company) : null;
    if (
      !company ||
      company.organizationId !== organizationId ||
      !release?.released ||
      baseEnvironment() !== "sandbox" ||
      (await closureOf(ctx, company.organizationId))
    )
      return "stop";
    for (const finding of await supervisionFindings(ctx, company, now))
      await raiseCaptureAlert(ctx, company, finding);
    return "checked";
  },
});

/** The alert of a failing check: one per streak of failed runs, which `failingSince` names. */
export const reportFailure = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    generation: v.number(),
    failingSince: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { organizationId, companyId, failingSince }) => {
    await raiseCaptureAlert(
      ctx,
      { _id: companyId, organizationId },
      {
        kind: "supervisor",
        key: `supervisor:${companyId}:${failingSince}`,
        code: "SUPERVISION_FAILED",
      },
    );
    return null;
  },
});

/**
 * The last batch of a stream (#274): mode, cStat, the NSU asked and the source's `ultNSU` and
 * `maxNSU`, which tell a harmless 589 from a gap. NSUs, never the CNPJ.
 */
const batchSummary = v.object({
  // Always a stream's batch (its current operation's), never a key recovery's: the wider mode
  // and the nullable NSU only follow the table (#548).
  mode: captureBatchMode,
  status: v.union(v.string(), v.null()),
  requestNsu: v.union(v.string(), v.null()),
  lastNsu: v.union(v.string(), v.null()),
  maxNsu: v.union(v.string(), v.null()),
});
function summaryOf(batch: Doc<"captureBatches"> | null): Infer<typeof batchSummary> | null {
  return batch
    ? {
        mode: batch.mode,
        status: batch.status ?? null,
        requestNsu: batch.requestNsu ?? null,
        lastNsu: batch.lastNsu ?? null,
        maxNsu: batch.maxNsu ?? null,
      }
    : null;
}

/** Companies the internal view reads, far above the releases expected. */
const SURVEY_LIMIT = 100;
/** Recent alerts shown per company. */
const SURVEY_ALERTS = 10;
const surveyAlert = v.object({
  kind: captureAlertKind,
  code: v.union(v.string(), v.null()),
  days: v.union(v.number(), v.null()),
  delivery: captureAlertDelivery,
  createdAt: v.number(),
});
const surveyCompany = v.object({
  organizationId: v.id("organizations"),
  companyId: v.id("companies"),
  name: v.string(),
  release: v.union(v.literal("released"), v.literal("withdrawn"), v.literal("blocked")),
  minIntervalHours: v.number(),
  releaseUpdatedAt: v.number(),
  stream: v.union(
    v.null(),
    v.object({
      id: v.id("captureStreams"),
      state: captureState,
      code: v.union(v.string(), v.null()),
      lastSuccessAt: v.union(v.number(), v.null()),
      lastAttemptAt: v.union(v.number(), v.null()),
      nextAllowedAt: v.number(),
      operationState: v.union(v.string(), v.null()),
      recovering: v.boolean(),
      /** Where the stream is and its operation's last batch (#274). */
      mode: captureMode,
      checkpoint: v.string(),
      sourceEnd: v.boolean(),
      lastBatch: v.union(v.null(), batchSummary),
    }),
  ),
  certificate: v.union(v.null(), v.object({ own: v.boolean(), notAfter: v.number() })),
  supervision: v.object({
    armed: v.boolean(),
    checkedAt: v.union(v.number(), v.null()),
    /** The last runs failed to evaluate the company (`capture_supervisor_error`). */
    failing: v.boolean(),
  }),
  alerts: v.array(surveyAlert),
  /** Why part of the company could not be read, or null. */
  error: v.union(v.string(), v.null()),
});
const surveyValue = v.object({
  deployment: v.object({
    captureFiscal: v.boolean(),
    transport: v.boolean(),
    halted: v.boolean(),
    alertDestination: v.union(v.literal("email"), v.literal("unconfigured")),
  }),
  companies: v.array(surveyCompany),
  truncated: v.boolean(),
  /** Released companies whose check this call armed, because none was scheduled. */
  armed: v.number(),
  /** Alerts of the last 30 days on the deployment, by kind and code: the metric. */
  recent: v.array(v.object({ kind: captureAlertKind, code: v.string(), count: v.number() })),
  /** Alerts of the same 30 days whose e-mail the hourly ceiling held back. */
  suppressed: v.number(),
  recentPartial: v.boolean(),
});
const RECENT_LIMIT = 1000;

/**
 * Internal view of the site's fiscal capture for Freecorps (#422), read by
 * `scripts/deploy/capture-release.mjs list`: each company that has a release record (released, withdrawn
 * or blocked) with its stream, last query, code, certificate, interval and recent alerts, plus the
 * deployment switches. It is a mutation for one reason: a released company without a scheduled
 * check (released before the supervisor existed, for instance) gets it armed here. It never
 * queries the source nor changes a release, a stream or a customer record. Ids and the company's
 * name; never the CNPJ.
 */
export const survey = internalMutation({
  args: {},
  returns: surveyValue,
  handler: async (ctx) => {
    const now = Date.now();
    const releases = await ctx.db.query("captureReleases").take(SURVEY_LIMIT + 1);
    const companies: Infer<typeof surveyCompany>[] = [];
    let armed = 0;
    for (const release of releases.slice(0, SURVEY_LIMIT)) {
      const company = await ctx.db.get("companies", release.companyId);
      if (!company || company.organizationId !== release.organizationId) continue;
      if (
        release.released &&
        baseEnvironment() === "sandbox" &&
        !(await closureOf(ctx, company.organizationId)) &&
        (await superviseCompany(ctx, company))
      )
        armed++;
      // One company's unexpected record must not take the list down with it: what failed to
      // read is shown empty, with the error, and the other companies are listed.
      let stream: Doc<"captureStreams"> | null = null;
      let op: Doc<"operations"> | null = null;
      let batch: Doc<"captureBatches"> | null = null;
      let cert: Doc<"certificates"> | null = null;
      let supervision: Doc<"captureSupervision"> | null = null;
      let scheduled = false;
      let alerts: Doc<"captureAlerts">[] = [];
      let error: string | null = null;
      try {
        supervision = await ctx.db
          .query("captureSupervision")
          .withIndex("by_companyId", (q) => q.eq("companyId", company._id))
          .unique();
        const job = supervision?.scheduledId
          ? await ctx.db.system.get("_scheduled_functions", supervision.scheduledId)
          : null;
        scheduled = job?.state.kind === "pending" || job?.state.kind === "inProgress";
        alerts = await ctx.db
          .query("captureAlerts")
          .withIndex("by_companyId_and_createdAt", (q) => q.eq("companyId", company._id))
          .order("desc")
          .take(SURVEY_ALERTS);
        stream = await ctx.db
          .query("captureStreams")
          .withIndex("by_companyId_and_environment_and_service", (q) =>
            q
              .eq("companyId", company._id)
              .eq("environment", "production")
              .eq("service", "nfe-distribution"),
          )
          .first();
        op = stream?.operationId ? await ctx.db.get("operations", stream.operationId) : null;
        batch = stream ? await currentBatch(ctx, stream) : null;
        const head = await certificateHead(ctx, company._id);
        cert = head?.activeId ? await ctx.db.get("certificates", head.activeId) : null;
      } catch (thrown) {
        error = redactedError(thrown);
      }
      companies.push({
        organizationId: company.organizationId,
        companyId: company._id,
        name: company.name,
        release: release.released ? "released" : release.blocked ? "blocked" : "withdrawn",
        minIntervalHours: release.minIntervalHours,
        releaseUpdatedAt: release.updatedAt,
        stream:
          stream && stream.organizationId === company.organizationId
            ? {
                id: stream._id,
                state: stream.state,
                code: stream.code ?? null,
                lastSuccessAt: stream.lastSuccessAt ?? null,
                lastAttemptAt: stream.lastAttemptAt ?? null,
                nextAllowedAt: stream.nextAllowedAt,
                operationState: op?.state ?? null,
                recovering: !!stream.recovery,
                mode: stream.mode,
                checkpoint: stream.checkpoint,
                sourceEnd: sourceEnd(stream, batch),
                lastBatch: summaryOf(batch),
              }
            : null,
        certificate: cert?.metadata
          ? {
              own:
                cert.companyId === company._id &&
                cert.state === "active" &&
                cert.metadata.cnpj === company.cnpj,
              notAfter: cert.metadata.notAfter,
            }
          : null,
        supervision: {
          armed: scheduled,
          checkedAt: supervision?.checkedAt ?? null,
          failing: supervision?.failingSince !== undefined,
        },
        alerts: alerts.map((alert) => ({
          kind: alert.kind,
          code: alert.code ?? null,
          days: alert.days ?? null,
          delivery: alert.delivery,
          createdAt: alert.createdAt,
        })),
        error,
      });
    }
    const recentRows = await ctx.db
      .query("captureAlerts")
      .withIndex("by_createdAt", (q) => q.gte("createdAt", now - 30 * DAY))
      .take(RECENT_LIMIT + 1);
    const counts = new Map<
      string,
      { kind: Doc<"captureAlerts">["kind"]; code: string; count: number }
    >();
    let suppressed = 0;
    for (const alert of recentRows.slice(0, RECENT_LIMIT)) {
      if (alert.delivery === "suppressed") suppressed++;
      const code = alert.code ?? (alert.days !== undefined ? `${alert.days}d` : "");
      const key = `${alert.kind}:${code}`;
      const entry = counts.get(key) ?? { kind: alert.kind, code, count: 0 };
      entry.count++;
      counts.set(key, entry);
    }
    return {
      deployment: {
        captureFiscal: fiscalCaptureEnabled(),
        transport: requirePlatformEnvironment().captureTransport === "sefaz",
        halted: await captureFiscalHalted(ctx),
        alertDestination: captureAlertDestination()
          ? ("email" as const)
          : ("unconfigured" as const),
      },
      companies,
      truncated: releases.length > SURVEY_LIMIT,
      armed,
      recent: [...counts.values()].sort((a, b) => b.count - a.count),
      suppressed,
      recentPartial: recentRows.length > RECENT_LIMIT,
    };
  },
});

/**
 * The alert's stream when its e-mail is claimed (#274), for what to do and the technical details:
 * mode, checkpoint, source window and the last batch's NSUs, which tell a harmless 589 from a gap.
 * NSUs and dates, never the CNPJ.
 */
const mailStream = v.object({
  service: captureService,
  checkpoint: v.string(),
  mode: captureMode,
  nextAllowedAt: v.number(),
  lastSuccessAt: v.union(v.number(), v.null()),
  /** The source's last known `maxNSU` (`sourceMaxNsu`), null before an answer gave it. */
  sourceMaxNsu: v.union(v.string(), v.null()),
  /**
   * Everything the source held at the last answered query was received: the checkpoint is its
   * `maxNSU` and no gap is open. Only then does no pending document predate that query.
   */
  caughtUp: v.boolean(),
  /** Its `SOURCE_589` found nothing after the checkpoint (`sourceEnd`). */
  sourceEnd: v.boolean(),
  /** Who resumes it: the console, or the integration that activated it, by the API (#607). */
  origin: v.union(v.literal("console"), v.literal("integration")),
  batch: v.union(v.null(), batchSummary),
});
const mailAlert = v.object({
  kind: captureAlertKind,
  code: v.union(v.string(), v.null()),
  days: v.union(v.number(), v.null()),
  streamState: v.union(captureState, v.null()),
  organizationId: v.id("organizations"),
  companyId: v.id("companies"),
  streamId: v.union(v.id("captureStreams"), v.null()),
  /** The operation of an operation alert (#667). */
  operationId: v.optional(v.id("operations")),
  createdAt: v.number(),
  stream: v.union(v.null(), mailStream),
  /** Which e-mail of the alert this is (#693): 1, or 2 on the retry of a `failed` one. */
  attempt: v.optional(v.number()),
});

/**
 * Takes an alert's e-mail for delivery, once: only a `pending` alert, or, with `retry`, a `failed`
 * one that has not used its `ALERT_MAIL_ATTEMPTS` (#693). Never a `sent`, `uncertain` or
 * `suppressed` one. Only while the deployment handed fewer than `ALERT_MAIL_HOURLY_LIMIT` e-mails
 * to the provider in the last hour; past that it is `suppressed`, still logged and listed. A mass
 * event (the transport removed for every company, say) is one line per company in the log, not a
 * mailbox flood.
 */
export const claimAlert = internalMutation({
  args: { alertId: v.id("captureAlerts"), retry: v.optional(v.boolean()) },
  returns: v.union(v.null(), mailAlert),
  handler: async (ctx, { alertId, retry }) => {
    const alert = await ctx.db.get("captureAlerts", alertId);
    if (!alert) return null;
    // A `failed` alert had one e-mail, even one claimed before `attempts` existed.
    const attempt = (alert.attempts ?? (alert.delivery === "failed" ? 1 : 0)) + 1;
    const due =
      alert.delivery === "pending" ||
      (retry === true && alert.delivery === "failed" && attempt <= ALERT_MAIL_ATTEMPTS);
    if (!due) return null;
    // The destination removed between the alert and its turn: it stays listed and logged.
    if (!captureAlertDestination()) {
      await ctx.db.patch("captureAlerts", alertId, { delivery: "unconfigured" });
      return null;
    }
    const now = Date.now();
    // The capture's alerts and the operations' (#667) have a ceiling each, so a burst of paused
    // operations never holds back the e-mail of a production capture's attention.
    const family = OPERATION_KINDS.includes(alert.kind);
    const recent = await ctx.db
      .query("captureAlerts")
      .withIndex("by_sentAt", (q) => q.gt("sentAt", now - CAPTURE_HOUR))
      .take(2 * ALERT_MAIL_HOURLY_LIMIT);
    const sameFamily = recent.filter((sent) => OPERATION_KINDS.includes(sent.kind) === family);
    if (sameFamily.length >= ALERT_MAIL_HOURLY_LIMIT) {
      await ctx.db.patch("captureAlerts", alertId, { delivery: "suppressed" });
      console.warn(
        JSON.stringify({ type: "capture_alert_delivery", alertId, delivery: "suppressed" }),
      );
      return null;
    }
    await ctx.db.patch("captureAlerts", alertId, {
      delivery: "sending",
      sentAt: now,
      attempts: attempt,
    });
    const stream = alert.streamId ? await ctx.db.get("captureStreams", alert.streamId) : null;
    const own =
      stream?.organizationId === alert.organizationId && stream.companyId === alert.companyId;
    const batch = own ? await currentBatch(ctx, stream) : null;
    return {
      kind: alert.kind,
      code: alert.code ?? null,
      days: alert.days ?? null,
      streamState: alert.streamState ?? null,
      organizationId: alert.organizationId,
      companyId: alert.companyId,
      streamId: alert.streamId ?? null,
      ...(alert.operationId ? { operationId: alert.operationId } : {}),
      createdAt: alert.createdAt,
      attempt,
      stream: own
        ? {
            service: stream.service,
            checkpoint: stream.checkpoint,
            mode: stream.mode,
            nextAllowedAt: stream.nextAllowedAt,
            lastSuccessAt: stream.lastSuccessAt ?? null,
            sourceMaxNsu: stream.sourceMaxNsu ?? null,
            caughtUp:
              stream.sourceMaxNsu === stream.checkpoint &&
              !stream.recovery &&
              !(stream.sourceCursor && stream.sourceCursor > stream.checkpoint),
            sourceEnd: sourceEnd(stream, batch),
            // The kind only: an integration's name is the customer's.
            origin: (await originOf(ctx, stream)).kind,
            batch: summaryOf(batch),
          }
        : null,
    };
  },
});

/**
 * Records how the e-mail ended. A `failed` one the provider refused with nothing sent
 * (`nothingSent`) gets one retry `ALERT_MAIL_RETRY_DELAY` later while it has attempts left (#693);
 * the retry passes the hourly ceiling again. `sent` and `uncertain` end the alert's e-mail.
 */
export const finishAlert = internalMutation({
  args: {
    alertId: v.id("captureAlerts"),
    delivery: v.union(v.literal("sent"), v.literal("failed"), v.literal("uncertain")),
    nothingSent: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, { alertId, delivery, nothingSent }) => {
    const alert = await ctx.db.get("captureAlerts", alertId);
    if (alert?.delivery !== "sending") return null;
    await ctx.db.patch("captureAlerts", alertId, { delivery });
    if (
      delivery === "failed" &&
      nothingSent === true &&
      (alert.attempts ?? 1) < ALERT_MAIL_ATTEMPTS
    )
      await ctx.scheduler.runAfter(ALERT_MAIL_RETRY_DELAY, internal.captureSupervisor.deliver, {
        alertId,
        retry: true,
      });
    return null;
  },
});

const kindTitle: Record<Doc<"captureAlerts">["kind"], string> = {
  attention: "Captura em atenção",
  stalled: "Captura ativa parada",
  quiet: "Captura sem consulta",
  gap: "Lacuna perto de 90 dias",
  certificate: "Certificado A1 vencendo",
  supervisor: "Verificação da captura falhou",
  operation_paused: "Operação pausada",
  operation_stalled: "Operação parada",
};

/** The public repository: the runbook and the workflow the e-mail links to. */
const REPOSITORY = "https://github.com/freecorps/freecorpsNFE";
export const RUNBOOK = "docs/operacao/captura-fiscal.md";
/** Where the operation alerts (#667) are explained: the operations' own document. */
export const OPERATIONS_RUNBOOK = "docs/plataforma/OPERATIONS.md";
const OPERATION_KINDS: readonly Doc<"captureAlerts">["kind"][] = [
  "operation_paused",
  "operation_stalled",
];
/** The document of an alert's runbook section: the capture's, or the operations' (#667). */
export function runbookFile(alert: Pick<Infer<typeof mailAlert>, "kind">) {
  return OPERATION_KINDS.includes(alert.kind) ? OPERATIONS_RUNBOOK : RUNBOOK;
}
const WORKFLOW = `${REPOSITORY}/actions/workflows/capture-fiscal.yml`;
/** The runbook section of each alert: by code for an attention, by kind otherwise. */
export function runbookAnchor(alert: Pick<Infer<typeof mailAlert>, "kind" | "code">) {
  if (alert.kind === "attention")
    return alert.code === "SOURCE_589"
      ? "589-consulta-além-do-último-documento"
      : alert.code === "SOURCE_CONSUMPTION_BLOCKED"
        ? "656-e-esperas"
        : alert.code === "RECONCILIATION_UNAVAILABLE"
          ? "lacuna-na-captura-419"
          : "captura-em-atenção";
  if (alert.kind === "gap") return "lacuna-na-captura-419";
  if (alert.kind === "certificate") return "renovação-do-a1-da-empresa";
  if (OPERATION_KINDS.includes(alert.kind)) return "varredura-e-alertas-de-operação";
  return "alertas-da-captura";
}

/** A date and time in Brasília, which has had no daylight saving time since 2019 (UTC−3). */
function brasilia(at: number) {
  const iso = new Date(at - 3 * CAPTURE_HOUR).toISOString();
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)} (horário de Brasília)`;
}

/** Who acts on an attention, by what solves its cause (`CaptureAction`), for the on-call. */
const whoActs: Record<CaptureAction, string> = {
  resume:
    "a empresa. Um Proprietário, Administrador ou Operador retoma no painel; numa captura criada por um projeto, o sistema desse projeto retoma pela API.",
  certificate: "a empresa, enviando ou ativando o A1 próprio em Certificado.",
  usage: "a organização e a Freecorps: plano, cota ou inventário de capacidade.",
  transfer: "a empresa, com o código de transferência da organização que tem a captura.",
  release: "a empresa. Um Proprietário ou Administrador, na aba Captura da empresa no painel.",
  support: "a Freecorps. O plantão investiga antes de qualquer retomada.",
  environment: "ninguém: este ambiente não consulta a Receita.",
  wait: "ninguém: a captura continua sozinha.",
  none: "ninguém.",
};

/** What the other kinds mean, as the runbook's table says it ("Alertas da captura"). */
function kindGuide(alert: Infer<typeof mailAlert>) {
  switch (alert.kind) {
    case "quiet":
      return {
        what: `A captura está sem consulta respondida há ${alert.days} dias, inclusive se estiver pausada.`,
        risk: "Ainda não. Aos 60 dias sem consulta, a Receita pode suspender a geração de NSU do CNPJ.",
        who: "a empresa, avisada pela Freecorps.",
        todo: "Avise a empresa: ela retoma a captura no painel ou desliga a captura de NF-e.",
      };
    case "gap":
      return {
        what: `A captura tem uma lacuna aberta há ${alert.days} dias desde a última consulta respondida.`,
        risk: "Sim, em breve. A Receita guarda cada documento por 90 dias, e a lacuna chega perto disso.",
        who: "a Freecorps confere a recuperação; o que passar dos 90 dias só volta com a decisão da empresa.",
        todo: "Confira a recuperação da lacuna na lista e no runbook.",
      };
    case "certificate":
      return {
        what:
          alert.days === 0
            ? "A empresa não tem A1 próprio ativo e válido."
            : `O A1 da empresa vence em até ${alert.days} dias.`,
        risk: "Ainda não. Sem A1 válido a captura para; a Receita guarda cada documento por 90 dias.",
        who: "a empresa.",
        todo: "Avise a empresa para enviar o A1 novo; a captura volta sozinha quando um A1 próprio for ativado.",
      };
    case "stalled":
      return {
        what: "A captura está ativa, mas a consulta dela não avança. Isso não deveria acontecer.",
        risk: null,
        who: "a Freecorps.",
        todo: "Investigue pela referência do stream em Operação e suporte da organização e abra uma issue com os ids abaixo; não edite o stream.",
      };
    case "supervisor":
      return {
        what: "A verificação periódica da empresa falhou. Ela continua agendada.",
        risk: "Não por esta falha, mas enquanto ela durar a verificação não acha outros problemas da captura.",
        who: "a Freecorps.",
        todo: "Procure capture_supervisor_error no log do Convex pelo id da empresa e abra uma issue com a linha; não edite registros.",
      };
    case "operation_paused":
      return {
        what: "Uma operação pausou porque o protocolo desistiu dela: esgotou as tentativas, o orçamento de recuperação, ou ficou com efeito incerto sem reconciliação. Ela só volta com uma pessoa.",
        risk: "Depende do tipo: uma emissão ou importação pausada não chega ao resultado até alguém retomar.",
        who: "a Freecorps confere a causa; a retomada é de quem pode operar a empresa, no painel ou pela API.",
        todo: "Abra a operação pelo id em Operação e suporte da organização. Com efeito incerto, a retomada reconcilia antes de qualquer reenvio; não edite a operação.",
      };
    case "operation_stalled":
      return {
        what: "A varredura de recuperação achou uma operação muito depois da data em que o watchdog dela devia ter voltado. Ela já foi recuperada, sem repetir efeito incerto. Isso não deveria acontecer.",
        risk: null,
        who: "a Freecorps.",
        todo: "Procure operation_stalled no log do Convex pelo id da operação e abra uma issue com a linha; não edite a operação.",
      };
    case "attention":
      return null;
  }
}

/** The opening clause of a reason, for the subject: up to its first pause or "(código …)". */
function headline(reason: string) {
  const cut = reason.search(/ \(código|[.:,;] /);
  return (cut < 0 ? reason : reason.slice(0, cut)).replace(/\.$/, "");
}

/**
 * The text of an alert e-mail (#274): first what happened, whether a document is at risk, who acts,
 * what to do and from when, in the words the console shows for the same code (`captureMessages`);
 * then links and the technical details. Ids, codes, NSUs and dates, never the CNPJ or the
 * company's name.
 */
export function alertMail(alert: Infer<typeof mailAlert>) {
  const stream = alert.stream;
  const opensAt = stream?.nextAllowedAt ?? null;
  const later = opensAt !== null && opensAt > alert.createdAt;
  const lastAnswer = stream?.lastSuccessAt ?? null;
  // The ADN's queue (ADR 0018) has no known deadline: none of the NF-e's is said of it.
  const nfse = stream?.service === "nfse-distribution";
  const of = nfse ? "o ADN" : "a Receita";
  const keeps =
    "A captura guarda o ponto em que parou, e nada recebido se perde. A Receita guarda cada documento por 90 dias depois de recebê-lo";
  // Only a stream that had received everything at its last answered query bounds the risk by
  // that date: a queue or a gap still at the source may hold older documents (#274).
  const defaultRisk = nfse
    ? "Ainda não. A captura guarda o ponto em que parou, e nada recebido se perde. Não se conhece prazo de guarda da fila do ADN."
    : lastAnswer !== null && stream?.caughtUp
      ? `Ainda não. ${keeps}; a captura estava em dia na última consulta respondida, em ${brasilia(lastAnswer)}, então nenhum documento ainda não recebido sai dela antes de ${brasilia(lastAnswer + 90 * DAY)}.`
      : `Talvez. ${keeps}, e pode haver documentos nela que a captura ainda não recebeu, numa fila ou numa lacuna. Os mais antigos podem sair antes da retomada: veja a lista.`;
  let what: string, risk: string, who: string, todo: string, when: string | null, title: string;
  const guide = kindGuide(alert);
  if (guide) {
    ({ what, who, todo } = guide);
    risk = guide.risk ?? defaultRisk;
    when = null;
    title = kindTitle[alert.kind];
  } else {
    const known = alert.code !== null && knownCaptureCode(alert.code, true, stream?.service);
    const message =
      stopMessage(
        { code: alert.code, sourceEnd: stream?.sourceEnd, service: stream?.service },
        true,
      ) ?? UNEXPLAINED_STOP;
    what = known
      ? message.reason
      : "A captura parou com um código que o catálogo ainda não descreve.";
    risk = message.risk ?? defaultRisk;
    who = whoActs[message.action];
    // The console's "O que fazer", for an integration's capture too (`forOrigin`, #607).
    const shown =
      (stream?.origin === "integration"
        ? integrationTodo(
            message,
            { kind: "integration", integration: null },
            message.afterResume,
            stream?.service,
          )
        : null) ?? message.todo;
    todo =
      message.action === "support" || !known
        ? "Siga o runbook abaixo antes de qualquer retomada. No painel, a empresa lê que deve falar com o suporte."
        : `${shown ?? "Nada."} (É o que a empresa lê no painel.)`;
    when =
      opensAt === null
        ? null
        : message.action === "wait"
          ? later
            ? `a captura volta a consultar sozinha a partir de ${brasilia(opensAt)}.`
            : "a captura já pode consultar."
          : message.action === "resume"
            ? later
              ? `pode retomar a partir de ${brasilia(opensAt)}, quando termina a espera ${nfse ? "do ADN" : "da Receita"}.`
              : "já pode retomar."
            : later
              ? `${of} aceita a próxima consulta a partir de ${brasilia(opensAt)}.`
              : `${of} já aceita a próxima consulta.`;
    title = `${kindTitle.attention}${known ? `: ${headline(message.reason)}` : ""}`;
  }
  const subject = `[Freecorps Fiscal] ${nfse ? "NFS-e: " : ""}${title}${alert.code ? ` (${alert.code})` : ""}`;
  const runbook = encodeURI(
    `${REPOSITORY}/blob/main/${runbookFile(alert)}#${runbookAnchor(alert)}`,
  );
  const batch = stream?.batch ?? null;
  const text = [
    what,
    "",
    `Risco para documentos: ${risk}`,
    `Quem age: ${who}`,
    `O que fazer: ${todo}`,
    ...(when ? [`A partir de quando: ${when}`] : []),
    "",
    `Runbook: ${runbook}`,
    `Lista das empresas: ${WORKFLOW} (operação list)`,
    "",
    "Detalhes técnicos",
    `Tipo: ${alert.kind}`,
    `Código: ${alert.code ?? "-"}`,
    `Situação do stream: ${alert.streamState ?? "-"}`,
    `Organização: ${alert.organizationId}`,
    `Empresa: ${alert.companyId}`,
    `Stream: ${alert.streamId ?? "-"}${nfse ? " (NFS-e)" : ""}`,
    ...(alert.operationId ? [`Operação: ${alert.operationId}`] : []),
    `Registrado em: ${brasilia(alert.createdAt)}`,
    ...(stream
      ? [
          `No envio: modo ${stream.mode}, checkpoint ${stream.checkpoint}, maxNSU conhecido ${stream.sourceMaxNsu ?? "-"}, captura ativada ${stream.origin === "console" ? "pelo painel" : "por um projeto"}`,
          `Próxima consulta permitida: ${brasilia(stream.nextAllowedAt)}`,
          `Última consulta respondida: ${lastAnswer !== null ? brasilia(lastAnswer) : "-"}`,
          batch
            ? `Último lote: ${batch.mode}, cStat ${batch.status ?? "-"}, NSU pedido ${batch.requestNsu}, ultNSU ${batch.lastNsu ?? "-"}, maxNSU ${batch.maxNsu ?? "-"}`
            : "Último lote: -",
          ...(alert.code === "SOURCE_589"
            ? [
                `Fim da fila confirmado (589 no NSU seguinte ao checkpoint, ultNSU e maxNSU no checkpoint ou zerados, sem lacuna conhecida): ${stream.sourceEnd ? "sim" : "não"}`,
              ]
            : []),
        ]
      : []),
  ].join("\n");
  return { subject, text };
}

/**
 * Sends an alert's e-mail. A timeout or an unreadable answer is `uncertain` and is not sent again:
 * the provider may have accepted it, and the alert stays in the list either way. A refusal
 * (`failed`) is retried once, by `finishAlert` scheduling this with `retry` (#693).
 */
export const deliver = internalAction({
  args: { alertId: v.id("captureAlerts"), retry: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, { alertId, retry }) => {
    const alert: Infer<typeof mailAlert> | null = await ctx.runMutation(
      internal.captureSupervisor.claimAlert,
      { alertId, ...(retry ? { retry } : {}) },
    );
    if (!alert) return null;
    const destination = captureAlertDestination();
    if (!destination) {
      await ctx.runMutation(internal.captureSupervisor.finishAlert, {
        alertId,
        delivery: "failed",
      });
      return null;
    }
    const { subject, text } = alertMail(alert);
    // The retry is another e-mail: the first was refused, so its key named nothing sent.
    const attempt = alert.attempt ?? 1;
    const key = attempt > 1 ? `capture-alert/${alertId}/${attempt}` : `capture-alert/${alertId}`;
    const delivery = await sendAlertMail(destination, subject, text, key);
    if (delivery !== "sent")
      console.warn(JSON.stringify({ type: "capture_alert_delivery", alertId, delivery, attempt }));
    // Ember Mail's refusal (`not_sent`) left nothing; Email Sending's `failed` may be a bounce of
    // one address after another took the message, and a retry would e-mail that one twice.
    const nothingSent = delivery === "failed" && destination.service.provider === "mail";
    await ctx.runMutation(internal.captureSupervisor.finishAlert, {
      alertId,
      delivery,
      ...(nothingSent ? { nothingSent } : {}),
    });
    return null;
  },
});

/**
 * Hands one e-mail to the provider: `sent` once it accepted the message, `failed` on a refusal (4xx),
 * `uncertain` on a timeout, a 5xx or no answer, since it may have accepted it. No retry here: an
 * uncertain alert is not sent again, and a failed one is retried later by `finishAlert`. The
 * idempotency key still makes a repeated call of the same attempt one e-mail in the service.
 */
async function sendAlertMail(
  destination: NonNullable<ReturnType<typeof captureAlertDestination>>,
  subject: string,
  text: string,
  idempotencyKey: string,
): Promise<"sent" | "failed" | "uncertain"> {
  try {
    return await deliverMail(
      destination.service,
      {
        from: destination.from,
        name: "Freecorps Fiscal · Operação",
        to: destination.to,
        subject,
        text,
        idempotencyKey,
      },
      { timeoutMs: 15_000, retries: 0 },
    );
  } catch {
    // Anything the client throws instead of answering: the service may have accepted it.
    return "uncertain";
  }
}

/** The text of the test e-mail: the run that sent it, nothing of a company. */
export function testAlertMail(
  run: { operator: string; runId: string; runAttempt: number },
  at: number,
) {
  return {
    subject: `[Freecorps Fiscal] Teste do alerta da captura: run ${run.runId}/${run.runAttempt}`,
    text: [
      "Este é um e-mail de teste dos alertas das capturas de NF-e e de NFS-e. Nenhuma empresa está em alerta.",
      "",
      `Run: ${run.runId}, tentativa ${run.runAttempt}`,
      `Disparado por: ${run.operator}`,
      `Enviado em: ${new Date(at).toISOString()}`,
      "",
      'Registre o horário de chegada conforme docs/operacao/captura-fiscal.md, seção "Testar o e-mail dos alertas".',
    ].join("\n"),
  };
}

/**
 * The test of the alert e-mail (#463), called only by `scripts/deploy/capture-release.mjs alert_test`:
 * one e-mail to `FNFE_CAPTURE_ALERT_EMAIL` through the same provider call as an alert, so its
 * arrival proves the destination without an alert of a real company. It reads and writes no
 * record, queries no source and changes no capture; the hourly ceiling of the alerts does not
 * count it, and each run attempt sends at most one. A timeout is `uncertain` and is not sent
 * again. The log line carries the run, never the addresses.
 */
export const sendTestAlert = internalAction({
  args: {
    operator: v.string(),
    actor: v.optional(v.string()),
    runId: v.string(),
    runAttempt: v.number(),
  },
  returns: v.object({
    alertDestination: v.union(v.literal("email"), v.literal("unconfigured")),
    recipients: v.number(),
    delivery: v.union(v.literal("sent"), v.literal("failed"), v.literal("uncertain"), v.null()),
    sentAt: v.union(v.number(), v.null()),
  }),
  handler: async (_ctx, run) => {
    const destination = captureAlertDestination();
    const line = { type: "capture_alert_test", runId: run.runId, runAttempt: run.runAttempt };
    if (!destination) {
      console.warn(JSON.stringify({ ...line, delivery: "unconfigured" }));
      return {
        alertDestination: "unconfigured" as const,
        recipients: 0,
        delivery: null,
        sentAt: null,
      };
    }
    const sentAt = Date.now();
    const { subject, text } = testAlertMail(run, sentAt);
    // One test e-mail per run attempt: the key keeps a retry of this call from sending a second.
    const delivery = await sendAlertMail(
      destination,
      subject,
      text,
      `capture-alert-test/${run.runId}/${run.runAttempt}`,
    );
    console.warn(JSON.stringify({ ...line, delivery, recipients: destination.to.length }));
    return {
      alertDestination: "email" as const,
      recipients: destination.to.length,
      delivery,
      sentAt,
    };
  },
});
