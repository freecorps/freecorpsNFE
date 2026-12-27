import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import { formatIsoDateTime } from "../../../../packages/fiscal-core/src/display";
import { checkJustification } from "../../../../packages/fiscal-nfe/src/issuance/justification";
import {
  FAILED_NO_OUTCOME,
  operationLabels,
} from "../../../../platform/convex/lib/operationLabels";
import { useQuery } from "../lib/convex-query";
import { errorCode, messageForError } from "../lib/errors";
import {
  controlProps,
  ErrorSummary,
  focusField,
  useFocusOnRequest,
  type FieldErrors,
} from "../lib/field";
import { formatBrasiliaInstant, formatBRL, formatDateTime } from "../lib/format";
import { CopyButton, SupportLink, useNow } from "../lib/product-components";
import type { Organization } from "../organizations/organizations";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { FormField, Input, Textarea, useFieldErrors } from "../ui/form";
import { Callout, Card, DescriptionList, SkeletonBlock, StatusBadge } from "../ui/layout";
import { CursorPager, firstPage, type PageCursor } from "../ui/pagination";
import { formatBytes } from "../billing/usage-format";
import type { UsageOrg } from "../billing/usage-messages";
import { NfeArtifactDownload } from "./nfe-artifact-download";
import { nfeCodeLabel, refusalReasons } from "./nfe-codes";
import { nfeFieldMessages, refusedField, SERIES_HELP, type NfeScope } from "./nfe-profile";

/**
 * Cancellation (110111) and voiding (inutilização) of the NF-e 55 in the console (#595). The
 * server decides who may ask, what is cancellable and voidable and when; the screen only hides the
 * actions that would surely be refused and shows the persisted state, never a success before the
 * authority's protocol.
 */
type View = FunctionReturnType<typeof api.nfeIssuanceConsole.detail>;
type Cancellation = View["cancellations"][number];
type Voiding = FunctionReturnType<typeof api.nfeIssuanceConsole.voidings>["page"][number];
type Decision = Voiding["decision"];

/** Mirrors `NFE_CANCEL_DEADLINE_MS` of the server: 24 hours from the authorization protocol. */
const CANCEL_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Mirrors `MAX_NFE_VOIDING_RANGE`. */
const MAX_RANGE = 20;
/** Mirrors `MAX_NFE_SERIES`. */
const MAX_SERIES = 889;

const eventStates: Record<Cancellation["state"], [string, "neutral" | "success" | "danger"]> = {
  processing: ["Em andamento", "neutral"],
  registered: ["Registrado", "success"],
  rejected: ["Rejeitado", "danger"],
};
/** `NFE_HOLD_RELEASED`: closed by a person's decision (#919), not refused by the authority. */
const RELEASED = "NFE_HOLD_RELEASED";
const EventState = ({
  state,
  operation,
  code,
  held,
}: {
  state: Cancellation["state"];
  /** Of the request's own operation: a pending one that stopped says so (#1518). */
  operation: string | null;
  code?: string | null;
  /**
   * Waiting for a person's decision, not for the authority. Required, so that no request is shown
   * without answering it: the voiding (#1281) and then the cancellation (#1301) did.
   */
  held: boolean;
}) =>
  held ? (
    <StatusBadge tone="warning">Retido</StatusBadge>
  ) : state === "rejected" && code === RELEASED ? (
    <StatusBadge tone="neutral">Encerrado por decisão</StatusBadge>
  ) : state === "processing" && operation === "failed" ? (
    <StatusBadge tone={operationLabels.failed.tone}>{FAILED_NO_OUTCOME}</StatusBadge>
  ) : state === "processing" && operation === "paused" ? (
    <StatusBadge tone={operationLabels.paused.tone}>Pausado</StatusBadge>
  ) : (
    <StatusBadge tone={eventStates[state][1]}>{eventStates[state][0]}</StatusBadge>
  );

/** What the support needs from a stopped request: the issuance's own reference is another one. */
const StoppedReference = ({
  org,
  request,
  held,
}: {
  org: Pick<Organization, "role"> & UsageOrg;
  request: { state: string; operationId: string; operationState: string | null };
  held: boolean;
}) =>
  !held &&
  request.state === "processing" &&
  (request.operationState === "failed" || request.operationState === "paused") ? (
    <p className="company-row__meta fiscal-key">
      Referência do pedido: <code>{request.operationId}</code>
      <CopyButton value={request.operationId} label="Copiar referência do pedido" />
      <SupportLink org={org} reference={request.operationId} />
    </p>
  ) : null;

/** Owner, admin or operator ask for one cancellation or voiding; the server checks it again. */
export const canRequestNfeEvents = (org: Pick<Organization, "role">) =>
  org.role === "owner" || org.role === "admin" || org.role === "operator";
/** A range of more than one number is the owner's or the admin's (ADR 0016, §8). */
export const canVoidNfeRange = (org: Pick<Organization, "role">) =>
  org.role === "owner" || org.role === "admin";

const eventMessages: Record<string, string> = {
  NFE_JUSTIFICATION_INVALID:
    "Descreva a justificativa com 15 a 255 caracteres, sem quebras de linha nem caracteres especiais.",
  NFE_ISSUANCE_NOT_CANCELLABLE: "Só uma NF-e autorizada pode ser cancelada.",
  NFE_CANCEL_DEADLINE_EXPIRED:
    "O prazo de cancelamento acabou: ele é de 24 horas a partir da autorização.",
  NFE_EVENT_TRANSPORT_UNAVAILABLE:
    "O autorizador que decidiu esta emissão não atende mais a empresa: ela saiu da homologação da SEFAZ. Fale com a Freecorps para voltar a enviar eventos.",
  NFE_AUTHORIZER_UF_UNSUPPORTED:
    "A homologação da SEFAZ desta versão não atende a UF do emitente. Nada foi enviado.",
  CERTIFICATE_UNAVAILABLE:
    "A empresa não tem certificado A1 ativo e válido para assinar este pedido na homologação da SEFAZ. Nada foi enviado.",
  NFE_VOIDING_INVALID: "Informe uma série e uma faixa de números válidas.",
  NFE_VOIDING_RANGE_TOO_LARGE: `A faixa tem mais de ${MAX_RANGE} números. Divida o pedido.`,
  NFE_VOIDING_NUMBER_UNKNOWN:
    "Algum número da faixa não tem emissão rejeitada nesta empresa. Só números de emissões rejeitadas são inutilizados.",
  NFE_VOIDING_NUMBER_PENDING: "Algum número da faixa já tem uma inutilização em andamento.",
  NFE_VOIDING_NUMBER_NOT_VOIDABLE:
    "Só números de emissões rejeitadas são inutilizados. Número autorizado, denegado, cancelado ou já inutilizado não entra.",
  NFE_VOIDING_RANGE_MIXED:
    "A faixa mistura emitentes ou autorizadores diferentes. Peça cada parte separadamente.",
  SCOPE_DENIED: "Seu papel não permite este pedido.",
  NFE_RELEASE_EVIDENCE_INVALID:
    "Descreva a evidência conferida no autorizador com 20 a 1000 caracteres.",
  NFE_EVENT_NOT_HELD:
    "Este pedido não está mais retido: ele foi registrado ou encerrado. O estado atual aparece acima.",
  NFE_HOLD_NOT_PAUSED:
    "A operação deste pedido ainda está tentando reconciliar. Aguarde ela pausar ou pause-a em Operações.",
  NFE_HOLD_STALE:
    "A última tentativa não terminou nesta retenção. Retome a operação em Operações para reconciliar de novo antes de encerrar.",
  RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
};
export function nfeEventError(error: unknown, what: string) {
  return messageForError(
    error,
    eventMessages,
    `Não foi possível confirmar o pedido de ${what}. Envie de novo: a mesma tentativa não gera dois pedidos.`,
    `O servidor recusou o pedido de ${what}.`,
  );
}

const collapse = (text: string) => text.trim().replace(/\s+/g, " ");
/** The server's own check (length and characters of `xJust`), before the dialog opens. */
function validJustification(text: string) {
  try {
    return !!checkJustification(text);
  } catch {
    return false;
  }
}

/** The authority's own rejection reasons follow; the internal code is not for the user. */
export const rejectionLabel = (code: string) =>
  code === "NFE_AUTHORITY_REJECTED" ? "Recusado pelo autorizador:" : nfeCodeLabel(code);
const reasonsOf = (rejections: Array<{ code: string | null; message: string }>) =>
  refusalReasons(rejections)
    .map((r) => `${r.code ?? ""} ${r.message}`.trim())
    .join("; ");

/**
 * Opening a form unmounts its button, and closing it unmounts the form: without this the focus
 * falls to the page body. Back to the button, or to the card's title when the button is gone.
 */
function useReturnFocus() {
  const opener = useRef<HTMLButtonElement>(null),
    title = useRef<HTMLHeadingElement>(null);
  const [closed, setClosed] = useState(0);
  // An effect, not a frame: it runs after the confirmation dialog frees the inert page.
  useFocusOnRequest(closed, () => (opener.current ?? title.current)?.focus());
  return { opener, title, restore: () => setClosed((n) => n + 1) };
}

type Refusal = { errors: FieldErrors; general: string; request: number };
/** The fields of an event besides the justification, in form order. */
type ExtraFields = {
  labels: Array<[id: string, label: string]>;
  check: () => FieldErrors;
  /** The field a server refusal is about, with its message; null when it is about none of them. */
  refused: (error: unknown, message: string) => FieldErrors | null;
  render: (errors: FieldErrors, edited: (...ids: string[]) => void) => ReactNode;
};

/**
 * The justification asked by both events: the form collects and checks, and only the confirmation
 * dialog sends, because the authority never undoes the event. The key of the attempt stays while
 * the payload is the same, so a resend after a lost answer replays the same request instead of a
 * second one.
 */
function JustificationForm({
  id,
  what,
  legend,
  help,
  fields,
  payload,
  confirmation,
  send,
  onClose,
  returnFocusTo,
  hidden = false,
  onInterrupted,
}: {
  id: string;
  what: "cancelamento" | "inutilização";
  legend: string;
  help: string;
  fields?: ExtraFields;
  payload: Record<string, unknown>;
  confirmation: {
    title: string;
    description: string;
    items: Array<{ term: string; value: ReactNode }>;
  };
  send: (idempotencyKey: string, justification: string) => Promise<unknown>;
  onClose: () => void;
  /** Where the focus goes if the form leaves with the dialog open, as when the deadline passes. */
  returnFocusTo: () => HTMLElement | null;
  /** The screen hid the form without closing it: the dialog, outside it in the page, closes. */
  hidden?: boolean;
  /** The dialog closed that way, and the focus it had needs a place on the screen now shown. */
  onInterrupted?: () => void;
}) {
  const [justification, setJustification] = useState("");
  const [refusal, setRefusal] = useState<Refusal>({ errors: {}, general: "", request: 0 });
  const [confirming, setConfirming] = useState(false);
  const [interrupted, setInterrupted] = useState(0);
  if (hidden && confirming) {
    setConfirming(false);
    setInterrupted(interrupted + 1);
  }
  useFocusOnRequest(interrupted, () => onInterrupted?.());
  // The request outlives the dialog when the screen hides the form: until the answer, the form
  // stays locked, so that nobody edits or closes it under a request still in flight.
  const [sending, setSending] = useState(false);
  const inFlight = useRef<Promise<string> | null>(null);
  const attempt = useRef<{ key: string; payload: string } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // Opened by its button: the first field takes the focus the button had.
  useEffect(() => form.current?.querySelector<HTMLElement>("input, textarea")?.focus(), []);
  const field = `${id}-justification`;
  const labels: ExtraFields["labels"] = [...(fields?.labels ?? []), [field, "Justificativa"]];
  const { errors, general, request } = refusal;
  const invalid = labels.filter(([name]) => errors[name]);
  const firstInvalid = invalid[0]?.[0];
  // A refusal without a field focuses the summary instead (`focusKey` below).
  useFocusOnRequest(firstInvalid ? request : null, () => {
    if (firstInvalid) focusField(firstInvalid);
  });
  const text = collapse(justification);
  const refuse = (found: FieldErrors, message = "") =>
    setRefusal((current) => ({ errors: found, general: message, request: current.request + 1 }));
  const edited = (...ids: string[]) =>
    setRefusal((current) =>
      ids.some((name) => current.errors[name])
        ? {
            ...current,
            errors: Object.fromEntries(
              Object.entries(current.errors).filter(([name]) => !ids.includes(name)),
            ),
          }
        : current,
    );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (confirming || sending) return;
    const found = { ...fields?.check() };
    if (!validJustification(text)) found[field] = eventMessages.NFE_JUSTIFICATION_INVALID!;
    if (Object.keys(found).length) return refuse(found);
    setRefusal((current) => ({ ...current, errors: {}, general: "" }));
    setConfirming(true);
  }
  // Two clicks can arrive before the button is drawn disabled: both wait for the same request.
  const confirm = () => (inFlight.current ??= sendAttempt());
  async function sendAttempt() {
    setSending(true);
    const current = JSON.stringify({ ...payload, text });
    if (attempt.current?.payload !== current)
      attempt.current = { key: `console-${id}-${crypto.randomUUID()}`, payload: current };
    try {
      await send(attempt.current.key, text);
      inFlight.current = null;
      setSending(false);
      onClose();
    } catch (error) {
      const message = nfeEventError(error, what);
      const found =
        errorCode(error) === "NFE_JUSTIFICATION_INVALID"
          ? { [field]: message }
          : (fields?.refused(error, message) ?? null);
      inFlight.current = null;
      setSending(false);
      // The refusal belongs to the form: the dialog closes, and the focus goes to what to fix.
      setConfirming(false);
      if (found) refuse(found);
      else refuse({}, message);
    }
    return "";
  }
  const hint = (
    <>
      <span className="fiscal-num">{text.length}/255</span> caracteres, mínimo 15. {help}
      {/* The same tip as the NFS-e form, inline: importing it would pull that form in. */}
      <small className="fiscal-simulator-tip">
        <strong>Dica do simulador:</strong> <code>[simular:rejeicao]</code> na justificativa ensaia
        uma recusa do autorizador simulado. Na homologação da SEFAZ a justificativa vai como está.
      </small>
    </>
  );
  return (
    <form ref={form} onSubmit={submit} className="ui-form fiscal-cancel-form" noValidate>
      <ErrorSummary
        id={`${id}-errors`}
        title={
          general
            ? "O pedido não foi confirmado"
            : invalid.length === 1
              ? "Confira o campo antes de pedir"
              : `Confira os ${invalid.length} campos antes de pedir`
        }
        errors={errors}
        fields={labels}
        general={general}
        focusKey={general ? request : 0}
      />
      <fieldset className="fiscal-fieldset" disabled={sending} aria-busy={sending}>
        <legend className="fiscal-legend">{legend}</legend>
        {fields?.render(errors, edited)}
        <FormField id={field} label="Justificativa" help={hint} error={errors[field]}>
          <Textarea
            {...controlProps(field, errors[field], hint)}
            value={justification}
            onChange={(e) => {
              setJustification(e.target.value);
              edited(field);
            }}
            rows={3}
          />
        </FormField>
      </fieldset>
      <div className="ui-actions">
        <Button type="submit" variant="danger" disabled={sending}>
          Revisar {what}
        </Button>
        <Button disabled={sending} onClick={onClose}>
          Voltar
        </Button>
      </div>
      {/* Always there and outside the busy fields: a reader may skip a region born under them. */}
      <p className={sending ? "ui-help" : "ui-visually-hidden"} role="status">
        {sending
          ? "Aguardando o servidor aceitar o pedido. Os campos ficam travados até a resposta."
          : ""}
      </p>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={confirmation.title}
        description={confirmation.description}
        confirmLabel={`Confirmar ${what}`}
        busyLabel="Enviando…"
        cancelLabel="Revisar"
        // The second click of a double click on "Revisar…" never decides for the person.
        settleMs={350}
        returnFocusTo={returnFocusTo}
        onConfirm={confirm}
      >
        <DescriptionList
          className="fiscal-summary"
          items={[...confirmation.items, { term: "Justificativa", value: text }]}
        />
      </ConfirmDialog>
    </form>
  );
}

/** Where the event goes, said in the confirmation; the NF-e has no Produção here. */
const destination = (view: Pick<View, "transport">) =>
  view.transport === "sefaz-homologacao"
    ? "Sandbox, na homologação da SEFAZ, sem validade fiscal"
    : "Sandbox, no autorizador simulado, sem validade fiscal";

const integer = (text: string) => (/^\d{1,9}$/.test(text.trim()) ? Number(text) : 0);
/** The refusals of a range that name one of its numbers (`field: "number:7"`). */
const NUMBER_REFUSALS = new Set([
  "NFE_VOIDING_NUMBER_UNKNOWN",
  "NFE_VOIDING_NUMBER_PENDING",
  "NFE_VOIDING_NUMBER_NOT_VOIDABLE",
  "NFE_VOIDING_RANGE_MIXED",
]);
const SERIES = "nfe-void-series",
  FIRST = "nfe-void-first",
  LAST = "nfe-void-last";

/** What the server would refuse in the range (`requestNfeVoiding`), as feedback on each field. */
function rangeErrors(series: string, first: string, last: string): FieldErrors {
  const errors: FieldErrors = {};
  if (!/^(?:0|[1-9]\d{0,2})$/.test(series.trim()) || Number(series) > MAX_SERIES)
    errors[SERIES] = nfeFieldMessages.series;
  const from = integer(first),
    to = last.trim() ? integer(last) : from;
  if (!from) errors[FIRST] = "Informe um número inteiro a partir de 1.";
  if (last.trim() && !to) errors[LAST] = "Informe um número inteiro a partir de 1.";
  else if (from && to < from) errors[LAST] = "Informe um número final maior ou igual ao inicial.";
  else if (from && to - from + 1 > MAX_RANGE)
    errors[LAST] = eventMessages.NFE_VOIDING_RANGE_TOO_LARGE!;
  return errors;
}

/** The field the server refused: the series, or the end of the range with the number it named. */
function refusedRange(error: unknown, message: string, first: number): FieldErrors | null {
  const code = errorCode(error);
  if (code === "NFE_VOIDING_RANGE_TOO_LARGE") return { [LAST]: message };
  if (code === "NFE_VOIDING_INVALID" && refusedField(error) === "series")
    return { [SERIES]: nfeFieldMessages.series };
  if (!NUMBER_REFUSALS.has(code)) return null;
  const number = /^number:(\d+)$/.exec(refusedField(error))?.[1];
  if (!number) return { [FIRST]: message };
  return {
    [Number(number) === first ? FIRST : LAST]: `${message} Primeiro número recusado: ${number}.`,
  };
}

/** Owner or admin end a hold (#919); the server checks it again. */
export const canReleaseNfeHold = (org: Pick<Organization, "role">) =>
  org.role === "owner" || org.role === "admin";

const holdReasons: Record<NonNullable<Decision["hold"]>["code"], string> = {
  NFE_EVENT_MISMATCH:
    "A consulta ao autorizador achou um cancelamento desta chave com outro conteúdo, que não é o evento deste pedido. A plataforma não registra o evento de outro pedido nem reenvia o deste.",
  NFE_VOIDING_CONFLICT:
    "O autorizador respondeu que parte da faixa já foi usada ou já tem outra inutilização. A plataforma não libera a faixa sem saber qual dos dois aconteceu.",
  NFE_VOIDING_REJECTED_AFTER_RESEND:
    "O reenvio foi rejeitado, mas o primeiro envio pode ter inutilizado a faixa, e a inutilização não tem consulta. A plataforma mantém a faixa retida.",
};

/**
 * A request the worker holds without a decision (#919): why, what the authority said and, for the
 * owner or admin once its operation paused, the form that ends the hold with the evidence they
 * checked. After the release, who decided, when and on what evidence.
 */
function HoldDecision({
  id,
  decision,
  title,
  freed,
  org,
  release,
}: {
  id: string;
  decision: Decision;
  title: string;
  /** What the release frees, with its adjective: "a NF-e livre", "os números livres". */
  freed: string;
  org: Pick<Organization, "role">;
  release: (evidence: string) => Promise<string>;
}) {
  const [open, setOpen] = useState(false);
  const focus = useReturnFocus();
  if (decision.release)
    return (
      <p className="company-row__meta">
        Retenção encerrada por {decision.release.decidedBy ?? "uma pessoa que não é mais membro"} em{" "}
        {formatDateTime(decision.release.at)}, sem envio ao autorizador. Evidência declarada:{" "}
        {decision.release.evidence}
      </p>
    );
  if (!decision.hold) return null;
  const hold = decision.hold;
  return (
    <Callout tone="warning" title={title}>
      <p>{holdReasons[hold.code]}</p>
      {hold.rejections.length ? (
        <p>
          Resposta do autorizador: <span className="ui-mono">{reasonsOf(hold.rejections)}</span>
        </p>
      ) : null}
      <p>
        Confira o número ou o evento no portal do autorizador. Encerrar a retenção fecha este pedido
        sem registro aqui e deixa {freed} para um novo pedido. Nada é enviado ao fisco, e o XML
        assinado e as tentativas continuam guardados.
      </p>
      {!decision.paused ? (
        <p>
          A operação ainda tenta reconciliar. O encerramento fica disponível quando ela pausar, ou
          depois de pausá-la em Operações.
        </p>
      ) : !decision.current ? (
        <p>
          A última tentativa não terminou nesta retenção, por exemplo porque a operação foi pausada
          no meio de um envio. Retome a operação em Operações para reconciliar de novo antes de
          encerrar.
        </p>
      ) : !canReleaseNfeHold(org) ? (
        <p>Só proprietário ou administrador encerram a retenção.</p>
      ) : open ? (
        <EvidenceForm
          id={id}
          release={release}
          onClose={() => {
            setOpen(false);
            focus.restore();
          }}
        />
      ) : (
        <div className="ui-actions">
          <Button ref={focus.opener} onClick={() => setOpen(true)}>
            Encerrar a retenção
          </Button>
        </div>
      )}
    </Callout>
  );
}

function EvidenceForm({
  id,
  release,
  onClose,
}: {
  id: string;
  release: (evidence: string) => Promise<string>;
  onClose: () => void;
}) {
  const [evidence, setEvidence] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const fields = useFieldErrors(busy);
  // Opened by its button: the field takes the focus the button had.
  useEffect(() => field.current?.focus(), []);
  const length = collapse(evidence).length;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    const refused = length < 20 || length > 1000;
    const missing = "Descreva a evidência com 20 a 1000 caracteres.";
    if (fields.refuse(refused ? { [`${id}-evidence`]: missing } : {})) return;
    setBusy(true);
    const failure = await release(collapse(evidence));
    setBusy(false);
    if (failure) setError(failure);
    else onClose();
  }
  return (
    <form onSubmit={submit} aria-busy={busy} className="ui-form" {...fields.props}>
      <fieldset className="fiscal-fieldset" disabled={busy}>
        <legend className="fiscal-legend">Encerrar a retenção</legend>
        <FormField
          id={`${id}-evidence`}
          label="Evidência conferida no autorizador"
          help={
            <>
              <span className="fiscal-num">{length}/1000</span> caracteres, mínimo 20. Diga o que
              consultou, quando e o que o autorizador mostrou.
            </>
          }
          error={fields.errors[`${id}-evidence`]}
        >
          <Textarea
            {...fields.control(`${id}-evidence`, true)}
            ref={field}
            value={evidence}
            onChange={(e) => setEvidence(e.target.value)}
            maxLength={1000}
            rows={3}
          />
        </FormField>
      </fieldset>
      {error && (
        <Callout tone="danger" role="alert">
          <p>{error}</p>
        </Callout>
      )}
      <div className="ui-actions">
        <Button
          type="submit"
          variant="danger"
          loading={busy}
          loadingLabel="Encerrando…"
          disabled={busy}
        >
          Confirmar encerramento
        </Button>
        <Button disabled={busy} onClick={onClose}>
          Voltar
        </Button>
      </div>
    </form>
  );
}

function protocolText(protocol: Cancellation["protocol"]) {
  if (!protocol) return "—";
  return [
    `cStat ${protocol.status}`,
    protocol.number ? `nProt ${protocol.number}` : null,
    protocol.receivedAt ? formatIsoDateTime(protocol.receivedAt) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

const decisionOf = (view: View, cancellationId: string) =>
  view.cancellationDecisions.find((item) => item.cancellationId === cancellationId) ?? null;
/** A released request keeps its hold in the decision: only one still in progress is held. */
const isHeldCancellation = (view: View, item: Cancellation) =>
  item.state === "processing" && !!decisionOf(view, item.id)?.hold;

/** The cancellation requests of an issuance and, while allowed, the form of a new one. */
export function NfeCancellationCard({
  org,
  scope,
  view,
}: {
  org: Pick<Organization, "role"> & UsageOrg;
  scope: NfeScope;
  view: View;
}) {
  const cancel = useMutation(api.nfeIssuanceConsole.cancel);
  const releaseHold = useMutation(api.nfeIssuanceConsole.releaseHold);
  const [open, setOpen] = useState(false);
  const focus = useReturnFocus();
  const processing = view.cancellations.find((c) => c.state === "processing");
  const pending = !!processing;
  const held = view.cancellations.some((c) => isHeldCancellation(view, c));
  const authorizedAt = view.protocol?.receivedAt ? Date.parse(view.protocol.receivedAt) : NaN;
  const deadline = authorizedAt + CANCEL_WINDOW_MS;
  // The window closes with the page open too, and takes the form with it if it is open.
  const now = useNow(Number.isFinite(deadline) ? deadline + 1 : null);
  const inTime = Number.isFinite(deadline) && now <= deadline;
  const allowed = view.state === "authorized" && !pending && canRequestNfeEvents(org);
  if (!view.cancellations.length && view.state !== "authorized") return null;
  return (
    <Card title="Cancelamento" titleRef={focus.title}>
      <div className="fiscal-stack">
        {view.cancellations.length ? (
          <ul className="company-rows company-rows--inset" aria-label="Pedidos de cancelamento">
            {view.cancellations.map((item) => (
              <li key={item.id}>
                <p className="company-row__title">
                  Pedido {item.sequence}{" "}
                  <EventState
                    state={item.state}
                    operation={item.operationState}
                    code={item.code}
                    held={isHeldCancellation(view, item)}
                  />
                </p>
                <p className="company-row__meta">
                  {formatDateTime(item.createdAt)} · {item.justification}
                </p>
                <StoppedReference org={org} request={item} held={isHeldCancellation(view, item)} />
                {item.protocol ? (
                  <p className="company-row__meta ui-mono">{protocolText(item.protocol)}</p>
                ) : null}
                {item.recoveredByConsult ? (
                  <p className="company-row__meta">
                    A resposta do envio não chegou; a consulta ao autorizador encontrou o evento,
                    sem reenviar.
                  </p>
                ) : null}
                {item.state === "rejected" && item.code !== RELEASED ? (
                  <p className="company-row__meta">
                    {item.code ? rejectionLabel(item.code) : null} {reasonsOf(item.rejections)}
                  </p>
                ) : null}
                {decisionOf(view, item.id) ? (
                  <HoldDecision
                    id={`nfe-hold-${item.id}`}
                    decision={decisionOf(view, item.id)!}
                    title="Cancelamento retido"
                    freed="a NF-e livre"
                    org={org}
                    release={async (evidence) => {
                      try {
                        await releaseHold({
                          ...scope,
                          target: { cancellationId: item.id },
                          evidence,
                        });
                        return "";
                      } catch (failure) {
                        return nfeEventError(failure, "encerramento");
                      }
                    }}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {pending ? (
          <p className="ui-help">
            {held
              ? "O pedido está retido, e só um proprietário ou administrador encerra a retenção. Enquanto isso, a NF-e continua autorizada aqui e não aceita outro pedido de cancelamento."
              : processing?.operationState === "failed"
                ? "A operação terminou sem resposta registrada do autorizador: a NF-e pode estar cancelada ou não. Procure o suporte com a referência do pedido."
                : processing?.operationState === "paused"
                  ? "As tentativas foram suspensas sem confirmar o cancelamento. A retomada consulta antes de reenviar."
                  : "O pedido foi aceito e aguarda o registro do evento. A NF-e continua autorizada até lá."}
          </p>
        ) : null}
        {view.state === "authorized" && !pending ? (
          inTime ? (
            <p className="ui-help">
              O prazo de cancelamento termina em{" "}
              <span className="ui-mono">{formatBrasiliaInstant(deadline)}</span>, no horário de
              Brasília, 24 horas depois da autorização.
            </p>
          ) : (
            <p className="ui-help">
              O prazo de 24 horas para cancelar esta NF-e terminou. O autorizador recusa o evento.
            </p>
          )
        ) : null}
        {allowed && inTime ? (
          open ? (
            <JustificationForm
              id="nfe-cancel"
              what="cancelamento"
              legend="Pedir cancelamento"
              help="O cancelamento é um evento fiscal e não pode ser desfeito."
              payload={{ issuanceId: view.id }}
              confirmation={{
                title: "Cancelar esta NF-e?",
                description:
                  "O cancelamento não pode ser desfeito. A NF-e só fica cancelada quando o autorizador registrar o evento.",
                items: [
                  { term: "Nota", value: `NF-e série ${view.series} nº ${view.number}` },
                  { term: "Destinatário", value: view.recipient.name },
                  {
                    term: "Valor",
                    value: <span className="fiscal-num">{formatBRL(view.invoiceAmount)}</span>,
                  },
                  { term: "Ambiente", value: destination(view) },
                ],
              }}
              send={(idempotencyKey, justification) =>
                cancel({ ...scope, issuanceId: view.id, justification, idempotencyKey })
              }
              onClose={() => {
                setOpen(false);
                focus.restore();
              }}
              returnFocusTo={() => focus.title.current}
            />
          ) : (
            <div className="ui-actions">
              <Button ref={focus.opener} variant="danger" onClick={() => setOpen(true)}>
                Cancelar esta NF-e
              </Button>
            </div>
          )
        ) : null}
      </div>
    </Card>
  );
}

const voidingStates: Record<NonNullable<View["voiding"]>["state"], string> = {
  processing: "Inutilização em andamento: aguardando a homologação do autorizador.",
  registered: "Número inutilizado pelo autorizador.",
  rejected: "Inutilização rejeitada.",
};

/** A pending voiding whose operation stopped. */
const stoppedVoidings: Record<string, string> = {
  paused:
    "As tentativas foram suspensas sem confirmar a inutilização. A retomada consulta antes de reenviar.",
  failed:
    "A operação terminou sem resposta registrada do autorizador: o número pode estar inutilizado ou não. Procure o suporte com a referência do pedido, que está na lista de inutilizações da empresa.",
};

/** The voiding of a rejected issuance's number, and the form that asks for it. */
export function NfeVoidingCard({
  org,
  scope,
  view,
  showHeld,
}: {
  org: Pick<Organization, "role">;
  scope: NfeScope;
  view: View;
  /** Goes to the company's held voidings, where the hold is resolved. */
  showHeld: () => void;
}) {
  const voidNumbers = useMutation(api.nfeIssuanceConsole.voidNumbers);
  const [open, setOpen] = useState(false);
  const focus = useReturnFocus();
  // 539: another NF-e holds this number at the authority; the server refuses its voiding.
  const occupied = view.rejections.some((item) => item.code === "539");
  const allowed =
    view.state === "rejected" && !view.voiding && !occupied && canRequestNfeEvents(org);
  if (!view.voiding && view.state !== "rejected") return null;
  return (
    <Card title="Inutilização do número" titleRef={focus.title}>
      <div className="fiscal-stack">
        {view.voiding ? (
          <DescriptionList
            items={[
              {
                term: "Situação",
                value: (
                  <span className="fiscal-situation" aria-live="polite">
                    <EventState
                      state={view.voiding.state}
                      operation={view.voiding.operationState}
                      held={view.voidingHeld}
                    />
                    <span className="fiscal-note">
                      {view.voidingHeld
                        ? "Inutilização retida: a resposta do autorizador não registra nem libera o número. A retenção se resolve na lista de inutilizações da empresa, por um proprietário ou administrador."
                        : (view.voiding.state === "processing" &&
                            stoppedVoidings[view.voiding.operationState ?? ""]) ||
                          voidingStates[view.voiding.state]}
                    </span>
                  </span>
                ),
              },
              {
                term: "Protocolo",
                value: <span className="ui-mono">{protocolText(view.voiding.protocol)}</span>,
              },
            ]}
          />
        ) : occupied ? (
          <p className="ui-help">
            O autorizador já tem outra NF-e com o número {view.number} da série {view.series}: ele
            não pode ser inutilizado.
          </p>
        ) : (
          <p className="ui-help">
            O número {view.number} da série {view.series} ficou consumido pela rejeição. Inutilizar
            o número avisa o autorizador que ele não será usado.
          </p>
        )}
        {view.voidingHeld ? (
          <div className="ui-actions">
            <Button onClick={showHeld}>Ver inutilizações retidas</Button>
          </div>
        ) : null}
        {allowed ? (
          open ? (
            <JustificationForm
              id="nfe-void"
              what="inutilização"
              legend="Pedir inutilização do número"
              help="A inutilização não pode ser desfeita."
              payload={{ issuanceId: view.id }}
              confirmation={{
                title: "Inutilizar este número?",
                description:
                  "A inutilização não pode ser desfeita. Registrada pelo autorizador, o número não serve mais para nenhuma NF-e.",
                items: [
                  { term: "Número", value: `Série ${view.series} nº ${view.number}` },
                  { term: "Ambiente", value: destination(view) },
                ],
              }}
              send={(idempotencyKey, justification) =>
                voidNumbers({
                  ...scope,
                  target: { issuanceId: view.id },
                  justification,
                  idempotencyKey,
                })
              }
              onClose={() => {
                setOpen(false);
                focus.restore();
              }}
              returnFocusTo={() => focus.title.current}
            />
          ) : (
            <div className="ui-actions">
              <Button ref={focus.opener} variant="danger" onClick={() => setOpen(true)}>
                Inutilizar este número
              </Button>
            </div>
          )
        ) : null}
      </div>
    </Card>
  );
}

const rangeOf = (row: Pick<Voiding, "series" | "first" | "last">) =>
  row.first === row.last
    ? `Série ${row.series} nº ${row.first}`
    : `Série ${row.series} nº ${row.first} a ${row.last}`;

/** Rows per page of the voidings; the server accepts up to 50. */
export const NFE_VOIDINGS_PAGE_SIZE = 20;
const voidingArtifactLabels: Record<Voiding["artifacts"][number]["kind"], string> = {
  "void-request": "Pedido de inutilização assinado",
  "void-proc": "ProcInutNFe (inutilização com a homologação do autorizador)",
};

/**
 * Warns, before the lists, that requests of the company wait for a person's decision, however old
 * they are (#1281, #1307). It counts the first page of the held ones; `show` goes to them, and gets
 * the id when only one is held. A function, not a component: the compiler's memoization would weigh more than it.
 */
export function heldNotice(
  held: { page: Array<{ id: string }>; nextCursor: string | null } | undefined,
  [one, several]: [string, string],
  waiting: string,
  show: (only?: string) => void,
) {
  if (!held?.page.length) return null;
  const { page, nextCursor } = held;
  const only = page[1] || nextCursor ? undefined : page[0]!.id;
  const what = only ? one : several;
  return (
    <Callout
      tone="warning"
      // A full last page also brings a cursor: more than it is not certain.
      title={`Há ${page.length}${nextCursor ? " ou mais" : ""} ${what}`}
      actions={<Button onClick={() => show(only)}>Ver {what}</Button>}
    >
      <p>
        {waiting} até a retenção se resolver. Proprietário ou administrador encerra a retenção
        depois de conferir no portal do autorizador.
      </p>
    </Callout>
  );
}

/**
 * The company's voidings, page by page down to the oldest, with the download of the preserved XML,
 * and the range form of the owner and admin. The hold of a voiding ends only here. With `held`,
 * only the held ones.
 */
export function NfeVoidings({
  org,
  scope,
  demonstration,
  held = false,
  heldRequest = 0,
  showAll,
  hidden,
  onInterrupted,
}: {
  org: Pick<Organization, "role"> & UsageOrg;
  scope: NfeScope;
  demonstration: boolean;
  held?: boolean;
  /** Grows at each request to see the held ones: the card takes the focus once it shows them. */
  heldRequest?: number;
  showAll?: () => void;
  /** Mounted but not shown, under an open issuance. */
  hidden?: boolean;
  /** The issuance opened over the confirmation, which closed: the focus is the screen's to place. */
  onInterrupted?: () => void;
}) {
  const [cursor, setCursor] = useState<PageCursor>(firstPage);
  // In the list of the held ones, the row leaves with its hold: what was decided is said here.
  const [released, setReleased] = useState("");
  // Another list starts at its first page; what was typed in the range form stays.
  const [listed, setListed] = useState(held);
  if (listed !== held) {
    setListed(held);
    setCursor(firstPage);
    setReleased("");
  }
  const page = useQuery(api.nfeIssuanceConsole.voidings, {
    ...scope,
    cursor: cursor.current,
    limit: NFE_VOIDINGS_PAGE_SIZE,
    ...(held ? { held } : {}),
  });
  const rows = page?.page;
  const voidingTicket = useMutation(api.nfeIssuanceConsole.voidingTicket);
  const voidNumbers = useMutation(api.nfeIssuanceConsole.voidNumbers);
  const releaseHold = useMutation(api.nfeIssuanceConsole.releaseHold);
  const [open, setOpen] = useState(false);
  const focus = useReturnFocus();
  // The pager leaves while the page loads: the focus goes to the card's title, above the new rows.
  const [turned, setTurned] = useState(0);
  useFocusOnRequest(turned, () => focus.title.current?.focus());
  const answered = useRef(0);
  useEffect(() => {
    if (hidden || !held || answered.current === heldRequest) return;
    answered.current = heldRequest;
    focus.title.current?.focus();
  }, [hidden, held, heldRequest, focus.title]);
  const [series, setSeries] = useState("1");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const range = canVoidNfeRange(org) && !demonstration;
  // What is asked, however it was typed ("006", or an empty end): the attempt's key, the
  // confirmation and the request all read it from here.
  const from = integer(first);
  const target = {
    series: series.trim(),
    first: from,
    last: last.trim() ? integer(last) : from,
  };
  const count = target.last - target.first + 1;
  return (
    <Card title={held ? "Inutilizações retidas" : "Inutilizações"} titleRef={focus.title}>
      <div className="fiscal-stack">
        {released ? (
          <Callout tone="success" role="status" title="Retenção encerrada">
            <p>
              {released}: a numeração aceita um novo pedido. O pedido encerrado e a evidência
              continuam em todas as inutilizações.
            </p>
          </Callout>
        ) : null}
        {held ? (
          <div className="ui-actions">
            <Button
              onClick={() => {
                showAll?.();
                // The button leaves with the held ones.
                setTurned((n) => n + 1);
              }}
            >
              Ver todas as inutilizações
            </Button>
          </div>
        ) : null}
        {rows === undefined ? (
          <SkeletonBlock label="Carregando inutilizações…" />
        ) : rows.length ? (
          <ul className="company-rows company-rows--inset" aria-label="Inutilizações">
            {rows.map((row) => (
              <li key={row.id}>
                <p className="company-row__title">
                  {rangeOf(row)}{" "}
                  <EventState
                    state={row.state}
                    operation={row.operationState}
                    code={row.code}
                    held={row.state === "processing" && !!row.decision.hold}
                  />
                </p>
                <p className="company-row__meta">
                  {formatDateTime(row.createdAt)} · {row.justification}
                </p>
                <StoppedReference org={org} request={row} held={!!row.decision.hold} />
                {row.protocol ? (
                  <p className="company-row__meta">
                    <span className="ui-mono">{protocolText(row.protocol)}</span>
                    {row.duplicate ? " · o autorizador já tinha a faixa" : ""}
                  </p>
                ) : null}
                {row.state === "rejected" && row.code !== RELEASED ? (
                  <p className="company-row__meta">
                    {row.code ? rejectionLabel(row.code) : null} {reasonsOf(row.rejections)}
                  </p>
                ) : null}
                <HoldDecision
                  id={`nfe-hold-${row.id}`}
                  decision={row.decision}
                  title="Inutilização retida"
                  freed={row.first === row.last ? "o número livre" : "os números livres"}
                  org={org}
                  release={async (evidence) => {
                    try {
                      await releaseHold({ ...scope, target: { voidingId: row.id }, evidence });
                      if (held) {
                        setReleased(rangeOf(row));
                        setTurned((n) => n + 1);
                      }
                      return "";
                    } catch (failure) {
                      return nfeEventError(failure, "encerramento");
                    }
                  }}
                />
                {row.artifacts.length ? (
                  <ul className="fiscal-artifacts" aria-label={`XML preservados: ${rangeOf(row)}`}>
                    {row.artifacts.map((artifact) => (
                      <li key={artifact.id} className="fiscal-artifact">
                        <div className="fiscal-artifact__text">
                          <p className="company-row__meta">
                            {voidingArtifactLabels[artifact.kind]} · {formatBytes(artifact.size)}
                          </p>
                          <p className="company-row__meta ui-mono">SHA-256 {artifact.sha256}</p>
                        </div>
                        <NfeArtifactDownload
                          ticket={() =>
                            voidingTicket({ ...scope, voidingId: row.id, artifactId: artifact.id })
                          }
                          // The same numbers may be asked again after a refusal or a released hold.
                          title={`${voidingArtifactLabels[artifact.kind]}, ${rangeOf(row)}, pedido de ${formatDateTime(row.createdAt)}`}
                          name={`${artifact.kind}-${row.series}-${row.first}${row.last === row.first ? "" : `-a-${row.last}`}.xml`}
                        />
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        ) : cursor.previous.length ? (
          <p className="ui-help">Nenhuma inutilização nesta página.</p>
        ) : held ? (
          <p className="ui-help">Nenhuma inutilização retida nesta empresa.</p>
        ) : (
          <p className="ui-help">
            Nenhuma inutilização pedida. Só números de emissões rejeitadas podem ser inutilizados;
            número denegado nunca.
          </p>
        )}
        {page ? (
          <CursorPager
            label="Páginas de inutilizações"
            cursor={cursor}
            nextCursor={page.nextCursor}
            onChange={(next) => {
              setCursor(next);
              setTurned((n) => n + 1);
            }}
          />
        ) : null}
        {range ? (
          open ? (
            <JustificationForm
              id="nfe-void-range"
              what="inutilização"
              legend="Inutilizar uma faixa de números rejeitados"
              help={`Até ${MAX_RANGE} números, todos de emissões rejeitadas desta empresa. A inutilização não pode ser desfeita.`}
              payload={target}
              fields={{
                labels: [
                  [SERIES, "Série"],
                  [FIRST, "Número inicial"],
                  [LAST, "Número final"],
                ],
                check: () => rangeErrors(series, first, last),
                refused: (error, message) => refusedRange(error, message, target.first),
                render: (errors, edited) => (
                  <div className="company-form-grid">
                    <div data-span={2}>
                      <FormField
                        id={SERIES}
                        label="Série"
                        help={SERIES_HELP}
                        error={errors[SERIES]}
                      >
                        <Input
                          {...controlProps(SERIES, errors[SERIES], SERIES_HELP)}
                          inputMode="numeric"
                          value={series}
                          onChange={(e) => {
                            setSeries(e.target.value);
                            edited(SERIES);
                          }}
                        />
                      </FormField>
                    </div>
                    <div data-span={2}>
                      <FormField id={FIRST} label="Número inicial" error={errors[FIRST]}>
                        <Input
                          {...controlProps(FIRST, errors[FIRST])}
                          inputMode="numeric"
                          value={first}
                          onChange={(e) => {
                            setFirst(e.target.value);
                            // An end valid by itself was refused because of the start too.
                            if (!last.trim() || integer(last)) edited(FIRST, LAST);
                            else edited(FIRST);
                          }}
                        />
                      </FormField>
                    </div>
                    <div data-span={2}>
                      <FormField id={LAST} label="Número final" error={errors[LAST]}>
                        <Input
                          {...controlProps(LAST, errors[LAST])}
                          inputMode="numeric"
                          value={last}
                          onChange={(e) => {
                            setLast(e.target.value);
                            edited(LAST);
                          }}
                        />
                      </FormField>
                    </div>
                  </div>
                ),
              }}
              confirmation={{
                title: count === 1 ? "Inutilizar este número?" : "Inutilizar esta faixa?",
                description:
                  "A inutilização não pode ser desfeita. Registrada pelo autorizador, nenhum número da faixa serve mais para uma NF-e.",
                items: [
                  {
                    term: count === 1 ? "Número" : "Faixa",
                    value: `${rangeOf(target)}${count === 1 ? "" : ` (${count} números)`}`,
                  },
                  {
                    term: "Ambiente",
                    value:
                      "Sandbox, no autorizador que decidiu as emissões (simulado ou homologação da SEFAZ), sem validade fiscal",
                  },
                ],
              }}
              send={async (idempotencyKey, justification) => {
                await voidNumbers({ ...scope, target, justification, idempotencyKey });
                // The new request is the first row of the first page.
                setCursor(firstPage);
                if (held) showAll?.();
              }}
              onClose={() => {
                setOpen(false);
                focus.restore();
              }}
              returnFocusTo={() => focus.title.current}
              hidden={hidden}
              onInterrupted={onInterrupted}
            />
          ) : (
            <div className="ui-actions">
              <Button ref={focus.opener} onClick={() => setOpen(true)}>
                Inutilizar uma faixa
              </Button>
            </div>
          )
        ) : null}
      </div>
    </Card>
  );
}
