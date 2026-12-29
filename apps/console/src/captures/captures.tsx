import { errorCode, messageForError } from "../lib/errors";
import {
  UsageErrorNotice,
  UsageGuidance,
  isUsageCode,
  type UsageOrg,
} from "../billing/usage-errors";
import { integrationRecordMessage } from "../companies/company-context";
import { RefusedFiles } from "../imports/refused-files";
import { FiscalCapture, SupportReferences, type ReleaseStatus } from "./fiscal-capture";
import { NfseRelease } from "./nfse-release";
import { KeyRecovery, followedSearch, parseFollowed } from "./key-recovery";
import {
  UNEXPLAINED_STOP,
  captureFailureText,
  captureMessage,
  captureQuota,
  captureSource,
  stopMessage,
  forOrigin,
  integrationResume,
  captureSituation,
  queryOutcome,
} from "../../../../platform/convex/lib/captureMessages";
import { usageAudience } from "../billing/usage-messages";
import { useProductEnvironment } from "../lib/product-environment";
import { scopeSearch } from "../lib/page-queries";
import { useScreenEnvironment } from "../lib/screen-environment";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useQuery } from "../lib/convex-query";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import {
  ActionFailure,
  CopyButton,
  OriginLabel,
  projectName,
  useNow,
} from "../lib/product-components";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "../organizations/organizations";
import { useHourClock, useKept } from "../organizations/pending-items";
import { pendingText } from "../organizations/pending-text";
import { alertsArgs } from "../lib/page-queries";
import {
  formatDate,
  formatDateRange,
  formatDateTime,
  formatDateTimeSeconds,
  formatInteger,
  formatShortDateTime,
} from "../lib/format";
import {
  Button,
  buttonClass,
  Callout,
  Card,
  ConfirmDialog,
  DataTable,
  DescriptionList,
  DisabledReason,
  Disclosure,
  EmptyState,
  FormField,
  Input,
  Textarea,
  controlProps,
  Skeleton,
  SkeletonBlock,
  StatusBadge,
} from "../ui";
import { invalidFields, useFieldErrors } from "../ui/form";

/** Failure of an action other than a quota or plan refusal. */
function actionError(e: unknown, production: boolean, service?: Service) {
  return (
    integrationRecordMessage(e) ??
    captureFailureText(errorCode(e), production, service) ??
    messageForError(
      e,
      {},
      "Não foi possível concluir a ação. Confira sua conexão e tente novamente.",
      "Não foi possível concluir a ação. Confira seu acesso e tente novamente.",
    )
  );
}
/** Com segundos: o botão libera no instante exato, não no começo do minuto. */
const date = (time: number | null) => (time ? formatDateTimeSeconds(time) : "Ainda não ocorreu");
type Scope = {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  environment: "sandbox" | "production";
};
/** An action started straight from its button; pausing and transferring go through a dialog. */
type DirectAction = "activate" | "sync" | "resume";
/** A refusal of a direct action, and whether it came from the transfer form. */
type Failure = { error: unknown; transfer: boolean };
/**
 * `STREAM_CONFLICT` when sending a code (`startCapture`): another code, an expired one, or a
 * capture the origin did not leave paused. The server does not say which.
 */
const transferRefused =
  "O código não foi aceito: pode estar incorreto ou vencido, ou a organização de origem retomou a captura. Peça a ela um código novo.";
type Stream = NonNullable<FunctionReturnType<typeof api.captures.get>>;
type Service = Stream["service"];
const isNfse = (service: Service | undefined) => service === "nfse-distribution";
const running = (operationState: string | null) =>
  !!operationState && !["succeeded", "failed", "paused"].includes(operationState);
/**
 * A query sent and not answered yet. Before the call the source window is reserved for an hour,
 * in case the answer is lost; that time is not the next query while the answer may still come.
 */
export function queryInFlight(
  stream: Pick<Stream, "operationState" | "lastAttemptAt" | "lastSuccessAt">,
) {
  return (
    running(stream.operationState) &&
    !!stream.lastAttemptAt &&
    stream.lastAttemptAt > (stream.lastSuccessAt ?? 0)
  );
}
/**
 * How far the company's queue at the source was read, or `null` before the first answer. The
 * NSU stays in the technical details (#432).
 */
export function queueStatus(
  stream: Pick<Stream, "checkpoint" | "sourceMaxNsu" | "state"> &
    Partial<Pick<Stream, "origin" | "service" | "code" | "lastSuccessAt">>,
  archived = false,
): string | null {
  if (isNfse(stream.service)) {
    // The ADN never says its last NSU: only an empty answer says the queue ended (ADR 0018, §4).
    if (!stream.lastSuccessAt) return null;
    if (stream.code === "NO_DOCUMENTS") return "Em dia";
    return stream.state === "active"
      ? "A captura continua lendo até a fonte dizer que acabou."
      : "A fonte ainda não disse que a fila acabou.";
  }
  if (!stream.sourceMaxNsu) return null;
  if (stream.checkpoint >= stream.sourceMaxNsu) return "Em dia";
  if (archived) return "Ainda há documentos na fonte. Uma empresa arquivada não os recebe.";
  // Only the integration resumes its capture (#607).
  if (stream.state === "paused")
    return stream.origin && stream.origin.kind !== "console"
      ? `Ainda há documentos para receber. ${integrationResume(stream.origin.integration, undefined, stream.service)}`
      : "Ainda há documentos para receber. Retome a captura para recebê-los.";
  return stream.state === "attention"
    ? "Ainda há documentos para receber."
    : "Ainda há documentos para receber. A captura continua lendo.";
}
/** Why "Sincronizar" waits, or `null` when it can be asked now. */
export function syncBlock(
  stream: Pick<Stream, "nextAllowedAt" | "operationState"> &
    Partial<Pick<Stream, "lastAttemptAt" | "lastSuccessAt">>,
  now: number,
): string | null {
  if (
    queryInFlight({
      operationState: stream.operationState,
      lastAttemptAt: stream.lastAttemptAt ?? null,
      lastSuccessAt: stream.lastSuccessAt ?? null,
    })
  )
    return "Uma consulta à fonte está em andamento; o resultado aparece aqui quando terminar.";
  // Then the source's window: a step waiting for it is also "in progress", but the time is what
  // the person needs.
  if (stream.nextAllowedAt > now)
    return `A fonte só aceita a próxima consulta a partir de ${date(stream.nextAllowedAt)}. O botão é liberado nesse horário.`;
  if (running(stream.operationState))
    return "Uma consulta já está em andamento; o resultado aparece aqui quando terminar.";
  return null;
}
/** The Freecorps general stop (#424): the stream stays active and comes back by itself. */
const haltedStream = (stream: Stream) =>
  stream.state === "active" && stream.code === "CAPTURE_FISCAL_HALTED";
/** Waiting for new terms (#428): the stream stays active and comes back once they are accepted. */
const termsStream = (stream: Stream) =>
  stream.state === "active" && stream.code === "CAPTURE_TERMS_PENDING";
/** Stopped because the Sandbox queries no source (#1518): nobody has to act. */
const sandboxWithoutSource = (stream: Stream, production: boolean) =>
  stream.state === "attention" && attentionMessage(stream, production).action === "environment";
/**
 * The capture's situation in one badge: the same words for the panel, the announcement and, in
 * Produção, the list of companies and the company's header (#433, #1133).
 */
function situation(stream: Stream | null, production: boolean) {
  return captureSituation(
    !stream
      ? "none"
      : haltedStream(stream)
        ? "halted"
        : termsStream(stream)
          ? "terms"
          : sandboxWithoutSource(stream, production)
            ? "test-stopped"
            : stream.state,
  );
}
/** "22/10 14:03 (respondida)": the last query, answered or not, in one value (#432). */
export function lastQuery(
  stream: Pick<Stream, "lastAttemptAt" | "lastSuccessAt" | "operationState">,
  now: number,
) {
  const attempt = stream.lastAttemptAt,
    success = stream.lastSuccessAt;
  if (!attempt && !success) return "Ainda não ocorreu";
  if (attempt && attempt > (success ?? 0)) {
    const sent = formatShortDateTime(attempt, now);
    if (queryInFlight({ ...stream, lastAttemptAt: attempt, lastSuccessAt: success }))
      return `${sent} (em andamento)`;
    return success
      ? `${sent} (não respondida); a última respondida foi em ${formatShortDateTime(success, now)}`
      : `${sent} (não respondida)`;
  }
  return `${formatShortDateTime(success!, now)} (respondida)`;
}
/** The value of "Próxima consulta automática"; a stopped capture has none (#431, #432). */
function nextQuery(stream: Stream, now: number, production: boolean) {
  if (stream.state === "paused") return "Nenhuma: consultas automáticas pausadas";
  if (sandboxWithoutSource(stream, production)) return "Nenhuma: o Sandbox não consulta a fonte";
  if (stream.state === "attention")
    return production && resumesByItself(stream.code)
      ? "Nenhuma: a captura volta sozinha quando a causa for resolvida"
      : "Nenhuma: consultas automáticas paradas até alguém agir";
  if (haltedStream(stream))
    return `Quando a Freecorps liberar de novo a captura de ${isNfse(stream.service) ? "NFS-e" : "NF-e"}`;
  if (termsStream(stream)) return "Depois do aceite dos novos termos";
  if (queryInFlight(stream)) return "Consulta em andamento";
  if (stream.nextAllowedAt <= now)
    return running(stream.operationState) ? "Na fila, a qualquer momento" : "A qualquer momento";
  return formatShortDateTime(stream.nextAllowedAt, now);
}
/** Production attentions the server resumes by itself once their cause is gone (#418). */
const resumesByItself = (code: string | null) =>
  !!code &&
  [
    "QUOTA_EXCEEDED",
    "PLAN_INACTIVE",
    "PLAN_REQUIRED",
    "CAPACITY_INVENTORY_REQUIRED",
    "CERTIFICATE_UNAVAILABLE",
  ].includes(code);
/** The reason next to the badge of a capture that keeps going. */
function activeReason(stream: Stream, production: boolean) {
  const source = captureSource(production, stream.service);
  if (queryInFlight(stream))
    return `Consulta ${source.to} em andamento; o resultado aparece aqui quando ela responder.`;
  if (!stream.lastAttemptAt && !stream.lastSuccessAt && running(stream.operationState))
    return `Primeira consulta na fila; o resultado aparece aqui quando ${source.of} responder.`;
  const message = captureMessage(stream.code, production, captureQuota(stream), stream.service);
  if (message && stream.code && !["PAUSED_BY_USER", "TRANSFERRED"].includes(stream.code))
    return message.todo?.startsWith("Nada") ? `${message.reason} ${message.todo}` : message.reason;
  return `Consulta ${source.of} automaticamente.`;
}
/** The reason and "O que fazer" of a capture in attention, the Freecorps cut included (#601). */
const attentionMessage = (
  stream: Pick<Stream, "code"> &
    Partial<Pick<Stream, "freecorpsCut" | "sourceEnd" | "notesQuota" | "countsNotes" | "service">>,
  production: boolean,
) => stopMessage(stream, production) ?? UNEXPLAINED_STOP;
/**
 * "Retomar captura" of a stopped capture (#432, `CaptureAction`): the main button when resuming
 * is what makes it go on; a secondary one when the cause is elsewhere (the Freecorps, the plan,
 * an environment without a source) and the server, which accepts the resume, would only stop
 * again; none without a usable A1, which the server refuses; and waiting for its time while the
 * Receita's block of a 656 lasts, which the server also refuses.
 */
export function resumeOffer(
  stream: Pick<Stream, "state" | "code" | "certificateState" | "nextAllowedAt"> &
    Partial<Pick<Stream, "freecorpsCut" | "service">>,
  production: boolean,
  now: number,
): "main" | "secondary" | "later" | "none" {
  if (stream.state === "active") return "none";
  if (stream.state === "paused") return "main";
  const { action } = attentionMessage(stream, production);
  if (action === "certificate") return stream.certificateState === "active" ? "main" : "none";
  if (action === "support" || action === "usage" || action === "environment") return "secondary";
  return stream.code === "SOURCE_CONSUMPTION_BLOCKED" && stream.nextAllowedAt > now
    ? "later"
    : "main";
}
/** A value for support in mono; its absence in words, since it is not a value. */
/** Longest reason for accepting a loss; the server (`captures.acceptGap`) holds the same limit. */
const GAP_REASON_MAX = 500;
const technical = (value: string | null, absent: string) =>
  value ? <span className="ui-mono">{value}</span> : absent;
/** The first button still enabled in `area`: where the focus goes when a button left. */
const firstEnabledButton = (area: HTMLElement | null) =>
  area?.querySelector<HTMLButtonElement>("button:not([disabled])") ?? null;

/** How the screen names each capture, in the Sandbox and in Produção (#1246). */
const captureNames: Record<Service, string> = {
  "nfe-distribution": "captura de NF-e",
  "cte-distribution": "captura de CT-e",
  "nfse-distribution": "captura de NFS-e",
};

/** One group of the panel (#432): Agenda, Volume, Certificado and the last queries (#433). */
function CaptureGroup({
  title,
  children,
  footer,
  className,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <div
      role="group"
      aria-labelledby={id}
      className={className ? `capture-group ${className}` : "capture-group"}
    >
      <p id={id} className="capture-group__title">
        {title}
      </p>
      {children}
      {footer}
    </div>
  );
}

/**
 * One capture, Sandbox or Produção: its situation, agenda, volume and certificate, the actions
 * and, collapsed at the end, the rare ones. The stream comes from `Captures`, which also says the
 * changes of situation out loud, once for the page.
 */
function Capture({
  scope,
  stream,
  writable,
  manager,
  owner,
  org,
  off,
  archived = false,
  focusStart = false,
  onStartFocused,
  quiet = false,
  followed = null,
  onFollow = () => undefined,
  service,
}: {
  scope: Scope;
  stream: Stream | null;
  /**
   * The CT-e (#542) or the NFS-e (ADR 0018); absent, the NF-e. Each has its own stream, and only
   * the NF-e has key recovery, summaries and the transfer between organizations.
   */
  service?: Exclude<Service, "nfe-distribution">;
  writable: boolean;
  manager: boolean;
  /** Only the owner accepts a fiscal loss (#442, owner's decision of 26/10/2026). */
  owner: boolean;
  org: UsageOrg;
  /**
   * Production whose fiscal capture is off now (withdrawn, suspended by the Freecorps or not
   * offered by the deployment): the release line above says why and what stays.
   */
  off?: boolean;
  /**
   * Archived company (#1040): nothing that queries the source is offered. Pausing and handing the
   * capture to another organization stay.
   */
  archived?: boolean;
  /** Right after the release (#432): "Iniciar captura de NF-e" takes the focus. */
  focusStart?: boolean;
  onStartFocused?: () => void;
  /**
   * Another part of the screen has the main button (the interval being changed, or Produção
   * above the Sandbox): this capture's main action shows as a secondary one, so the screen keeps
   * one (DESIGN.md).
   */
  quiet?: boolean;
  /** The key recovery followed in this environment (#549), from the address. */
  followed?: Id<"operations"> | null;
  onFollow?: (operationId: Id<"operations"> | null) => void;
}) {
  const production = scope.environment === "production";
  // Only the capture functions take the service; the other reads keep the company's scope.
  const named = service ? { service } : {};
  const nfe = !service,
    nfse = isNfse(service);
  const name = captureNames[service ?? "nfe-distribution"];
  const main = quiet ? "secondary" : "primary";
  // Sandbox and production share the page: ids per instance.
  const id = useId();
  const activate = useMutation(api.captures.activate),
    control = useMutation(api.captures.control),
    release = useMutation(api.captures.release),
    accept = useMutation(api.captures.acceptGap);
  /** The direct action the server has not answered: every button waits, only its own shows it. */
  const [waiting, setWaiting] = useState<DirectAction | "receive" | null>(null),
    [failure, setFailure] = useState<Failure | null>(null),
    [token, setToken] = useState(""),
    [accepting, setAccepting] = useState(false),
    [reason, setReason] = useState(""),
    [pausing, setPausing] = useState(false);
  const busy = waiting !== null;
  const actions = useRef<HTMLDivElement>(null),
    statusLine = useRef<HTMLParagraphElement>(null),
    start = useRef<HTMLButtonElement>(null),
    reasonField = useRef<HTMLTextAreaElement>(null),
    /**
     * After starting or resuming, the button that was pressed leaves with the old state: the
     * focus goes to the next action once the server's new version arrives (the version the
     * action saw, or -1 before a capture existed).
     */
    refocus = useRef<number | null>(null);
  const now = useNow(stream?.nextAllowedAt ?? null);
  // Once the release reached this capture (it can act now), the focus goes to the button that
  // starts or resumes it, if there is one; either way the request is spent.
  useEffect(() => {
    if (!focusStart || !writable) return;
    start.current?.focus();
    onStartFocused?.();
  }, [focusStart, writable, stream, onStartFocused]);
  useEffect(() => {
    if (refocus.current === null || busy || !stream || stream.version === refocus.current) return;
    refocus.current = null;
    (firstEnabledButton(actions.current) ?? statusLine.current)?.focus();
  });
  /** Sends the action; resolves with the refusal, or `null` once the server accepted it. */
  async function run(action: DirectAction | "pause" | "release", transferToken?: string) {
    setFailure(null);
    setToken("");
    try {
      if (action === "activate")
        // Any code goes to the server, even an empty one: it refuses, never starts a capture.
        await activate({
          ...scope,
          ...named,
          ...(transferToken !== undefined ? { transferToken } : {}),
        });
      else if (stream && action === "release")
        setToken((await release({ ...scope, expectedVersion: stream.version })).token);
      else if (stream && action !== "release")
        await control({ ...scope, ...named, action, expectedVersion: stream.version });
      return null;
    } catch (e) {
      return e;
    }
  }
  /**
   * A direct action: its buttons wait, and a refusal shows next to them, with the focus. The
   * error itself is kept: a quota or plan refusal becomes the notice for the person's role.
   * `placed` says that the refusal already shows on a field.
   */
  async function act(
    action: DirectAction,
    transferToken?: string,
    placed?: (error: unknown) => boolean,
  ) {
    setWaiting(transferToken === undefined ? action : "receive");
    const seen = stream?.version ?? -1;
    const error = await run(action, transferToken);
    if (!error && action !== "sync") refocus.current = seen;
    setWaiting(null);
    if (error && !placed?.(error)) setFailure({ error, transfer: transferToken !== undefined });
  }
  /** A confirmed action: the dialog waits for the server and keeps a refusal inside it. */
  async function confirm(action: "pause" | "release") {
    const error = await run(action);
    return error ? actionError(error, production, service) : "";
  }
  /** The dialog's confirmation: the range it showed, the version it read and the reason. */
  async function acceptGap(lost: { from: string; to: string }) {
    if (!stream) return "";
    try {
      await accept({
        ...scope,
        ...named,
        expectedVersion: stream.version,
        ...lost,
        reason: reason.trim(),
      });
      return "";
    } catch (e) {
      // The role may have changed while the dialog was open: here the denial is the owner's rule.
      if (e instanceof ConvexError && e.data?.code === "ACCESS_DENIED")
        return "Somente o Proprietário pode aceitar a perda. Nada foi aceito.";
      return actionError(e, production, service);
    }
  }
  const notice = (shown: Failure | null) =>
    shown ? (
      <UsageErrorNotice
        error={shown.error}
        org={org}
        fallback={actionError(shown.error, production, service)}
        announce={false}
      />
    ) : null;
  if (!stream)
    return (
      <div className="ui-stack">
        <EmptyState
          icon={production ? "info" : "download"}
          headingLevel={3}
          title={
            production
              ? writable && !archived
                ? `Falta um passo: Iniciar ${name}`
                : `A ${name} ainda não começou`
              : `A ${name} ainda não foi ativada para esta empresa`
          }
          description={
            archived
              ? "Uma empresa arquivada não inicia captura."
              : writable
                ? production
                  ? nfse
                    ? "Ao iniciar, a captura consulta o Ambiente Nacional da NFS-e com o certificado A1 da empresa e lê todo o histórico dela, do registro mais antigo ao mais recente. Cada nota nova conta nos limites do plano. O resultado da primeira consulta aparece aqui quando o Ambiente Nacional responder."
                    : "Ao iniciar, a captura consulta a Receita com o certificado A1 da empresa e lê as NF-e destinadas a ela. A Receita guarda cada nota por 90 dias: as mais antigas podem não chegar. O resultado da primeira consulta aparece aqui quando a Receita responder."
                  : service === "cte-distribution"
                    ? "Ative a consulta de CT-e no sandbox. A empresa precisa de um certificado A1 ativo e da UF no endereço."
                    : "Ative a consulta no sandbox. A empresa precisa de um certificado A1 ativo."
                : production
                  ? "Quem opera documentos (Operador, Administrador ou Proprietário) inicia a captura."
                  : "Quem opera documentos (Operador, Administrador ou Proprietário) ativa a captura."
          }
          actions={
            writable && !archived ? (
              <Button
                ref={start}
                variant={main}
                disabled={busy}
                loading={waiting === "activate"}
                loadingLabel={production ? "Iniciando…" : "Ativando…"}
                onClick={() => void act("activate")}
              >
                {production ? `Iniciar ${name}` : `Ativar ${name} no sandbox`}
              </Button>
            ) : null
          }
        />
        <ActionFailure failure={failure?.transfer ? null : failure}>
          {notice(failure)}
        </ActionFailure>
        {/* The transfer between organizations stays with the NF-e capture for now (#542). */}
        {manager && nfe && !archived && (
          <ReceiveTransfer
            id={`${id}-transfer`}
            busy={busy}
            receiving={waiting === "receive"}
            failure={failure?.transfer ? failure : null}
            act={act}
          >
            {notice(failure)}
          </ReceiveTransfer>
        )}
      </div>
    );
  // A stream activated by an integration is followed here and controlled by the integration.
  const controlled = stream.origin.kind === "console";
  const blocked = syncBlock(stream, now);
  const queue = queueStatus(stream, archived);
  // Part of a gap the source no longer has, waiting for the owner's decision (#419, #442).
  const lost = stream.state === "attention" ? (stream.gap?.lost ?? null) : null;
  // The loss is the owner's decision, also on an integration's capture (#442): the one action
  // the console offers there; the rest stays with the integration.
  const decides = !!lost && owner && !archived;
  const reasonLength = reason.trim().length;
  const reasonError =
    reasonLength > GAP_REASON_MAX
      ? `Use até ${GAP_REASON_MAX} caracteres. Retire ${reasonLength - GAP_REASON_MAX}.`
      : undefined;
  const paused = stream.state === "paused";
  const badge = situation(stream, production);
  const resume = resumeOffer(stream, production, now);
  const certificateTab = {
    to: "/app/$organizationSlug/companies/$companyId",
    params: { organizationSlug: org.slug, companyId: scope.companyId },
    search: { aba: "certificado" },
  } as const;
  // After a dialog, the button that opened it may have gone with the new state (Pausar becomes
  // Retomar): the focus goes to the next action, or to the capture's status.
  const afterDialog = () => firstEnabledButton(actions.current) ?? statusLine.current;
  return (
    <div className="ui-stack">
      <div role="group" aria-labelledby={`${id}-situation`} className="capture-situation">
        <p id={`${id}-situation`} className="capture-group__title">
          Situação
        </p>
        <p ref={statusLine} tabIndex={-1} className="capture-situation__line">
          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
          {stream.state === "active" ? (
            <span className="capture-situation__reason">{activeReason(stream, production)}</span>
          ) : null}
          <span className="capture-situation__origin">
            <OriginLabel origin={stream.origin} />
          </span>
        </p>
        <SituationNotice
          stream={stream}
          production={production}
          org={org}
          off={off}
          lost={lost}
          owner={owner}
          controlled={controlled}
          archived={archived}
        />
      </div>
      {stream.gap?.accepted.length ? <AcceptedGaps accepted={stream.gap.accepted} /> : null}
      {writable && !controlled && !decides ? (
        <Callout tone="info">{integrationCapture(stream.origin)}</Callout>
      ) : null}
      {writable && (controlled || decides) && (!archived || stream.state === "active") && (
        <div ref={actions} className="ui-actions">
          {stream.state === "active" ? (
            <>
              {archived ? null : (
                <Button
                  variant={main}
                  disabled={busy || !!blocked}
                  loading={waiting === "sync"}
                  loadingLabel="Sincronizando…"
                  aria-describedby={blocked ? `${id}-sync-reason` : undefined}
                  onClick={() => void act("sync")}
                >
                  Sincronizar
                </Button>
              )}
              <Button disabled={busy} onClick={() => setPausing(true)}>
                Pausar captura
              </Button>
            </>
          ) : lost ? (
            owner ? (
              <Button
                disabled={busy}
                onClick={() => {
                  setReason("");
                  setAccepting(true);
                }}
              >
                Aceitar a perda e continuar
              </Button>
            ) : null
          ) : (
            <>
              {/* The fix is in Certificado: the way there is the main action. */}
              {stream.state === "attention" &&
              attentionMessage(stream, production).action === "certificate" &&
              resume === "none" ? (
                <Link className={buttonClass({ variant: main })} {...certificateTab}>
                  Ver certificado
                </Link>
              ) : null}
              {resume !== "none" ? (
                <Button
                  ref={start}
                  variant={resume === "secondary" ? "secondary" : main}
                  disabled={busy || resume === "later"}
                  loading={waiting === "resume"}
                  loadingLabel="Retomando…"
                  aria-describedby={resume === "later" ? `${id}-resume-reason` : undefined}
                  onClick={() => void act("resume")}
                >
                  Retomar captura
                </Button>
              ) : null}
            </>
          )}
        </div>
      )}
      {writable && controlled && !archived && stream.state === "active" && blocked ? (
        <DisabledReason id={`${id}-sync-reason`}>{blocked}</DisabledReason>
      ) : null}
      {/* Only next to the button: who does not see it is not told of it (#1518). */}
      {writable &&
      controlled &&
      !archived &&
      resume !== "none" &&
      sandboxWithoutSource(stream, production) ? (
        <p className="ui-help">“Retomar captura” é opcional e só repete esta tentativa.</p>
      ) : null}
      {writable && controlled && !archived && resume === "later" ? (
        <DisabledReason id={`${id}-resume-reason`}>
          {`A Receita só aceita uma nova consulta deste CNPJ a partir de ${formatShortDateTime(stream.nextAllowedAt, now)}. O botão é liberado nesse horário.`}
        </DisabledReason>
      ) : null}
      <ActionFailure failure={failure}>{notice(failure)}</ActionFailure>
      <div className="capture-groups">
        <CaptureGroup title="Agenda">
          <DescriptionList
            items={[
              { term: "Última consulta", value: lastQuery(stream, now) },
              {
                term: "Próxima consulta automática",
                value: nextQuery(stream, now, production),
              },
            ]}
          />
        </CaptureGroup>
        <CaptureGroup
          title="Volume"
          footer={<DocumentLinks scope={scope} org={org} production={production} summaries={nfe} />}
        >
          <DescriptionList
            items={[
              {
                term: "Registros recebidos da fonte",
                value: (
                  <>
                    <span className="capture-number">{formatInteger(stream.received)}</span>
                    <span className="fiscal-note">
                      Conta registros, e não notas: cada resumo, XML ou evento conta um.
                    </span>
                  </>
                ),
              },
              {
                term: "Fila na fonte",
                value: queue ?? "Sem informação até a primeira consulta respondida",
              },
              ...(stream.gap?.recovering
                ? [
                    {
                      term: "Recuperação",
                      value: `Buscando ${records(stream.gap.recovering.count)} que faltaram na sequência, até 6 por hora (3 por hora no dia seguinte a um bloqueio da Receita).`,
                    },
                  ]
                : []),
            ]}
          />
        </CaptureGroup>
        <CaptureGroup title="Certificado">
          <p className="capture-certificate">
            <span>
              {stream.certificateState === "active"
                ? stream.certificateExpiresAt
                  ? `A1 válido até ${formatDate(stream.certificateExpiresAt)}`
                  : "A1 válido"
                : stream.certificateState === "expired" && stream.certificateExpiresAt
                  ? `A1 vencido em ${formatDate(stream.certificateExpiresAt)}`
                  : stream.certificateState === "missing"
                    ? "Nenhum certificado A1 ativo"
                    : "Confira a validade e a ativação do A1"}
            </span>
            <Link className="ui-link ui-link--action" {...certificateTab}>
              Ver certificado
            </Link>
          </p>
        </CaptureGroup>
        <CaptureGroup title="Últimas consultas" className="capture-history">
          <QueryHistory
            scope={scope}
            service={service}
            org={org}
            production={production}
            notes={!!stream.countsNotes}
            now={now}
          />
        </CaptureGroup>
        {/* Only the console's capture asks by key (`INTEGRATION_RECORD` on an integration's); a
            followed recovery is read by anyone the server lets read it. */}
        {/* The CT-e distribution (NT 2015.002) and the ADN have no query by key. */}
        {nfe && ((writable && controlled && !archived) || followed) ? (
          <CaptureGroup title="Recuperar NF-e pela chave" className="capture-recovery">
            <KeyRecovery
              scope={scope}
              org={org}
              writable={writable && controlled && !archived}
              notes={!!stream.countsNotes}
              followed={followed}
              onFollow={onFollow}
            />
          </CaptureGroup>
        ) : null}
      </div>
      {lost ? (
        <ConfirmDialog
          open={accepting}
          onOpenChange={setAccepting}
          title={`Aceitar a perda de ${records(lost.count)}?`}
          description={`A captura volta a ler do primeiro registro que a Receita ainda tem${controlled ? "" : `, no ${integrationName(stream.origin)}, com a chave dele`}. ${lossOutcome(production)}; a decisão não pode ser desfeita e fica registrada com o seu nome e o motivo.`}
          confirmLabel="Aceitar a perda"
          busyLabel="Registrando…"
          settleMs={350}
          initialFocus={() => reasonField.current}
          confirmDisabled={reasonLength === 0 || !!reasonError}
          onConfirm={() => acceptGap({ from: lost.from, to: lost.to })}
          returnFocusTo={afterDialog}
        >
          <div className="ui-stack">
            <DescriptionList items={lostItems(lost)} />
            <FormField
              id={`${id}-reason`}
              label="Motivo"
              help={`Por que a empresa aceita perder essas notas. ${reasonLength} de ${GAP_REASON_MAX} caracteres.`}
              error={reasonError}
            >
              <Textarea
                ref={reasonField}
                {...controlProps(`${id}-reason`, reasonError, true)}
                rows={3}
                required
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </FormField>
          </div>
        </ConfirmDialog>
      ) : null}
      <ConfirmDialog
        open={pausing}
        onOpenChange={setPausing}
        title="Pausar a captura?"
        description="As consultas automáticas param e nenhum documento novo chega até alguém retomar a captura. Os documentos recebidos continuam disponíveis. Uma consulta já enviada não é desfeita."
        confirmLabel="Pausar captura"
        busyLabel="Pausando…"
        tone="primary"
        settleMs={350}
        onConfirm={() => confirm("pause")}
        returnFocusTo={afterDialog}
      />
      <Disclosure summary="Detalhes técnicos (para o suporte)">
        <p className="ui-help">
          NSU persistido: <span className="ui-mono">{stream.checkpoint}</span>. Último NSU devolvido
          pela fonte: {technical(stream.sourceCursor, "não informado")}. Maior NSU disponível na
          fonte: {technical(stream.sourceMaxNsu, "não informado")}.
        </p>
        <DescriptionList
          items={[
            {
              term: "Operação",
              value: stream.operationId ? (
                <span className="gestao-reference">
                  <code>{stream.operationId}</code>
                  <CopyButton value={stream.operationId} label="Copiar id da operação" iconOnly />
                </span>
              ) : (
                "Nenhuma"
              ),
            },
            { term: "Código", value: technical(stream.code, "Nenhum") },
          ]}
        />
      </Disclosure>
      {writable && controlled && manager && nfe ? (
        <CaptureTransfer
          paused={paused}
          busy={busy}
          token={token}
          clearToken={() => setToken("")}
          onConfirm={() => confirm("release")}
        />
      ) : null}
    </div>
  );
}

/**
 * The way from the capture to what it received (#433): the documents of its environment and,
 * when there are any, the notes that arrived only as the summary, counted by the server.
 */
function DocumentLinks({
  scope,
  org,
  production,
  summaries: withSummaries,
}: {
  scope: Scope;
  org: UsageOrg;
  production: boolean;
  /** NF-e summaries (`resNFe`); the CT-e has none. */
  summaries: boolean;
}) {
  const summaries = useQuery(api.documents.summaryCount, withSummaries ? scope : "skip");
  const search = scopeSearch(scope);
  return (
    <ul className="capture-links">
      <li>
        <Link
          className="ui-link ui-link--action"
          to="/app/$organizationSlug/documents"
          params={{ organizationSlug: org.slug }}
          search={search}
        >
          {production ? "Ver documentos em Produção" : "Ver documentos no Sandbox"}
        </Link>
      </li>
      {summaries?.count ? (
        <li>
          <Link
            className="ui-link ui-link--action"
            to="/app/$organizationSlug/documents"
            params={{ organizationSlug: org.slug }}
            search={{ ...search, completeness: "summary" }}
          >
            {`Ver notas só com resumo (${formatInteger(summaries.count)}${summaries.more ? "+" : ""})`}
          </Link>
        </li>
      ) : null}
    </ul>
  );
}
/**
 * The last queries to the source (#433): when, what came back and how many documents, newest
 * first, from `captures.history`. Each query sent counts in the plan's limit, so the list also
 * shows how the capture spends it.
 */
function QueryHistory({
  scope,
  service,
  org,
  production,
  notes,
  now,
}: {
  scope: Scope;
  service: Service | undefined;
  org: UsageOrg;
  production: boolean;
  /** The plan counts new notes, not queries (`countsNotes`). */
  notes: boolean;
  now: number;
}) {
  const history = useQuery(api.captures.history, {
    ...scope,
    ...(service ? { service } : {}),
  });
  // The newest query answers "is it working?"; the earlier ones open on request.
  const [all, setAll] = useState(false);
  // Not a live region: the page keeps one, for the situation (#432).
  if (history === undefined)
    return (
      <div className="ui-stack" aria-busy="true">
        <span className="ui-visually-hidden">Carregando as últimas consultas…</span>
        <Skeleton />
        <Skeleton width="60%" />
      </div>
    );
  const manager = usageAudience(org) === "manager";
  return (
    <>
      <p className="ui-help">
        {notes
          ? "Cada nota nova recebida em Produção conta no limite de notas do plano; as consultas não contam."
          : `Cada consulta enviada ${captureSource(production, service).to} conta no limite de consultas do plano.`}{" "}
        {manager ? (
          <Link
            className="ui-link"
            to="/app/$organizationSlug/usage"
            params={{ organizationSlug: org.slug }}
          >
            Ver o consumo em Uso e plano
          </Link>
        ) : null}
      </p>
      <DataTable
        label="Últimas consultas"
        rows={history.slice(0, all ? undefined : 1).map((entry, index) => ({ ...entry, index }))}
        rowKey={(entry) => `${entry.at}-${entry.index}`}
        empty={<p className="ui-help">Nenhuma consulta ainda.</p>}
        columns={[
          {
            key: "at",
            header: "Hora",
            primary: true,
            cell: (entry) => (
              <time className="capture-number" dateTime={new Date(entry.at).toISOString()}>
                {formatShortDateTime(entry.at, now)}
              </time>
            ),
          },
          {
            key: "result",
            header: "Resultado",
            cell: (entry) => {
              const { result, detail } = queryOutcome(entry, production, service);
              return (
                <>
                  <span>{result}</span>
                  {entry.kind === "recovery" ? (
                    <span className="fiscal-note">Busca de um registro que faltou</span>
                  ) : null}
                  {detail ? <span className="fiscal-note">{detail}</span> : null}
                </>
              );
            },
          },
          {
            key: "documents",
            header: "Registros recebidos",
            align: "end",
            cell: (entry) => (
              <span className="capture-number">
                {entry.documents === null ? "—" : formatInteger(entry.documents)}
              </span>
            ),
          },
        ]}
      />
      {history.length > 1 ? (
        <div>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={all}
            onClick={() => setAll((open) => !open)}
          >
            {all
              ? "Mostrar só a última consulta"
              : history.length === 2
                ? "Mostrar a consulta anterior"
                : `Mostrar as ${history.length - 1} consultas anteriores`}
          </Button>
        </div>
      ) : null}
    </>
  );
}

/**
 * Who manages an integration's capture: the integration, except the loss, which the owner accepts
 * here (#442). Not `integrationManaged`, which says the console changes nothing of the record.
 */
const integrationCapture = (origin: Stream["origin"]) =>
  `${origin.integration ? `Criada pelo ${projectName("projeto", origin.integration)}` : "Criada por um projeto"}: sincronizar, pausar, retomar e transferir ficam com o sistema desse projeto. Aqui, só o Proprietário aceita perdas.`;
/** "projeto “ERP Serra”", or "projeto que a ativou" when the project has no name. */
const integrationName = (origin: Stream["origin"]) =>
  origin.integration ? `projeto “${origin.integration}”` : "projeto que a ativou";

/**
 * What the badge does not say by itself, right below it (#432): the reason and "O que fazer" of
 * an attention, the pause, a capture received from another organization, or a part of the
 * history the Receita no longer has. With the fiscal capture off, nothing: the release line at
 * the top of the card says it (#424).
 */
function SituationNotice({
  stream,
  production,
  org,
  off,
  lost,
  owner,
  controlled,
  archived,
}: {
  stream: Stream;
  production: boolean;
  org: UsageOrg;
  off?: boolean;
  lost: LostGap | null;
  owner: boolean;
  controlled: boolean;
  archived: boolean;
}) {
  // The release line above already says why the capture is off and what stays: one notice (#424).
  // Neither the pause's notice, which would ask to resume, nor the stream's code repeats it.
  if (off) return null;
  if (lost)
    return (
      <LostGapNotice
        lost={lost}
        production={production}
        todo={
          archived
            ? "Uma empresa arquivada não continua a captura, então a perda não é decidida agora."
            : !owner
              ? "Somente o Proprietário decide aceitar a perda e continuar."
              : controlled
                ? "Se não há outro jeito de receber essas notas, aceite a perda para a captura continuar."
                : `Esta captura é do ${integrationName(stream.origin)}. Se não há outro jeito de receber essas notas, aceite a perda: a captura continua no projeto, com a chave dele.`
        }
      />
    );
  if (stream.state === "paused") {
    if (stream.code === "TRANSFERRED" && !archived)
      return (
        <Explained
          tone="info"
          message={forOrigin(
            captureMessage(stream.code, production, captureQuota(stream), stream.service)!,
            stream.origin,
            stream.service,
          )}
        />
      );
    return (
      <Callout tone="warning">
        Captura pausada: as consultas automáticas estão paradas e nenhum documento novo chega. Os
        documentos recebidos continuam disponíveis.
      </Callout>
    );
  }
  if (stream.state !== "attention") return null;
  // On an integration's capture, the integration resumes (#607).
  const explained = forOrigin(attentionMessage(stream, production), stream.origin, stream.service);
  // What to do would be to fix it and resume, which an archived company does not.
  const message = archived ? { ...explained, todo: undefined } : explained;
  // Quota and plan: the reason by the person's role, with the way to Uso e plano.
  return (
    <Explained
      tone={sandboxWithoutSource(stream, production) ? "info" : "warning"}
      message={message}
      reason={
        !isUsageCode(stream.code) ? undefined : captureQuota(stream) !== "queries" &&
          stream.code === "QUOTA_EXCEEDED" ? (
          // On a plan that counts notes, say whether the notes stopped it, then the guidance.
          <>
            {message.reason} <UsageGuidance code={stream.code} org={org} />
          </>
        ) : (
          <UsageGuidance code={stream.code} org={org} />
        )
      }
    />
  );
}
/** The reason, then "O que fazer: …", in one notice. */
function Explained({
  tone,
  message,
  reason,
}: {
  tone: "info" | "warning";
  message: { reason: string; todo?: string };
  reason?: ReactNode;
}) {
  return (
    <Callout tone={tone}>
      <p>{reason ?? message.reason}</p>
      {message.todo ? (
        <p>
          <strong>O que fazer:</strong> {message.todo}
        </p>
      ) : null}
    </Callout>
  );
}

/**
 * Receiving a stream another organization paused for transfer (#431): rare, so collapsed under
 * the empty state, for whoever manages the organization.
 */
function ReceiveTransfer({
  id,
  busy,
  receiving,
  failure,
  act,
  children,
}: {
  id: string;
  busy: boolean;
  /** The action the capture waits for is this form's own. */
  receiving: boolean;
  failure: Failure | null;
  act: (
    action: "activate",
    transferToken: string,
    placed: (error: unknown) => boolean,
  ) => Promise<void>;
  /** The refusal's notice, next to the button. */
  children: ReactNode;
}) {
  const fields = useFieldErrors(busy);
  return (
    <Disclosure summary="Recebendo uma captura de outra organização?">
      <form
        className="ui-form"
        {...fields.props}
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const missing = { [id]: "Cole o código de transferência." };
          if (fields.refuse(invalidFields(form, missing))) return;
          const input = new FormData(form).get("transfer");
          const value = typeof input === "string" ? input : "";
          form.reset();
          void act(
            "activate",
            value,
            (error) => errorCode(error) === "STREAM_CONFLICT" && !fields.place(id, transferRefused),
          );
        }}
      >
        <div className="company-form-grid">
          <div data-span={3}>
            <FormField
              id={id}
              label="Código de transferência"
              help="O código que a organização de origem gerou em “Transferir esta captura para outra organização”."
              error={fields.errors[id]}
            >
              <Input
                {...fields.control(id, true)}
                name="transfer"
                type="password"
                autoComplete="off"
                required
                disabled={busy}
              />
            </FormField>
          </div>
        </div>
        <div className="ui-actions">
          <Button
            type="submit"
            disabled={busy}
            loading={receiving}
            loadingLabel="Recebendo a transferência…"
          >
            Receber transferência
          </Button>
        </div>
        <ActionFailure failure={failure}>{children}</ActionFailure>
      </form>
    </Disclosure>
  );
}
/**
 * Handing the stream to another organization (#431): rare, so collapsed at the end of the
 * capture, and confirmed first. The server pauses the capture and answers a code shown once, in
 * place of the button; hiding the code brings the button back. A paused capture stays paused, so
 * the words do not promise to pause it.
 */
function CaptureTransfer({
  paused,
  busy,
  token,
  clearToken,
  onConfirm,
}: {
  paused: boolean;
  /** Another action of the capture waits for the server. */
  busy: boolean;
  token: string;
  clearToken: () => void;
  onConfirm: () => Promise<string>;
}) {
  const [confirming, setConfirming] = useState(false);
  const opener = useRef<HTMLButtonElement>(null),
    code = useRef<HTMLDivElement>(null),
    hiding = useRef(false);
  // "Ocultar código" leaves with the code: the focus goes back to the button.
  useEffect(() => {
    if (token || !hiding.current) return;
    hiding.current = false;
    opener.current?.focus();
  }, [token]);
  return (
    <Disclosure summary="Transferir esta captura para outra organização">
      <p className="ui-help">
        {paused
          ? "Gera um código, válido por 15 minutos, para outra organização continuar do mesmo ponto."
          : "Pausa a captura aqui e gera um código, válido por 15 minutos, para outra organização continuar do mesmo ponto."}
      </p>
      {token ? (
        // Takes the focus when the dialog closes: the button that opened it gave way to the code.
        <div
          ref={code}
          tabIndex={-1}
          role="group"
          aria-label="Código de transferência"
          className="fiscal-submit-reason"
        >
          <Callout
            tone="success"
            title="Código de transferência"
            actions={
              <>
                <CopyButton value={token} label="Copiar código" />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    hiding.current = true;
                    clearToken();
                  }}
                >
                  Ocultar código
                </Button>
              </>
            }
          >
            <p>
              Código exibido uma vez, válido por 15 minutos. Entregue ao responsável autorizado da
              organização de destino.
            </p>
            <code className="company-secret">{token}</code>
          </Callout>
        </div>
      ) : (
        <div>
          <Button ref={opener} disabled={busy} onClick={() => setConfirming(true)}>
            {paused ? "Autorizar transferência" : "Pausar e autorizar transferência"}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Transferir esta captura para outra organização?"
        description={`${paused ? "A captura continua pausada nesta organização" : "A captura fica pausada nesta organização"} e o código aparece uma vez só. Quem administra a outra organização tem 15 minutos para usá-lo e continuar do mesmo ponto. Se o código não for usado, retome a captura aqui.`}
        confirmLabel={paused ? "Gerar código" : "Pausar e gerar código"}
        busyLabel="Gerando o código…"
        tone="primary"
        settleMs={350}
        onConfirm={onConfirm}
        returnFocusTo={() => code.current ?? opener.current}
      />
    </Disclosure>
  );
}
type LostGap = NonNullable<Stream["gap"]["lost"]>;
/**
 * NSUs of the source's queue, in words. An NSU is one record: a summary, a full NF-e or an event
 * (cancellation, correction letter, manifestation); and a 137 also covers an NSU the source never
 * generated (NT 2014.002 v1.40, §3.6). So a range of NSU is "up to" that many notes or events.
 */
const records = (count: number) =>
  `até ${formatInteger(count)} ${count === 1 ? "nota ou evento" : "notas ou eventos"}`;
/** What happens to the lost records: the same words in the notice and the dialog. */
const consequence = (production: boolean) =>
  production
    ? "Essas notas e eventos não chegarão pela captura e não entrarão em Produção, que guarda só o que a captura recebe da Receita."
    : "Essas notas e eventos não chegarão pela captura. No Sandbox, o XML de uma nota pode ser importado em Importar XML.";
/** The same consequence, short, for the dialog: the notice above it already explains why. */
const lossOutcome = (production: boolean) =>
  production
    ? "Essas notas e eventos não entrarão em Produção"
    : "Essas notas e eventos não chegarão pela captura";
/** NSU without the leading zeros the source pads them with. */
const shortNsu = (nsu: string) => nsu.replace(/^0+(?=\d)/, "");
function lostItems(lost: LostGap, period = true) {
  return [
    ...(period && lost.quietSince && lost.detectedAt
      ? [
          {
            term: "Sem consulta à Receita",
            value: formatDateRange(lost.quietSince, lost.detectedAt, true),
          },
        ]
      : []),
    { term: "Fora da Receita", value: records(lost.count) },
    {
      term: "Referência na fila",
      value: (
        <span className="ui-mono">
          NSU {shortNsu(lost.from)} a {shortNsu(lost.to)}
        </span>
      ),
    },
  ];
}
/**
 * A gap the source no longer has (#419), in plain words: the quiet period, what is gone, what it
 * means and what to do. The action is in the capture's action row.
 */
function LostGapNotice({
  lost,
  production,
  todo,
}: {
  lost: LostGap;
  production: boolean;
  todo: string;
}) {
  return (
    <Callout tone="warning" title="Parte do histórico não está mais na Receita">
      <p>
        {lost.quietSince && lost.detectedAt
          ? `A captura ficou sem consultar a Receita ${formatDateRange(lost.quietSince, lost.detectedAt)}. `
          : null}
        A Receita guarda cada registro por 90 dias, e {records(lost.count)} da fila da empresa já
        saíram de lá.
      </p>
      <p>{consequence(production)}</p>
      <DescriptionList items={lostItems(lost, false)} />
      <p>
        <strong>O que fazer:</strong> {todo}
      </p>
    </Callout>
  );
}
/** Losses already accepted: who, when, how much and why, after the capture went on. */
function AcceptedGaps({ accepted }: { accepted: Stream["gap"]["accepted"] }) {
  return (
    <div className="ui-stack">
      <p className="ui-help">Histórico limitado por decisão registrada:</p>
      <ul className="ui-help">
        {accepted.map((gap) => (
          <li key={`${gap.from}-${gap.acceptedAt}`}>
            {formatDateTime(gap.acceptedAt)}: {gap.acceptedBy ?? "Uma pessoa da organização"}{" "}
            aceitou a perda de {records(gap.count)} (
            <span className="ui-mono">
              NSU {shortNsu(gap.from)} a {shortNsu(gap.to)}
            </span>
            ).
            {gap.reason ? (
              <>
                {" "}
                Motivo: <q className="capture-accepted__reason">{gap.reason}</q>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The one live region of the page (#432): it says a change of situation of either capture (the
 * badge, and the reason of an attention), never the other updates of the stream. The first
 * situation is on the screen already and is not said.
 */
function useSituationAnnouncement(
  entries: Array<{ label: string; stream: Stream | null; production: boolean } | null>,
) {
  const keyed = entries.map((entry) => {
    if (!entry) return null;
    const badge = situation(entry.stream, entry.production);
    // The Freecorps cut over (#601) changes the reason without changing the code: said too.
    const attention =
      entry.stream?.state === "attention"
        ? `${entry.stream.code ?? ""}${entry.stream.freecorpsCut ? "|cut" : ""}`
        : "";
    const reason =
      entry.stream?.state === "attention"
        ? (stopMessage(entry.stream, entry.production)?.reason ?? "")
        : "";
    return {
      key: `${badge.label}|${attention}`,
      text: `${entry.label}: ${badge.label}.${reason ? ` ${reason}` : ""}`,
    };
  });
  const keys = keyed.map((entry) => entry?.key ?? "-");
  const signature = keys.join("§");
  // The situation last seen, adjusted during the render (frontend.md, Efeitos): the first one
  // is the starting point, and an entry that was absent ("-") is shown, not said.
  const [previous, setPrevious] = useState(signature);
  const [message, setMessage] = useState("");
  if (previous !== signature) {
    const before = previous.split("§");
    const said = keyed.filter(
      (entry, index) => entry && before[index] !== "-" && before[index] !== keys[index],
    );
    setPrevious(signature);
    if (said.length) setMessage(said.map((entry) => entry!.text).join(" "));
  }
  return message;
}

/**
 * The stream as the panel shows it, with the deadlines the server returns instead of comparing
 * them, because its query never reads the clock (#45); the console compares them with its own.
 * From `termsDeadline` on, an active production stream waits for the new terms (#428,
 * `CAPTURE_TERMS_PENDING`). From `certificateExpiresAt` on, the A1 reads expired, even before
 * `certificates.expire` records it.
 */
function useStreamClock(stream: Stream | null | undefined): Stream | null | undefined {
  const deadline = stream?.termsDeadline ?? null;
  const expiresAt = stream?.certificateState === "active" ? stream.certificateExpiresAt : null;
  const termsNow = useNow(deadline),
    certificateNow = useNow(expiresAt);
  const pending = deadline !== null && termsNow >= deadline;
  const expired = expiresAt !== null && certificateNow >= expiresAt;
  return useMemo(() => {
    if (!stream || (!pending && !expired)) return stream;
    const shown = expired ? { ...stream, certificateState: "expired" } : stream;
    if (!pending) return shown;
    const { notesQuota: _quota, ...rest } = shown;
    return { ...rest, code: "CAPTURE_TERMS_PENDING", freecorpsCut: false };
  }, [stream, pending, expired]);
}

/**
 * The captures of Produção that ask for action, for who opens the capture tab in the Sandbox
 * (#1210): the Início and the bell link here, and the console opens in the Sandbox. It reads the
 * bell's own subscription (`consoleHome.alerts`, same arguments), so whatever they list for the
 * company, NF-e or NFS-e, has its way out here. The wait for new terms has its own notice in
 * `Captures`, which follows the deadline and not the bell's hour (#1188).
 */
export function ProductionPendings({
  org,
  companyId,
  contextKey,
}: {
  org: Organization;
  companyId: Id<"companies">;
  contextKey: string;
}) {
  const { environment, offered, choose } = useProductEnvironment();
  const now = useHourClock();
  const shown = org.capabilities.readDocuments && environment === "sandbox";
  // The turn of the hour opens another subscription: the notice stays while it loads.
  const alerts = useKept(
    useQuery(api.consoleHome.alerts, shown ? alertsArgs({ org, contextKey }, now) : "skip"),
    `${org.id}:${contextKey}`,
  );
  // Marked as seen in the bell, the capture is still stopped: this page keeps saying it.
  const stopped = (alerts ? [...alerts.pending, ...alerts.seen] : []).filter(
    (item) =>
      item.companyId === companyId &&
      item.kind.startsWith("capture") &&
      item.kind !== "capture-terms",
  );
  if (!shown || !stopped.length || !offered?.includes("production")) return null;
  return (
    <Callout
      tone="warning"
      title="Captura em Produção pede atenção"
      headingLevel={3}
      actions={<Button onClick={() => choose("production")}>Trocar para Produção</Button>}
    >
      {stopped.map((item) => {
        const text = pendingText[item.kind](item);
        return (
          <p key={item.recordId}>
            <strong>{text.title}</strong>
            <br />
            {text.note}
          </p>
        );
      })}
      <p>
        Esta página mostra só o Sandbox. A captura de Produção, com o que fazer, aparece depois da
        troca.
      </p>
    </Callout>
  );
}

/**
 * The capture tab (#432), in the environment chosen in the shell (ADR 0007, §1). Sandbox: the test
 * capture, and the way to Produção while its capture was not released or, released, never
 * started (#1510): both are done there. Produção: the company's release and
 * capture, and what it kept without a recognized document; a company that never had it says so.
 * A production deployment (#50) has no release nor Sandbox: its capture is in Produção (#1387).
 */
export function Captures({
  org,
  companyId,
  archived = false,
  recovery,
  onRecovery,
}: {
  org: Organization;
  companyId: Id<"companies">;
  archived?: boolean;
  /** `?recuperacao=` of the address (#549): the key recovery followed, with its environment. */
  recovery?: unknown;
  onRecovery?: (value: string | null) => void;
}) {
  // Without an address to keep it (a test, an embedding), the page keeps it while it lives.
  const [ownRecovery, setOwnRecovery] = useState<string | null>(null);
  const followed = parseFollowed(onRecovery ? recovery : ownRecovery);
  const follow = (environment: "sandbox" | "production") => ({
    followed: followed?.environment === environment ? followed.operationId : null,
    onFollow: (operationId: Id<"operations"> | null) =>
      (onRecovery ?? setOwnRecovery)(
        operationId ? followedSearch({ environment, operationId }) : null,
      ),
  });
  // The console controls the company's stream, whichever project activated it; no grant.
  const canRead = org.role !== "developer";
  const ids = { organizationId: org.id, companyId };
  const release = useQuery(api.captureRelease.status, canRead ? ids : "skip");
  // Produção exists once the deployment offers it or the company used it. Before the first
  // release there is no production stream, and the server does not serve that environment.
  const production = !!release && (release.available || release.state !== "none");
  const used = !!release && release.state !== "none";
  const released = release?.state === "released";
  const [justEnabled, setJustEnabled] = useState(false);
  const { offered, choose } = useProductEnvironment();
  const { environment, own } = useScreenEnvironment();
  // Produção of the site, by the company's release; the deployment's own environment has none.
  const inProduction = environment === "production" && !own;
  const real = environment === "production";
  // The refused files of Produção come from either capture (ADR 0018), not only from this card's.
  const served = useQuery(
    api.documents.served,
    canRead && inProduction ? { ...ids, environment: "production" } : "skip",
  );
  const productionStream = useStreamClock(
    useQuery(
      api.captures.get,
      // The Sandbox asks only whether a released capture was ever started.
      canRead && (inProduction ? used : released) ? { ...ids, environment: "production" } : "skip",
    ),
  );
  const ownStream = useStreamClock(
    useQuery(api.captures.get, canRead && !inProduction ? { ...ids, environment } : "skip"),
  );
  // A pending item of the Início links here (#1188), and the console may be in the Sandbox.
  const termsDeadline = release?.termsUpdate?.deadline ?? null;
  const termsNow = useNow(termsDeadline);
  const termsOverdue = termsDeadline !== null && termsNow >= termsDeadline;
  const ownTitle = real ? "Captura de NF-e (Produção)" : "Captura de NF-e de teste (Sandbox)";
  const message = useSituationAnnouncement([
    inProduction && production && (!used || productionStream !== undefined)
      ? { label: "Captura de NF-e (Produção)", stream: productionStream ?? null, production: true }
      : null,
    ownStream !== undefined && !inProduction
      ? { label: ownTitle, stream: ownStream, production: real }
      : null,
  ]);
  if (!canRead)
    return (
      <Card title="Captura de NF-e">
        <Callout tone="info">
          A captura pelo painel exige papel de Leitura, Operador, Administrador ou Proprietário.
          Desenvolvedores acompanham as conexões pelos projetos.
        </Callout>
      </Card>
    );
  if (
    release === undefined ||
    (!inProduction && ownStream === undefined) ||
    ((inProduction ? used : released) && productionStream === undefined)
  )
    return (
      <Card title="Captura de NF-e">
        <SkeletonBlock label="Carregando captura…" />
      </Card>
    );
  // An address of the other environment (a link opened in a new tab starts in the Sandbox): said,
  // with the way there, instead of a recovery that silently is not shown (#549).
  const elsewhere =
    followed && followed.environment !== environment ? (
      <Callout
        tone="info"
        title={`Recuperação em ${followed.environment === "production" ? "Produção" : "Sandbox"}`}
        headingLevel={3}
        actions={
          offered?.includes(followed.environment) ? (
            <Button onClick={() => choose(followed.environment)}>
              {followed.environment === "production"
                ? "Trocar para Produção"
                : "Trocar para o Sandbox"}
            </Button>
          ) : null
        }
      >
        Este endereço acompanha uma recuperação pela chave{" "}
        {followed.environment === "production" ? "em Produção" : "no Sandbox"}, e o painel está{" "}
        {real ? "em Produção" : "no Sandbox"}.
      </Callout>
    ) : null;
  const productionCard = (
    <ProductionCard
      org={org}
      companyId={companyId}
      release={release}
      archived={archived}
      stream={productionStream ?? null}
      justEnabled={justEnabled}
      onEnabled={() => setJustEnabled(true)}
      onStartFocused={() => setJustEnabled(false)}
      {...follow("production")}
    />
  );
  if (inProduction)
    return (
      <>
        <p role="status" className="ui-visually-hidden">
          {message}
        </p>
        {elsewhere}
        {production ? (
          productionCard
        ) : (
          <Card title="Captura de NF-e (Produção)">
            <Callout tone="info">
              A captura de NF-e não está disponível em Produção para esta empresa. Troque para o
              Sandbox na lateral para usar a captura de teste.
            </Callout>
          </Card>
        )}
        {/* What the captures kept without a recognized document, in Produção: the import page
            reads the deployment's environment, so these are listed here, and Documentos points
            here. */}
        {served ? <RefusedFiles org={org} scope={{ ...ids, environment: "production" }} /> : null}
      </>
    );
  return (
    <>
      <p role="status" className="ui-visually-hidden">
        {message}
      </p>
      {elsewhere}
      {/* Produção offered and never used: it is released inside Produção, never from here. */}
      {production && !used && !archived && offered?.includes("production") ? (
        <Callout
          tone="info"
          title="Captura de NF-e em Produção"
          headingLevel={3}
          actions={<Button onClick={() => choose("production")}>Trocar para Produção</Button>}
        >
          Em Produção, a captura de NF-e lê na Receita as notas reais da empresa, e é lá que ela é
          ativada. Esta página mostra só o Sandbox.
        </Callout>
      ) : null}
      {released &&
      productionStream === null &&
      !termsOverdue &&
      !archived &&
      offered?.includes("production") ? (
        <Callout
          tone="info"
          title="A captura de NF-e em Produção foi ativada e ainda não foi iniciada"
          headingLevel={3}
          actions={<Button onClick={() => choose("production")}>Trocar para Produção</Button>}
        >
          A captura de teste, nesta página, não inicia a de Produção, que lê na Receita as notas
          reais da empresa.
          {org.capabilities.operateDocuments
            ? null
            : " Operador, Administrador ou Proprietário inicia a captura."}
        </Callout>
      ) : null}
      {termsOverdue && !archived && offered?.includes("production") ? (
        <Callout
          tone="warning"
          title="A captura de NF-e em Produção espera o aceite dos novos termos"
          headingLevel={3}
          actions={<Button onClick={() => choose("production")}>Trocar para Produção</Button>}
        >
          O prazo para aceitar a nova versão terminou. Sem o aceite, feito em Produção, a captura
          não consulta a Receita. Esta página mostra só o Sandbox.
        </Callout>
      ) : null}
      <Card
        title={ownTitle}
        description={`${real ? "Lê na Receita as NF-e em que a empresa é destinatária, com o certificado A1 dela." : "Consulta de teste das NF-e destinadas à empresa, sem validade fiscal."} A fonte pode entregar só o resumo de uma nota, sem os itens. A captura não manifesta; enviar um certificado não ativa a captura.`}
      >
        <Capture
          key={`${environment}-${companyId}`}
          scope={{ ...ids, environment }}
          stream={ownStream ?? null}
          writable={org.capabilities.operateDocuments}
          manager={org.capabilities.manageOrganization}
          owner={org.role === "owner"}
          org={org}
          archived={archived}
          {...follow(environment)}
        />
      </Card>
    </>
  );
}

/**
 * The CT-e and CT-e OS of the company (#542), beside the NF-e capture: its own stream, in the
 * Sandbox only, since the CT-e has no production release yet. In Produção it says so.
 */
export function CteCaptures({
  org,
  companyId,
  archived = false,
}: {
  org: Organization;
  companyId: Id<"companies">;
  archived?: boolean;
}) {
  const canRead = org.role !== "developer";
  const { environment, own } = useScreenEnvironment();
  const inProduction = environment === "production";
  const stream = useStreamClock(
    useQuery(
      api.captures.get,
      canRead && !inProduction
        ? { organizationId: org.id, companyId, environment: "sandbox", service: "cte-distribution" }
        : "skip",
    ),
  );
  const message = useSituationAnnouncement([
    stream !== undefined && !inProduction
      ? { label: "Captura de CT-e (Sandbox)", stream, production: false }
      : null,
  ]);
  // Without the reading role, the NF-e card above already says who reads the captures.
  if (!canRead) return null;
  if (inProduction)
    return (
      <Card title="Captura de CT-e (Produção)">
        <Callout tone="info">
          A captura de CT-e ainda não está disponível em Produção.
          {own ? null : " No Sandbox, ela pode ser testada sem validade fiscal."}
        </Callout>
      </Card>
    );
  return (
    <Card
      title="Captura de CT-e de teste (Sandbox)"
      description="Consulta de teste dos CT-e e CT-e OS em que a empresa é tomadora ou outra parte do documento, sem validade fiscal. A consulta usa o CNPJ numérico da empresa e a UF do endereço dela. Não há recuperação pela chave."
    >
      <p role="status" className="ui-visually-hidden">
        {message}
      </p>
      {stream === undefined ? (
        <SkeletonBlock label="Carregando captura de CT-e…" />
      ) : (
        <Capture
          key={`sandbox-cte-${companyId}`}
          scope={{ organizationId: org.id, companyId, environment: "sandbox" }}
          stream={stream}
          writable={org.capabilities.operateDocuments}
          manager={org.capabilities.manageOrganization}
          owner={org.role === "owner"}
          org={org}
          archived={archived}
          quiet
          service="cte-distribution"
        />
      )}
    </Card>
  );
}

/**
 * The NFS-e of the national queue (ADR 0018), beside the NF-e capture: in Produção, its own
 * release and capture; in the Sandbox, the test capture. Its main actions show as secondary ones
 * in the Sandbox, where the NF-e card above has the screen's main button; in Produção, only while
 * the interval form is not what the person came for.
 */
export function NfseCaptures({
  org,
  companyId,
  archived = false,
}: {
  org: Organization;
  companyId: Id<"companies">;
  archived?: boolean;
}) {
  const canRead = org.role !== "developer";
  const ids = { organizationId: org.id, companyId };
  const { environment, own } = useScreenEnvironment();
  const production = environment === "production";
  // A production deployment (#50) has no NFS-e capture (ADR 0018, §1).
  const shown = canRead && !(production && own);
  const release = useQuery(api.nfseCaptureRelease.status, shown && production ? ids : "skip");
  // Before the first release the server does not serve Produção: no stream to ask for.
  const used = !!release && release.state !== "none";
  const stream = useStreamClock(
    useQuery(
      api.captures.get,
      shown && (!production || used)
        ? { ...ids, environment, service: "nfse-distribution" }
        : "skip",
    ),
  );
  const [justEnabled, setJustEnabled] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const message = useSituationAnnouncement([
    stream !== undefined
      ? {
          label: `Captura de NFS-e (${production ? "Produção" : "Sandbox"})`,
          stream,
          production,
        }
      : null,
  ]);
  // Without the reading role, the NF-e card above already says who reads the captures.
  if (!shown) return null;
  const announcement = (
    <p role="status" className="ui-visually-hidden">
      {message}
    </p>
  );
  const capture = (released: boolean) =>
    stream === undefined ? (
      <SkeletonBlock label="Carregando captura de NFS-e…" />
    ) : (
      <Capture
        key={`${environment}-nfse-${companyId}`}
        scope={{ ...ids, environment }}
        stream={stream}
        writable={released && org.capabilities.operateDocuments}
        manager={released && org.capabilities.manageOrganization}
        owner={released && org.role === "owner"}
        org={org}
        off={!released}
        archived={archived}
        focusStart={production && justEnabled}
        onStartFocused={() => setJustEnabled(false)}
        quiet
        service="nfse-distribution"
      />
    );
  if (!production)
    return (
      <Card
        title="Captura de NFS-e de teste (Sandbox)"
        description="Consulta de teste das NFS-e em que a empresa é prestadora, tomadora ou intermediária, sem validade fiscal."
      >
        {announcement}
        {capture(true)}
      </Card>
    );
  return (
    <Card
      title="Captura de NFS-e (Produção)"
      titleRef={title}
      description="Lê no Ambiente Nacional as NFS-e em que a empresa é prestadora, tomadora ou intermediária, também as emitidas fora da Freecorps. Uma nota que não aparece pode existir: o município pode ainda não ter compartilhado a nota."
    >
      {announcement}
      {release === undefined ? (
        <SkeletonBlock label="Carregando captura de NFS-e…" />
      ) : (
        <div className="ui-stack capture-production">
          <NfseRelease
            organizationId={org.id}
            companyId={companyId}
            status={release}
            onEnabled={() => setJustEnabled(true)}
            title={title}
            hasStream={!!stream}
            archived={archived}
          />
          {/* Turned off and never started, there is nothing to read: the line above says it. */}
          {release.state === "released" || stream ? (
            <div className="capture-production__panel">{capture(release.state === "released")}</div>
          ) : null}
        </div>
      )}
    </Card>
  );
}

/**
 * Produção (ADR 0007): the company's release on top, as a form or a summary line, then its
 * capture, which starts here and, once the release is withdrawn, stays for reading only.
 */
function ProductionCard({
  org,
  companyId,
  release,
  archived,
  stream,
  justEnabled,
  onEnabled,
  onStartFocused,
  followed,
  onFollow,
}: {
  org: Organization;
  companyId: Id<"companies">;
  release: ReleaseStatus;
  archived: boolean;
  stream: Stream | null;
  justEnabled: boolean;
  onEnabled: () => void;
  onStartFocused: () => void;
  followed: Id<"operations"> | null;
  onFollow: (operationId: Id<"operations"> | null) => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  // While the interval is being changed, saving it is the card's main action.
  const [editing, setEditing] = useState(false);
  const released = release.state === "released";
  return (
    <Card
      title="Captura de NF-e (Produção)"
      titleRef={title}
      description="Lê na Receita as NF-e em que a empresa é destinatária, com o certificado A1 dela. Os documentos ficam em Documentos › Produção, separados do Sandbox. A Receita pode entregar só o resumo de uma nota, sem os itens; a captura não manifesta."
    >
      <div className="ui-stack capture-production">
        <FiscalCapture
          organizationId={org.id}
          companyId={companyId}
          status={release}
          onEnabled={onEnabled}
          title={title}
          hasStream={!!stream}
          archived={archived}
          onEditingChange={setEditing}
        />
        {/* Turned off and never started, there is nothing to read: the line above says it. */}
        {released || stream ? (
          <div className="capture-production__panel">
            <Capture
              key={`production-${companyId}`}
              scope={{ organizationId: org.id, companyId, environment: "production" }}
              stream={stream}
              writable={released && org.capabilities.operateDocuments}
              manager={released && org.capabilities.manageOrganization}
              owner={released && org.role === "owner"}
              org={org}
              off={!released}
              archived={archived}
              focusStart={justEnabled}
              onStartFocused={onStartFocused}
              quiet={editing}
              followed={followed}
              onFollow={onFollow}
            />
          </div>
        ) : null}
        <SupportReferences organizationId={org.id} companyId={companyId} />
      </div>
    </Card>
  );
}
