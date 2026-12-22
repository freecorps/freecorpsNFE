import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AuthLayout } from "../session/auth-layout";
import { formatBrasiliaInstant } from "../lib/format";
import { focusLost, pageHeading } from "../lib/screen";
import { Button } from "../ui/button";
import {
  Callout,
  Card,
  DescriptionList,
  EmptyState,
  SkeletonBlock,
  StatusBadge,
} from "../ui/layout";
import type { Tone } from "../ui/layout";
import {
  AUTHORITIES,
  COMPONENTS,
  HISTORY_DAYS,
  componentStateOf,
  overviewOf,
  type Authorities,
  type AuthorityId,
  type AuthorityState,
  type ComponentId,
  type ComponentState,
  type Incident,
  type Overview,
  type ServiceStatus,
} from "./service-status";

const componentNames: Record<ComponentId, string> = {
  api: "API REST",
  console: "Painel",
  auth: "Login",
};

const STATUS_URL = "/status.json";
// Back to the tab reads again at most once a minute; the Worker may still answer its edge copy.
const MIN_RELOAD_MS = 60_000;
// A retry that fails at once (no network, the edge's copy of the failure) still holds the button
// this long, so repeated clicks do not become a burst of requests.
export const MIN_RETRY_MS = 2_000;
// Past the Worker's own limit (10 s): without it a request that hangs would hold the button.
const READ_TIMEOUT_MS = 20_000;

type Load =
  | { state: "loading" }
  | { state: "unavailable" }
  | { state: "unconfigured" }
  | { state: "ready"; status: ServiceStatus; readAt: number };

async function readStatus(): Promise<Load> {
  try {
    const response = await fetch(STATUS_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    if (response.status === 404) return { state: "unconfigured" };
    if (!response.ok) return { state: "unavailable" };
    return { state: "ready", status: (await response.json()) as ServiceStatus, readAt: Date.now() };
  } catch {
    return { state: "unavailable" };
  }
}

/** "12 min", "2 h 5 min", "3 dias e 4 h". */
export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  const dayText = `${days} ${days === 1 ? "dia" : "dias"}`;
  return rest ? `${dayText} e ${rest} h` : dayText;
}

/** The parts by name, in the page's order: "API REST e Painel". */
function namesOf(components: ComponentId[]) {
  const names = components.map((id) => componentNames[id]);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} e ${names.at(-1)}` : names[0]!;
}

export function incidentTitle(incident: Incident) {
  if (incident.title) return incident.title;
  if (incident.components.length === 0) return "Parte do serviço fora do ar";
  return `${namesOf(incident.components)} fora do ar`;
}

function headlineOf(overview: Overview): { tone: Exclude<Tone, "neutral">; title: string } {
  switch (overview.state) {
    case "operational":
      return { tone: "success", title: "Todos os sistemas operando" };
    case "down":
      return {
        tone: "danger",
        title:
          overview.down.length === COMPONENTS.length
            ? "O serviço está fora do ar"
            : "Parte do serviço está fora do ar",
      };
    case "incident":
      return { tone: "warning", title: "Incidente em andamento" };
    case "stale":
      return { tone: "warning", title: "Sem verificação recente" };
  }
}

const componentBadge: Record<ComponentState, { tone: Tone; label: string }> = {
  down: { tone: "danger", label: "Fora do ar" },
  unknown: { tone: "neutral", label: "Sem verificação recente" },
  up: { tone: "success", label: "Operando" },
};

const STALE_TEXT =
  "O monitor externo não confirmou o serviço nos últimos 20 minutos. Isso não indica queda, mas também não confirma que está tudo no ar.";

function Summary({ status, now }: { status: ServiceStatus; now: number }) {
  const overview = overviewOf(status, now);
  const { tone, title } = headlineOf(overview);
  const checked = status.checkedAt
    ? `Última verificação em ${formatBrasiliaInstant(Date.parse(status.checkedAt))}, horário de Brasília.`
    : "O monitor ainda não registrou uma verificação.";
  const detail = {
    operational: "O monitor externo confirmou a API, o painel e o login na última verificação.",
    down: `O monitor externo não confirmou o funcionamento de: ${namesOf(overview.down.length ? overview.down : [...COMPONENTS])}. O incidente se encerra quando ele confirmar a volta.`,
    incident: "Há um incidente publicado pela equipe, descrito abaixo.",
    stale: STALE_TEXT,
  }[overview.state];
  return (
    <>
      <Callout tone={tone} title={title} headingLevel={2}>
        <p>{detail}</p>
        {!overview.fresh && overview.state !== "stale" && <p>{STALE_TEXT}</p>}
        <p>{checked}</p>
      </Callout>
      <Card title="Componentes" headingLevel={2}>
        <DescriptionList
          items={COMPONENTS.map((id) => {
            const state = componentBadge[componentStateOf(overview, id)];
            return {
              key: id,
              term: componentNames[id],
              value: <StatusBadge tone={state.tone}>{state.label}</StatusBadge>,
            };
          })}
        />
      </Card>
    </>
  );
}

const authorityNames: Record<AuthorityId, { name: string; use: string }> = {
  "sefin-nacional": { name: "Sefin Nacional", use: "emissão de NFS-e" },
  "nfe-distribuicao": { name: "Distribuição DF-e", use: "captura de NF-e" },
};

const authorityBadge: Record<AuthorityState, { tone: Tone; label: string }> = {
  operando: { tone: "success", label: "Operando" },
  instavel: { tone: "warning", label: "Instável" },
  "sem-dados": { tone: "neutral", label: "Sem dados" },
};

/**
 * The authorities, from the platform's own production calls of the last hour (#900). `null`: the
 * backend did not answer the Worker, or an older copy of `/status.json` has no such field.
 */
function AuthorityCard({ authorities }: { authorities: Authorities | null }) {
  return (
    <Card
      title="Autorizadores fiscais"
      description="Calculado pelas chamadas de produção da plataforma na última hora."
      headingLevel={2}
    >
      {authorities === null ? (
        <p className="ui-help">Não foi possível ler a situação dos autorizadores agora.</p>
      ) : (
        <DescriptionList
          items={AUTHORITIES.map((id) => {
            const state = authorityBadge[authorities[id]];
            return {
              key: id,
              term: `${authorityNames[id].name} (${authorityNames[id].use})`,
              value: <StatusBadge tone={state.tone}>{state.label}</StatusBadge>,
            };
          })}
        />
      )}
      <p className="ui-help">
        Instável quando ao menos duas empresas, e metade das que chamaram, tiveram a maioria das
        chamadas dos 15 minutos até a última delas sem resposta ou com o serviço parado. Sem dados
        quando menos de duas empresas chamaram o autorizador na última hora, o que não indica falha.
        Não cobre a SEFAZ de cada estado nem rejeições de notas.
      </p>
    </Card>
  );
}

function Incidents({ incidents, now }: { incidents: Incident[]; now: number }) {
  return (
    <Card
      title="Incidentes"
      description={`Os últimos ${HISTORY_DAYS} dias, em horário de Brasília.`}
      headingLevel={2}
    >
      {incidents.length === 0 ? (
        <EmptyState
          icon="success"
          headingLevel={3}
          title={`Nenhum incidente nos últimos ${HISTORY_DAYS} dias`}
          description="Quedas detectadas pelo monitor e incidentes publicados pela equipe aparecem aqui."
        />
      ) : (
        <ol className="status-page__incidents">
          {incidents.map((incident) => {
            const started = Date.parse(incident.startedAt);
            const ended = incident.resolvedAt ? Date.parse(incident.resolvedAt) : null;
            return (
              <li key={incident.number} className="status-page__incident">
                <div className="status-page__incident-head">
                  <h3>{incidentTitle(incident)}</h3>
                  {ended === null ? (
                    // A queda vista pelo monitor é perigo; o aviso da equipe pode ser uma janela
                    // planejada.
                    <StatusBadge tone={incident.kind === "monitor" ? "danger" : "warning"}>
                      Em andamento
                    </StatusBadge>
                  ) : (
                    <StatusBadge tone="success">Resolvido</StatusBadge>
                  )}
                </div>
                <p className="ui-help">
                  {ended === null
                    ? `Desde ${formatBrasiliaInstant(started)}, há ${formatDuration(now - started)}.`
                    : `De ${formatBrasiliaInstant(started)} a ${formatBrasiliaInstant(ended)}, ${formatDuration(ended - started)}.`}{" "}
                  {incident.kind === "monitor"
                    ? "Detectado pelo monitor externo."
                    : "Publicado pela equipe."}{" "}
                  <a
                    className="ui-link"
                    href={incident.url}
                    aria-label={`Registro no GitHub: ${incidentTitle(incident)}, issue ${incident.number}`}
                  >
                    Registro no GitHub
                  </a>
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

/** What a reading found, for the screen reader: the button that asked may have left the page. */
function announcementOf(load: Load): string {
  if (load.state === "ready")
    return `Status atualizado: ${headlineOf(overviewOf(load.status, load.readAt)).title}.`;
  if (load.state === "unconfigured") return "Esta instalação não publica status.";
  return "Não conseguimos ler o status.";
}

/**
 * `/status`: whether the API, the panel and the login answer, the fiscal authorities (#900) and
 * the incidents (#821). Public.
 */
export function StatusPage() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [now, setNow] = useState(() => Date.now());
  const [retrying, setRetrying] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  // The reading in progress, automatic or asked: one request at a time.
  const reading = useRef<Promise<Load> | null>(null);
  const askedAt = useRef(0);
  const retryButton = useRef<HTMLButtonElement>(null);
  // The focus is, or was until the button got disabled, on the button.
  const holdsFocus = useRef(false);

  function read() {
    if (reading.current) return reading.current;
    askedAt.current = Date.now();
    const landing = readStatus().then((next) => {
      reading.current = null;
      if (retryButton.current && document.activeElement === retryButton.current)
        holdsFocus.current = true;
      setLoad(next);
      setNow(Date.now());
      // An automatic reading speaks only when it changes what the page says.
      const found = announcementOf(next);
      if (load.state !== "loading" && found !== announcementOf(load)) setAnnouncement(found);
      return next;
    });
    reading.current = landing;
    return landing;
  }
  /** A click during an automatic reading follows that one, without asking again. */
  async function retry() {
    holdsFocus.current = true;
    setRetrying(true);
    setAnnouncement("Lendo o status…");
    const held = new Promise((resolve) => setTimeout(resolve, MIN_RETRY_MS));
    const next = await read();
    if (next.state === "unavailable") await held;
    setRetrying(false);
    setAnnouncement(announcementOf(next));
  }
  const refresh = useEffectEvent(() => {
    if (Date.now() - askedAt.current >= MIN_RELOAD_MS) void read();
  });
  useEffect(() => {
    refresh();
    // Back to the tab: read again, at most once a minute. No timer: an open tab in the background
    // does not need it, and the visitor who keeps it in front can reload.
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  // The button leaves with the notice when the status arrives: its focus goes to the page's title.
  useEffect(() => {
    if (load.state !== "unavailable" && holdsFocus.current && focusLost())
      pageHeading()?.focus({ preventScroll: true });
    holdsFocus.current = false;
  }, [load]);

  return (
    <AuthLayout>
      <article className="public-text status-page ui-stack" aria-labelledby="status-title">
        <header className="public-text__header">
          <h1 id="status-title" className="auth-card__title">
            Status do serviço
          </h1>
          <p className="ui-help">
            A API REST, o painel e o login, verificados a cada 5 minutos por um monitor fora da
            nossa infraestrutura. Uma queda abre um incidente aqui sem ninguém precisar publicá-lo.
          </p>
        </header>
        <p className="ui-visually-hidden" role="status">
          {announcement}
        </p>
        {load.state === "loading" && <SkeletonBlock label="Carregando o status" />}
        {load.state === "unavailable" && (
          <Callout
            tone="warning"
            title="Não conseguimos ler o status agora"
            headingLevel={2}
            actions={
              <Button
                ref={retryButton}
                loading={retrying}
                loadingLabel="Lendo o status…"
                onClick={() => void retry()}
              >
                Tentar novamente
              </Button>
            }
          >
            <p>
              O histórico do monitor não respondeu. Quando ele voltar, a leitura pode levar até um
              minuto para mostrar.
            </p>
          </Callout>
        )}
        {load.state === "unconfigured" && (
          <Callout tone="info" title="Esta instalação não publica status" headingLevel={2}>
            <p>O monitor externo só acompanha o serviço hospedado da Freecorps.</p>
          </Callout>
        )}
        {load.state === "ready" && (
          <>
            <Summary status={load.status} now={now} />
            <AuthorityCard authorities={load.status.authorities ?? null} />
            <Incidents incidents={load.status.incidents} now={now} />
          </>
        )}
        <p className="ui-help">
          Não publicamos meta de disponibilidade nem prazo de resposta do suporte. Dúvidas e
          problemas:{" "}
          <a className="ui-link" href="/docs/ajuda">
            Ajuda e condições de acesso
          </a>
          .
        </p>
      </article>
    </AuthLayout>
  );
}
