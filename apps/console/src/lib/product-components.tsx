import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { commonMessages, errorCode } from "./errors";
import { usageMessages, type UsageOrg } from "../billing/usage-messages";
import { Button } from "../ui/button";
import { Callout, StatusBadge } from "../ui/layout";
import { todayInBrasilia } from "./format";

/** The console works on a company: choose it, then act. Projects belong to the integrations. */
export function ScopeSteps({ company, finalLabel }: { company: boolean; finalLabel: string }) {
  const current = !company ? 0 : 1;
  return (
    <ol className="fiscal-steps" aria-label="Etapas">
      {["Escolher empresa", finalLabel].map((label, index) => (
        <li key={label} aria-current={index === current ? "step" : undefined}>
          <span className="fiscal-steps__number" aria-hidden="true">
            {index + 1}
          </span>
          {label}
        </li>
      ))}
    </ol>
  );
}

/** O controle de cópia e a paginação por cursor vivem em `ui/`; reexportados para as telas antigas. */
export { CopyButton } from "../ui/copy-button";
export { CursorPager, NumberedPager, firstPage, type PageCursor } from "../ui/pagination";

/**
 * A list that gives the page to one of its records and comes back: the list stays mounted (and
 * hidden) under the record while `mounted`, and the scroll returns to where the person left it.
 * `leave` runs before opening the record; closing navigates with `resetScroll: false` and the
 * position comes back when the list shows again.
 */
export function useListPosition(listVisible: boolean) {
  const position = useRef<number | null>(null);
  // A record opened straight from its address has no list behind it yet: the list mounts the
  // first time it shows and stays from then on.
  const [kept, setKept] = useState(listVisible);
  if (listVisible && !kept) setKept(true);
  useLayoutEffect(() => {
    if (!listVisible || position.current === null) return;
    window.scrollTo(0, position.current);
    position.current = null;
  }, [listVisible]);
  const leave = useCallback(() => {
    position.current = window.scrollY;
  }, []);
  return { mounted: kept || listVisible, leave };
}

/**
 * The current time, refreshed when `deadline` passes, so a button waiting for a server date
 * (next allowed consultation) enables itself without polling the server. With several deadlines,
 * it waits for the next one still ahead, then for the one after it.
 */
export function useNow(deadlines: number | readonly number[] | null | undefined) {
  const [now, setNow] = useState(Date.now);
  const deadline =
    typeof deadlines === "object" && deadlines !== null
      ? deadlines.reduce<number | null>(
          (next, each) => (each > now && (next === null || each < next) ? each : next),
          null,
        )
      : deadlines;
  useEffect(() => {
    if (deadline === null || deadline === undefined || deadline <= now) return;
    // A deadline that arrives already past (the page was open before it) shows at once, not
    // when a timer counted from the stale `now` fires.
    const current = Date.now();
    if (deadline <= current) {
      setNow(current);
      return;
    }
    // setTimeout caps at ~24.8 days; a later deadline re-arms on the next render.
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(deadline - current + 50, 2 ** 31 - 1),
    );
    return () => clearTimeout(timer);
  }, [deadline, now]);
  return now;
}

const MINUTE = 60_000;
const minuteOf = (now: number) => now - (now % MINUTE);
/**
 * The browser's clock rounded to the minute, for what the screen shows (a time since, a stale
 * sample): the render changes when the minute turns, not on every render.
 */
export function useMinute() {
  const [minute, setMinute] = useState(() => minuteOf(Date.now()));
  // Each firing re-arms, even in the same minute: a clock set back (NTP) lands the timer before
  // the turn, React drops the equal `minute`, and an effect keyed on it alone never ran again (#628).
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setTimeout(
      () => {
        setMinute(minuteOf(Date.now()));
        setTick((count) => count + 1);
      },
      Math.max(minute + MINUTE - Date.now(), 0) + 50,
    );
    return () => clearTimeout(timer);
  }, [minute, tick]);
  return minute;
}
/** The longest wait `setTimeout` keeps; a later instant re-arms when this one fires. */
const LONGEST_TIMER = 2 ** 31 - 1;
/**
 * The console's clock for a query that never reads its own (#45) and answers `changesAt`, the
 * next instant its answer changes by time alone (#567). `asOf` starts at the hour, as the route's
 * loader asks (`usageAsOf`), and moves only to `changesAt` when it comes: while nothing is due,
 * the page keeps one subscription, and what changes in the data still arrives through it. The
 * page hands each answer's `changesAt` to `follow`, in the render.
 */
export function useServerClock(initial: () => number) {
  const [asOf, setAsOf] = useState(initial);
  const [changesAt, setChangesAt] = useState<number | null>(null);
  // A timer that fired before its instant (a wait longer than `LONGEST_TIMER`) re-arms.
  const [rearm, setRearm] = useState(0);
  const due = changesAt !== null && changesAt > asOf ? changesAt : null;
  useEffect(() => {
    if (due === null) return;
    // A timer, not a check in the render: an instant already past (the page asked at the hour)
    // is asked at once, and a browser clock behind the server waits for it.
    const timer = setTimeout(
      () => (Date.now() >= due ? setAsOf(due) : setRearm((count) => count + 1)),
      Math.min(Math.max(due - Date.now(), 0), LONGEST_TIMER),
    );
    return () => clearTimeout(timer);
  }, [due, rearm]);
  // Ajustado durante o render: a resposta nova já arma o instante no mesmo render que a mostra.
  const follow = (next: number | null | undefined) => {
    const value = typeof next === "number" ? next : null;
    if (value !== changesAt) setChangesAt(value);
  };
  return [asOf, follow] as const;
}
/**
 * The civil day of Brasília, "AAAA-MM-DD", for a query that asks a table by date. It turns when
 * the day does: checked each minute, the same day keeps the same string, so the query's
 * arguments, and its subscription, stay the same within the day.
 */
export function useTodayInBrasilia() {
  const [today, setToday] = useState(() => todayInBrasilia());
  useEffect(() => {
    const timer = setInterval(() => setToday(todayInBrasilia()), MINUTE);
    return () => clearInterval(timer);
  }, []);
  return today;
}
/**
 * The last answer of a query while a new `asOf` loads, for the same `key` (the organization):
 * the page keeps showing it instead of loading again every minute.
 */
export function useSettled<T>(value: T | undefined, key: string): T | undefined {
  const [last, setLast] = useState<{ key: string; value: T } | null>(null);
  // Guardado durante o render: a resposta nova já é a última no mesmo render que a mostra.
  if (value !== undefined && (last?.key !== key || last.value !== value)) setLast({ key, value });
  return value ?? (last?.key === key ? last.value : undefined);
}

/**
 * Why an action failed, next to its buttons. Each new `failure` (a new value per refusal) takes
 * the focus: the button that started the action was disabled while waiting and lost it. Moving
 * the focus is what reads the notice out, so the notice inside has no `role="alert"`: a live
 * region on top of the focus would read the same text twice.
 */
export function ActionFailure({ failure, children }: { failure: unknown; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failure) ref.current?.focus();
  }, [failure]);
  if (!failure) return null;
  return (
    <div ref={ref} tabIndex={-1} className="fiscal-submit-reason">
      {children}
    </div>
  );
}

/** Who created a record, from the server (`recordOrigin`). */
export type RecordOrigin = { kind: "console" | "integration"; integration: string | null };
/** A project's name after the word "projeto", unless the name already starts with it (#647). */
export const projectName = (prefix: string, name: string) =>
  /^projeto(\s|$)/i.test(name) ? name : `${prefix} ${name}`;
export const originLabel = (origin: RecordOrigin) =>
  origin.kind === "console"
    ? "Painel"
    : origin.integration
      ? projectName("Projeto", origin.integration)
      : "Projeto";
/** Why the console offers no change on an integration's record; the server refuses it too. */
export const integrationManaged = (origin: RecordOrigin) =>
  `${origin.integration ? `Criado pelo ${projectName("projeto", origin.integration)}` : "Criado por um projeto"}; gerencie pelo sistema desse projeto. O painel altera só o que foi criado nele.`;
export function OriginLabel({ origin }: { origin: RecordOrigin }) {
  return <StatusBadge tone="neutral">Origem: {originLabel(origin)}</StatusBadge>;
}

/** Saves a blob through a temporary link attached to the page; the URL lives long enough. */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoking right after the click can cancel a download the browser has not started yet.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

type Phase =
  | { phase: "idle" }
  | { phase: "preparing" }
  | { phase: "downloading" }
  | { phase: "done"; message: string }
  /** `final`: a new attempt cannot change the answer, and the feedback offers no retry. */
  | { phase: "failed"; message: string; final?: boolean };
/** Seconds each step waits before saying it did not answer, instead of spinning forever. */
export const DOWNLOAD_TICKET_TIMEOUT = 20_000;
export const DOWNLOAD_FETCH_TIMEOUT = 45_000;
class Timeout extends Error {}
function within<T>(promise: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Timeout()), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
const capital = (label: string) => `${label[0]!.toUpperCase()}${label.slice(1)}`;
/**
 * Recusa do arquivo pelo código, no ticket (`ConvexError`) ou no download (`error.code` da
 * resposta JSON). Sem DANFE e sem XML guardado, tentar novamente não muda nada: a mensagem diz
 * o que resta. `conflict` é o texto da tela para o documento sem DANFE.
 */
function refusal(code: string, label: string, conflict?: string) {
  switch (code) {
    case "RATE_LIMITED":
      return `Muitos downloads em sequência. Aguarde um minuto e tente baixar o ${label} novamente.`;
    case "NOT_FOUND":
    case "SCOPE_DENIED":
      return `${capital(label)} indisponível ou seu acesso mudou.`;
    case "DANFE_UNAVAILABLE":
    case "DANFE_EVIDENCE_LIMIT":
      return (
        conflict ??
        "Não há DANFE para este documento: ele só existe para a NF-e modelo 55 com o XML completo preservado. O XML original continua disponível."
      );
    case "ORIGINAL_UNAVAILABLE":
      return `O ${label} não pode ser entregue: um arquivo original deste documento não está mais guardado. Fale com o suporte informando a chave do documento.`;
    case "UNAVAILABLE":
      return `O servidor não conseguiu entregar o ${label} agora. Tente novamente em alguns minutos.`;
  }
  return Object.hasOwn(commonMessages, code) ? commonMessages[code]! : null;
}
/** Códigos em que outra tentativa recebe a mesma resposta. */
const finalCodes = new Set(["DANFE_UNAVAILABLE", "DANFE_EVIDENCE_LIMIT", "ORIGINAL_UNAVAILABLE"]);
function ticketFailure(error: unknown, label: string, conflict?: string) {
  if (error instanceof Timeout)
    return {
      message: `A preparação do ${label} não respondeu. Confira sua conexão e tente novamente.`,
    };
  const code = errorCode(error);
  return {
    message:
      refusal(code, label, conflict) ??
      (code
        ? `O servidor recusou o ${label}. Recarregue a página e tente novamente.`
        : `Não foi possível preparar o ${label}. Confira sua conexão e tente novamente.`),
    final: finalCodes.has(code),
  };
}
/** O `error` do corpo JSON de uma resposta recusada, ou vazio se o corpo não o tem. */
async function responseError(response: Response) {
  try {
    const body: unknown = await response.json();
    const error = body && typeof body === "object" && "error" in body ? body.error : null;
    if (!error || typeof error !== "object") return { code: "" };
    return {
      code: "code" in error && typeof error.code === "string" ? error.code : "",
      message: "message" in error && typeof error.message === "string" ? error.message : "",
      retryable: "retryable" in error ? error.retryable : undefined,
    };
  } catch {
    return { code: "" };
  }
}
/**
 * A rota REST devolve o vocabulário público (`platform/convex/lib/publicErrors.ts`): a cota do
 * plano chega como `RATE_LIMITED` sem retentativa, e plano fora da vigência ou termos pendentes
 * como `SCOPE_DENIED` com o próprio texto em pt-BR. Esperar não resolve nenhum dos dois.
 */
function planRefusal(error: Awaited<ReturnType<typeof responseError>>) {
  if (error.code === "RATE_LIMITED" && error.retryable === false)
    return usageMessages.QUOTA_EXCEEDED!;
  // The key wording ("A chave ...") never reaches a console session; any other text is the plan's.
  if (error.code === "SCOPE_DENIED" && error.message && !error.message.startsWith("A chave"))
    return error.message;
  return null;
}
/** A download the route refused, with the message the screen shows. */
export class Refused extends Error {
  readonly final: boolean;
  constructor(message: string, final: boolean) {
    super(message);
    this.final = final;
  }
}
/**
 * Recusa do download pela resposta: o código do corpo e, sem ele, o status HTTP. Exportado para
 * os downloads que não passam por `useTicketDownload`, como as partes de uma exportação.
 */
export async function downloadFailure(response: Response, label: string, conflict?: string) {
  const error = await responseError(response);
  const { code } = error;
  const plan = planRefusal(error);
  if (plan) return new Refused(plan, true);
  const message =
    refusal(code, label, conflict) ??
    (response.status === 404
      ? `${capital(label)} indisponível ou seu acesso mudou.`
      : response.status === 409 && conflict
        ? conflict
        : response.status === 429
          ? refusal("RATE_LIMITED", label)!
          : response.status >= 500
            ? refusal("UNAVAILABLE", label)!
            : `O servidor recusou o ${label}. Recarregue a página e tente novamente.`);
  return new Refused(
    message,
    finalCodes.has(code) || (!code && response.status === 409 && !!conflict),
  );
}

/**
 * Download through a one-minute ticket (`documentDownloads`): asks the ticket, redeems it at
 * `/v1/document-download` with the token in a header and saves the bytes. Each step has a time
 * limit and its own message; a new attempt asks a new ticket. Leaving the screen aborts it.
 */
export function useTicketDownload() {
  const [state, setState] = useState<Phase>({ phase: "idle" });
  const attempt = useRef(0),
    controller = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      attempt.current++;
      controller.current?.abort();
    },
    [],
  );
  async function start(
    ticket: () => Promise<{ token: string }>,
    options: { name: string; label: string; save?: boolean; conflict?: string },
  ): Promise<Blob | null> {
    const id = ++attempt.current;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const live = () => attempt.current === id;
    setState({ phase: "preparing" });
    let token: string;
    try {
      token = (await within(ticket(), DOWNLOAD_TICKET_TIMEOUT)).token;
    } catch (error) {
      if (live())
        setState({ phase: "failed", ...ticketFailure(error, options.label, options.conflict) });
      return null;
    }
    if (!live()) return null;
    setState({ phase: "downloading" });
    const timer = setTimeout(() => abort.abort(), DOWNLOAD_FETCH_TIMEOUT);
    try {
      const response = await fetch(`${import.meta.env.VITE_API_URL}/v1/document-download`, {
        headers: { "X-Download-Token": token },
        signal: abort.signal,
        cache: "no-store",
      });
      if (!response.ok) throw await downloadFailure(response, options.label, options.conflict);
      const blob = await response.blob();
      if (!live()) return null;
      if (options.save !== false) saveBlob(blob, options.name);
      setState({
        phase: "done",
        message:
          options.save !== false
            ? `Download de ${options.name} iniciado. Confira a pasta de downloads do navegador.`
            : "",
      });
      return blob;
    } catch (error) {
      if (live())
        setState({
          phase: "failed",
          // A timeout while reading the refusal is still a transfer that may answer next time.
          final: !abort.signal.aborted && error instanceof Refused && error.final,
          message: abort.signal.aborted
            ? `O ${options.label} não chegou a tempo. Confira sua conexão e tente novamente.`
            : // Only the server's refusal is shown as it came: the browser's own error ("Failed to
              // fetch" without a network) is in English and says nothing the person can act on.
              error instanceof Refused
              ? error.message
              : `Falha de conexão ao baixar o ${options.label}. Confira sua conexão e tente novamente.`,
        });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  const busy = state.phase === "preparing" || state.phase === "downloading";
  return { state, busy, start };
}

/** Feedback of `useTicketDownload`, next to the button: in progress, done or failed. */
export function DownloadFeedback({
  state,
  onRetry,
}: {
  state: ReturnType<typeof useTicketDownload>["state"];
  onRetry: () => void;
}) {
  if (state.phase === "preparing" || state.phase === "downloading")
    return (
      <p role="status" className="ui-help">
        {state.phase === "preparing" ? "Preparando o download…" : "Baixando o arquivo…"}
      </p>
    );
  if (state.phase === "done" && state.message)
    return (
      <p role="status" className="ui-help">
        {state.message}
      </p>
    );
  if (state.phase === "failed")
    return (
      <Callout
        tone="danger"
        role="alert"
        actions={
          state.final ? undefined : (
            <Button size="sm" onClick={onRetry}>
              Tentar novamente
            </Button>
          )
        }
      >
        <p>{state.message}</p>
      </Callout>
    );
  return null;
}

/** The way to Operação e suporte, only for who opens it: the route refuses the other roles (#1356). */
export function SupportLink({
  org,
  reference,
}: {
  org?: UsageOrg;
  reference?: string | undefined;
}) {
  return org?.capabilities.manageOrganization ? (
    <Link
      className="ui-link ui-link--action"
      to="/app/$organizationSlug/operations"
      params={{ organizationSlug: org.slug }}
      search={{ ref: reference }}
    >
      Abrir em Operação e suporte
    </Link>
  ) : null;
}
