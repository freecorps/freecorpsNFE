import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatCompetenceLong, plural, todayInBrasilia } from "../lib/format";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery } from "../lib/convex-query";
import type { FunctionReturnType } from "convex/server";
import { membershipRoleLabels } from "@freecorps/contracts/organizations";
import { api } from "../../../../platform/convex/_generated/api";
import {
  chosenTask,
  parseTask,
  rememberedTask,
  rememberTask,
  roleTasks,
  stepAction,
  summaryTask,
  taskLabels,
  type ConsoleTask,
  type Destination,
} from "../console-task";
import type { Organization } from "./organizations";
import { useScreenEnvironment } from "../lib/screen-environment";
import { useOrganizationScope } from "./organization-scope";
import { HomeRecent, usePrewarmRecent } from "./home-recent";
import { alertsArgs, homeSummaryArgs } from "../lib/page-queries";
import { allAlerts, allSeen, pendingKey, useAlertsSeen, type AlertRef } from "./alerts-seen";
import { pendingTarget, useHourClock, useKept, type Alerts, type Pending } from "./pending-items";
import { pendingText } from "./pending-text";
import { Button, IconButton, buttonClass } from "../ui/button";
import { RadioCard } from "../ui/choice";
import { Icon } from "../ui/icons";
import { Disclosure } from "../ui/disclosure";
import { Callout, Card, Page, PageHeader, SkeletonBlock, StatusBadge } from "../ui/layout";

type Summary = FunctionReturnType<typeof api.consoleHome.summary>;

/**
 * The Início's two queries on the bell's clock (`useHourClock`): `consoleHome.alerts` with the
 * bell's arguments, so the Início reuses the shell's subscription (#569), `null` for a role that
 * does not read fiscal work, which neither asks; and `consoleHome.summary` of the same month, in
 * the environment the shell shows (#1511).
 * Each keeps its last answer while the turn of the hour opens the next subscription.
 */
function useHome(org: Organization, contextKey: string) {
  const now = useHourClock();
  const { environment, confirmed, own } = useScreenEnvironment();
  // Another month is another page: its counts never show under the new month's name.
  const scope = `${org.id}:${contextKey}:${now.monthStart}`;
  const reads = org.capabilities.readDocuments;
  const summary = useKept(
    useQuery(
      api.consoleHome.summary,
      // The deployment's own goes unnamed, as the route asked ahead; another waits for the server
      // to say it is another.
      own || confirmed
        ? homeSummaryArgs({ org, contextKey }, now, own ? undefined : environment)
        : "skip",
    ),
    `${scope}:${environment}`,
  );
  const alerts = useKept(
    useQuery(api.consoleHome.alerts, reads ? alertsArgs({ org, contextKey }, now) : "skip"),
    scope,
  );
  return { now, summary, alerts: reads ? alerts : null };
}

const actionClass = buttonClass({ size: "sm" });
function PendingLink({ org, item }: { org: Organization; item: Pending }) {
  const text = pendingText[item.kind](item);
  return (
    <Link className={actionClass} {...pendingTarget(org, item)}>
      {text.action} <span aria-hidden="true">→</span>
    </Link>
  );
}

type Tasks = Summary["tasks"];
type Task = NonNullable<Tasks[keyof Tasks]>;
type Step = Task["steps"][number];
type StepCopy = { title: string; done: string; todo: string; role?: string };
type LinkTo = Destination & { label: string };

const managers = "Proprietário ou Administrador";
const writers = "Operador, Administrador ou Proprietário";
const integrators = "Proprietário, Administrador ou Desenvolvedor cria o projeto.";
/** What each step is, in the words of its task. */
function stepCopy(task: ConsoleTask, key: Step["key"]): StepCopy {
  const issue = task === "emitir";
  switch (key) {
    case "company":
      return task === "importar"
        ? {
            title: "Escolher a empresa",
            done: "Empresa disponível para você.",
            todo: "Comece pela empresa de demonstração, com dados sintéticos e sem certificado, ou cadastre a sua.",
          }
        : {
            title: "Cadastrar a empresa com CNPJ próprio",
            done: "Empresa declarada disponível para você.",
            todo: issue
              ? "A emissão usa uma empresa declarada; a demonstração não emite."
              : "A captura consulta a Receita pelo CNPJ de uma empresa declarada; a demonstração não captura.",
          };
    case "permission":
      return {
        title: issue ? "Permissão para emitir" : "Permissão para importar",
        done: "",
        todo: "",
        role: `${issue ? "Emitir" : "Importar XML"} exige papel de ${writers}.`,
      };
    case "document":
      return {
        title: "Importar o primeiro XML",
        done: "A empresa já tem um documento importado.",
        todo: "Envie um XML de NF-e, NFC-e, CT-e ou CT-e OS.",
        role: `${writers} importa o primeiro XML.`,
      };
    case "certificate":
      return {
        title: "Enviar o certificado A1",
        done: "Certificado A1 ativo e dentro da validade.",
        todo: issue
          ? "O transporte desta empresa assina a emissão com o certificado A1 dela."
          : "A captura consulta a Receita com o certificado A1 da empresa.",
        role: `${managers} envia o certificado.`,
      };
    case "profile":
      return {
        title: "Configurar o perfil NFS-e",
        done: "Perfil de emissão salvo.",
        todo: "Município, regime e atividades que a emissão usa.",
        role: `${managers} configura o perfil.`,
      };
    case "authorize":
      return {
        title: "Ativar a captura",
        done: "Captura ativada para a empresa.",
        todo: "Quem administra aceita os termos e ativa a consulta à Receita para o CNPJ.",
        role: `${managers} ativa a captura.`,
      };
    case "start":
      return {
        title: "Iniciar a captura",
        done: "A captura consulta a Receita.",
        todo: "Ativada, a captura só consulta a Receita depois de iniciada.",
        role: `${writers} inicia a captura.`,
      };
    case "project":
      return {
        title: "Criar o projeto",
        done: "Projeto ativo.",
        todo: "O projeto representa o seu sistema; as chaves de API pertencem a ele.",
        role: integrators,
      };
    case "key":
      return {
        title: "Criar uma chave de API",
        // Done only for a key a REST call would accept now (`keyReachesCompany`, #1011).
        done: "Uma chave do projeto acessa uma empresa.",
        todo: "Seu sistema chama a API com uma chave do projeto; ela só funciona nas empresas que o projeto acessa.",
        role: integrators,
      };
  }
}

function DestinationLink({ to: { label, ...link }, className }: { to: LinkTo; className: string }) {
  return (
    <Link className={className} {...link}>
      {label} <span aria-hidden="true">→</span>
    </Link>
  );
}

const unavailableNote: Partial<Record<ConsoleTask, string>> = {
  // Production's issuance is the company's real one, turned on in Emissões NFS-e (ADR 0013) where
  // the deployment offers it (the screen there says when it does not);
  // this task follows the simulated Sandbox issuance (`consoleHome`, `issuanceAvailable`).
  emitir:
    "Em Produção, a emissão real fica em Emissões NFS-e, quando este ambiente a oferece: lá quem administra a ativa para a empresa. Este roteiro acompanha a emissão simulada do Sandbox.",
  capturar: "A captura de NF-e não está disponível neste ambiente.",
};
/** How far a task is, for its option in the chooser and its heading. */
function taskStatus(task: Task) {
  if (task.steps.every((step) => step.state === "unavailable"))
    return "Indisponível neste ambiente";
  if (task.complete) return "Concluída";
  const open = task.steps.filter((step) => step.state !== "done");
  // Nothing of it is this member's to do: the count would be a to-do list for someone else.
  if (open.every((step) => step.state === "blocked" && step.reason === "role"))
    return "Depende de outro papel";
  const remaining = open.filter((step) => step.key !== "permission").length;
  return remaining === 1 ? "Falta 1 etapa" : `Faltam ${remaining} etapas`;
}

function stepNote(task: ConsoleTask, step: Step, org: Organization, demo: string | null) {
  const copy = stepCopy(task, step.key);
  if (step.state === "done") return copy.done;
  if (step.state === "todo")
    return step.key === "document" && step.companyId && step.companyId === demo
      ? "A empresa de demonstração tem um XML sintético: importe-o direto, sem baixar o arquivo."
      : copy.todo;
  if (step.reason === "role")
    return `Seu papel é ${membershipRoleLabels[org.role]}. ${copy.role ?? ""}`;
  if (step.reason === "no-company")
    return `Nenhuma empresa${task === "importar" ? "" : " declarada"} liberada para você. ${managers} cadastra a empresa e libera o acesso a ela em Empresas.`;
  if (step.reason === "freecorps")
    return "A Freecorps bloqueou a captura desta empresa. Fale com o suporte para saber o motivo.";
  if (step.reason === "integration")
    return "Esta captura é de uma integração e está pausada. Só a integração a retoma, pela API.";
  if (step.reason === "plan")
    return `A captura em Produção exige um plano pago. ${managers} contrata em Uso e plano.`;
  return "Disponível depois da etapa anterior.";
}

/** Whether the member can move a task forward: a step to take now, or a plan to contract. */
const canAdvance = (task: Task) =>
  task.steps.some((step) => step.state === "todo" || step.reason === "plan");

/**
 * The Início by task (#510): the member chooses what it wants to do and sees the steps the
 * server computed for that task. The first step it can take now is the next action; a step it
 * cannot take says why and who can; a step waiting for another one follows it, dimmed.
 */
function TaskReadiness({
  org,
  summary,
  task: chosen,
  onChoose,
}: {
  org: Organization;
  summary: Summary;
  task: ConsoleTask;
  onChoose: (task: ConsoleTask) => void;
}) {
  // A finished task leaves the Início (#510 · the work it led to is what the page shows now), so
  // the chooser offers only the tasks still open: choosing one never hides the card.
  const choices = roleTasks(org.role).filter(
    (item) => summary.tasks[summaryTask[item]]?.complete === false,
  );
  // The chosen one finished: the card goes on to the next task the member can advance (#1154).
  // One that only waits for someone else never takes its place, or the card would never leave.
  const task = choices.includes(chosen)
    ? chosen
    : choices.find((item) => canAdvance(summary.tasks[summaryTask[item]]!));
  const value = task && summary.tasks[summaryTask[task]];
  if (!value) return null;
  const demo = summary.tasks.import?.demonstrationCompanyId ?? null;
  // A done `permission` says nothing: the member can.
  const steps = value.steps.filter((step) => !(step.key === "permission" && step.state === "done"));
  return (
    <Card
      title="Sua tarefa"
      description={
        choices.length > 1
          ? "O que você quer fazer? Cada tarefa mostra as etapas que faltam e quem pode fazer cada uma."
          : org.role === "developer"
            ? "Seu papel trabalha pelos projetos: chaves de API e webhooks. Os documentos e as emissões ficam com os demais papéis."
            : undefined
      }
    >
      <div className="home-task">
        {choices.length > 1 ? (
          <div className="ui-choice-group home-task__choices" role="radiogroup" aria-label="Tarefa">
            {choices.map((item) => (
              <RadioCard
                key={item}
                name="console-task"
                value={item}
                checked={item === task}
                onChange={() => onChoose(item)}
                label={taskLabels[item]}
                help={taskStatus(summary.tasks[summaryTask[item]]!)}
              />
            ))}
          </div>
        ) : null}
        <div className="home-task__head">
          <div>
            {/* The badge sits next to the heading, outside it: its name is the task's alone. */}
            <div className="home-item__title">
              <h3>{taskLabels[task]}</h3>
              <StatusBadge tone="neutral">{taskStatus(value)}</StatusBadge>
            </div>
            {task === "emitir" && (
              <p className="home-item__note">
                Sandbox simulado: a emissão não vai ao fisco e não tem validade fiscal.
              </p>
            )}
            {summary.companies.truncated && (
              <p className="home-item__note">
                Etapas calculadas sobre as 10 primeiras empresas que você acessa; uma empresa fora
                delas pode já ter cumprido uma etapa.
              </p>
            )}
          </div>
        </div>
        {value.steps.every((step) => step.state === "unavailable") ? (
          <p className="home-item__note">{unavailableNote[task]}</p>
        ) : (
          <StepList org={org} task={task} steps={steps} demo={demo} />
        )}
      </div>
    </Card>
  );
}

/** The steps of a task, as the server computed them. */
function StepList({
  org,
  task,
  steps,
  demo,
}: {
  org: Organization;
  task: ConsoleTask;
  steps: Step[];
  demo: string | null;
}) {
  const next = steps.find((step) => step.state === "todo");
  return (
    <ol className="home-steps">
      {steps.map((step, index) => {
        const action = step.state === "todo" ? stepAction(org, task, step, demo) : null;
        const [tone, badge] =
          step.state === "done"
            ? (["success", "Concluída"] as const)
            : step === next
              ? (["warning", "Próxima etapa"] as const)
              : step.state === "todo"
                ? (["warning", "Pendente"] as const)
                : step.reason === "previous"
                  ? (["neutral", "Aguardando"] as const)
                  : (["neutral", "Bloqueada"] as const);
        return (
          <li
            key={step.key}
            className={
              step.state === "done"
                ? "is-done"
                : step.reason === "previous"
                  ? "is-later"
                  : undefined
            }
            aria-current={step === next ? "step" : undefined}
          >
            <span className="home-step-index" aria-hidden="true">
              {step.state === "done" ? <Icon name="check" /> : index + 1}
            </span>
            <div>
              <div className="home-item__title">
                <p>{stepCopy(task, step.key).title}</p>
                <StatusBadge tone={tone}>{badge}</StatusBadge>
              </div>
              <p className="home-item__note">{stepNote(task, step, org, demo)}</p>
            </div>
            {action && <DestinationLink className={buttonClass()} to={action} />}
          </li>
        );
      })}
    </ol>
  );
}

/** The task of this Início: `?tarefa=`, then this browser's last choice, then the role's. */
function useTask(org: Organization) {
  const search: { tarefa?: unknown } = useSearch({ strict: false });
  const navigate = useNavigate();
  const fromUrl = parseTask(search.tarefa);
  const [stored, setStored] = useState(() => rememberedTask(org.slug));
  const task = chosenTask(org.role, fromUrl, stored);
  // A task that arrived by the URL (a guide, the landing) is also the choice to return to:
  // back to the Início without `?tarefa=`, in the same page, the task stays.
  const urlTask = fromUrl === task ? fromUrl : undefined;
  const arrival = urlTask && `${org.slug}:${urlTask}`;
  const [seenArrival, setSeenArrival] = useState<string>();
  if (arrival !== seenArrival) {
    setSeenArrival(arrival);
    if (urlTask) setStored(urlTask);
  }
  useEffect(() => {
    if (urlTask) rememberTask(org.slug, urlTask);
  }, [org.slug, urlTask]);
  function choose(next: ConsoleTask) {
    rememberTask(org.slug, next);
    setStored(next);
    if (fromUrl)
      void navigate({
        to: "/app/$organizationSlug",
        params: { organizationSlug: org.slug },
        search: { tarefa: next },
        replace: true,
      });
  }
  return [task, choose] as const;
}

type CountProps = {
  label: string;
  value: number;
  partial: boolean;
  /** A count that asks for attention when above zero. */
  tone?: "danger";
};
const countClass = ({ value, tone }: CountProps) =>
  value === 0 ? "is-zero" : tone ? `is-${tone}` : undefined;
function CountValue({ value, partial }: CountProps) {
  return (
    <>
      {value}
      {partial && value > 0 ? <span className="ui-visually-hidden"> ou mais</span> : null}
      {partial && value > 0 ? <span aria-hidden="true">+</span> : null}
    </>
  );
}

/** The panel's number: large, with its name below. */
function Count(props: CountProps) {
  return (
    <div className={countClass(props)}>
      <dt>{props.label}</dt>
      <dd>
        <CountValue {...props} />
      </dd>
    </div>
  );
}

/** A detail of the panel: one line, the name and the number on the same baseline. */
function Fact(props: CountProps) {
  return (
    <div className={countClass(props)}>
      <dt>{props.label}</dt>
      <dd>
        <CountValue {...props} />
      </dd>
    </div>
  );
}

const urgentPending = (item: Pending) =>
  item.kind.startsWith("certificate") || item.kind.startsWith("capture");

/**
 * What needs someone now, first. Certificates and captures stop the work, so they carry the
 * warning mark; the month's issuances and imports, the neutral one. When nothing does, one slim
 * line says so, with what was checked one click away; after a check that reached a limit
 * (`partial`), the line says that instead, never that everything is fine (#1356).
 */
function Pendings({ org, alerts }: { org: Organization; alerts: Alerts }) {
  const { mark, error } = useAlertsSeen(org);
  const root = useRef<HTMLDivElement>(null);
  /** The items just marked or shown again: the button leaves with them, and the focus needs a place. */
  const moved = useRef<{ keys: Set<string>; seen: boolean; index: number } | null>(null);
  useLayoutEffect(() => {
    if (!moved.current) return;
    const { keys, seen, index } = moved.current;
    // Another change of the answer, or one part of many items: some are still where they were.
    const left = seen ? allAlerts(alerts) : allSeen(alerts);
    if (left.some((item) => keys.has(pendingKey(item)))) return;
    moved.current = null;
    if (document.activeElement !== document.body) return;
    const buttons = [...(root.current?.querySelectorAll<HTMLElement>("[data-seen-action]") ?? [])];
    // Marked: the row that took its place. Shown again: the item itself, back in the list.
    const target = seen
      ? buttons[Math.min(index, buttons.length - 1)]
      : buttons.find((button) => keys.has(button.dataset.seenAction!));
    (target ?? root.current)?.focus();
  }, [alerts]);
  const change = async (items: AlertRef[], seen: boolean, index = 0) => {
    moved.current = { keys: new Set(items.map(pendingKey)), seen, index };
    if (!(await mark(items, seen))) moved.current = null;
  };
  return (
    <div ref={root} tabIndex={-1} className="home-pendings">
      <PendingCard
        org={org}
        alerts={alerts}
        onSeen={(items, index) => void change(items, true, index)}
      />
      {error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}
      {alerts.seenTotal > 0 && (
        <SeenList alerts={alerts} onShow={(items) => void change(items, false)} />
      )}
    </div>
  );
}

/** What this person marked as seen and still holds, one click away, with the way back. */
function SeenList({ alerts, onShow }: { alerts: Alerts; onShow: (items: AlertRef[]) => void }) {
  const { seen, seenTotal } = alerts;
  return (
    <Disclosure
      className="home-quiet"
      summary={`${seenTotal} ${plural(seenTotal, "pendência marcada como vista", "pendências marcadas como vistas")}`}
    >
      <p className="home-item__note">
        Só para você: continuam valendo e aparecem para as outras pessoas. Se acontecer de novo, a
        pendência volta sozinha.
        {seenTotal > seen.length ? ` Aqui, as ${seen.length} primeiras.` : ""}
      </p>
      <ul className="home-seen">
        {seen.map((item) => {
          const { title, note } = pendingText[item.kind](item);
          return (
            <li key={pendingKey(item)}>
              <div>
                <p className="home-item__title">{title}</p>
                <p className="home-item__note">{note}</p>
              </div>
              <Button
                size="sm"
                aria-label={`Mostrar de novo: ${title}, ${item.companyName}`}

                onClick={() => onShow([item])}
              >
                Mostrar de novo
              </Button>
            </li>
          );
        })}
      </ul>
      {seen.length > 1 && (
        <Button size="sm" onClick={() => onShow(allSeen(alerts))}>
          Mostrar todas de novo
        </Button>
      )}
    </Disclosure>
  );
}

function PendingCard({
  org,
  alerts,
  onSeen,
}: {
  org: Organization;
  alerts: Alerts;
  onSeen: (items: AlertRef[], index: number) => void;
}) {
  const { pending, total, partial, seenTotal } = alerts;
  if (!pending.length)
    return (
      <Card label="Pendências" className="home-clear">
        <span
          className={partial || seenTotal ? "home-mark" : "home-mark home-mark--success"}
          aria-hidden="true"
        >
          <Icon name={partial ? "info" : "check"} />
        </span>
        <div className="home-clear__text">
          <h2 className="home-item__title">
            {partial ? "Conferência parcial" : seenTotal ? "Nada novo" : "Tudo em dia"}
          </h2>
          <p className="home-item__note">
            {partial
              ? "Nenhuma pendência nova no que conferimos: até 10 empresas e os registros mais recentes de cada uma. Confira o restante na tela de cada empresa."
              : seenTotal
                ? "Só há pendências que você marcou como vistas."
                : "Nenhuma pendência nas empresas que você acessa."}
          </p>
        </div>
        <Disclosure summary="O que conferimos" className="home-quiet home-clear__details">
          <p className="home-item__note">
            Neste mês, no Sandbox e em Produção: emissões de NFS-e e NF-e rejeitadas, pausadas ou em
            reconciliação, e importações com falha. Hoje: capturas de Produção em atenção e
            certificados vencidos ou que vencem em 30 dias.
          </p>
        </Disclosure>
      </Card>
    );
  return (
    <Card
      flush
      title="Pendências"
      description={`${partial ? "Pelo menos " : ""}${
        total === 1 ? "1 item precisa" : `${total} itens precisam`
      } de atenção.${total > pending.length ? ` Aqui, os ${pending.length} mais urgentes.` : ""}`}
      actions={
        total > 1 ? (
          <Button
            size="sm"

            onClick={() => onSeen(allAlerts(alerts), 0)}
          >
            Marcar todas como vistas
          </Button>
        ) : undefined
      }
    >
      <ul className="home-pending">
        {pending.map((item, index) => {
          const text = pendingText[item.kind](item);
          const urgent = urgentPending(item);
          return (
            <li key={pendingKey(item)}>
              <span
                className={urgent ? "home-mark home-mark--warning" : "home-mark"}
                aria-hidden="true"
              >
                <Icon name={urgent ? "warning" : "info"} />
              </span>
              <div>
                <p className="home-item__title">{text.title}</p>
                <p className="home-item__note">{text.note}</p>
              </div>
              <div className="home-pending__actions">
                <PendingLink org={org} item={item} />
                <IconButton
                  icon="close"
                  size="sm"
                  label={`Marcar como vista: ${text.title}, ${item.companyName}`}
                  title="Marcar como vista"
                  data-seen-action={pendingKey(item)}

                  onClick={() => onSeen([item], index)}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

type Month = NonNullable<Summary["month"]>;
/**
 * The way to the list behind a panel, in the environment it counted and from the month's first day
 * (#1356).
 */
function ListLink({
  org,
  to,
  label,
  environment,
  from,
}: {
  org: Organization;
  to: "/app/$organizationSlug/documents" | "/app/$organizationSlug/issuances";
  label: string;
  environment: Month["environment"];
  /** The month's first day, "AAAA-MM-DD". */
  from: string;
}) {
  return (
    <Link
      className="home-kpi__link"
      to={to}
      params={{ organizationSlug: org.slug }}
      search={{ env: environment, from }}
    >
      {label} <span aria-hidden="true">→</span>
    </Link>
  );
}
const inEnvironment = (environment: Month["environment"]) =>
  environment === "production" ? "em Produção" : "no Sandbox";
/**
 * The month in three panels of the same size: documents, issuances and imports. Each has one
 * number that answers its question, the environment it counts (#1511), the details below it and
 * the way to its list.
 */
function MonthCounts({
  org,
  month,
  alerts,
  monthStart,
  summary: {
    companies: { count, truncated },
    environment: importsEnvironment,
  },
}: {
  org: Organization;
  month: Month;
  alerts: Alerts;
  monthStart: number;
  summary: Summary;
}) {
  const params = { organizationSlug: org.slug };
  const { environment, partial } = month;
  const where = inEnvironment(environment);
  const from = todayInBrasilia(monthStart);
  const list = { org, environment, from };
  return (
    <section className="ui-section" aria-labelledby="home-month-title">
      <div className="ui-section__header">
        <div>
          <h2 id="home-month-title" className="ui-section__title">
            Neste mês
          </h2>
          <p className="ui-section__description">
            {`${formatCompetenceLong(from.slice(0, 7))}, ${
              count === 1
                ? "na empresa que você acessa"
                : `nas ${count}${truncated ? " primeiras" : ""} empresas que você acessa`
            }. Cada lista abre uma empresa por vez; a de documentos inclui as NFS-e emitidas aqui.`}
          </p>
        </div>
      </div>
      <div className="home-month">
        <section className="ui-card home-kpi" aria-labelledby="home-month-documents">
          <h3 id="home-month-documents" className="home-kpi__title">
            <Icon name="document" /> Documentos
          </h3>
          <dl className="home-kpi__main">
            <Count label={`Recebidos ${where}`} value={month.received} partial={partial} />
          </dl>
          <ListLink {...list} to="/app/$organizationSlug/documents" label="Ver documentos" />
        </section>
        <section className="ui-card home-kpi" aria-labelledby="home-month-issuances">
          <h3 id="home-month-issuances" className="home-kpi__title">
            <Icon name="receipt" /> Emissões NFS-e
          </h3>
          <dl className="home-kpi__main">
            <Count
              label={`Autorizadas ${where}`}
              value={month.issuances.authorized}
              partial={partial}
            />
          </dl>
          <dl className="home-kpi__facts">
            <Fact label="Em processamento" value={month.issuances.processing} partial={partial} />
            <Fact
              label="Rejeitadas"
              value={month.issuances.rejected}
              partial={partial}
              tone="danger"
            />
            <Fact label="Canceladas" value={month.issuances.cancelled} partial={partial} />
          </dl>
          <ListLink {...list} to="/app/$organizationSlug/issuances" label="Ver emissões" />
        </section>
        {/* The title says what the number counts: a zero here is not "no imports" (#1511). */}
        <section className="ui-card home-kpi" aria-labelledby="home-month-imports">
          <h3 id="home-month-imports" className="home-kpi__title">
            <Icon name="upload" /> Importações com falha
          </h3>
          <dl className="home-kpi__main">
            <Count
              // Imports exist only in the deployment's environment, whatever the chosen one.
              label={`Com falha ${inEnvironment(importsEnvironment)}`}
              value={alerts.failedImports}
              partial={alerts.partial}
              tone="danger"
            />
          </dl>
          {org.capabilities.operateDocuments ? (
            <Link className="home-kpi__link" to="/app/$organizationSlug/imports" params={params}>
              Importar XML <span aria-hidden="true">→</span>
            </Link>
          ) : null}
        </section>
      </div>
      {(partial || alerts.partial) && (
        <p className="home-stats__note">
          Contagem parcial (+): o resumo considera até 10 empresas e os registros mais recentes de
          cada uma. A lista de cada tela tem o total.
        </p>
      )}
    </section>
  );
}

/**
 * The order of the Início answers three questions, in this order: does anything need me (the
 * pending items, or one line saying no), how is the month, and what arrived last. A task still
 * in progress comes right after the pending items, because it is the next thing to do; a
 * finished one leaves the page.
 */
function HomeSections({
  org,
  contextKey,
  summary,
  alerts,
  task,
  onChoose,
  monthStart,
}: {
  org: Organization;
  contextKey: string;
  summary: Summary;
  alerts: Alerts | null;
  task: ConsoleTask;
  onChoose: (task: ConsoleTask) => void;
  monthStart: number;
}) {
  // The fiscal overview needs a company and a role that reads it (the developer's has none).
  const month = summary.companies.count > 0 && alerts ? summary.month : null;
  return (
    <>
      {month && alerts ? <Pendings org={org} alerts={alerts} /> : null}
      <TaskReadiness org={org} summary={summary} task={task} onChoose={onChoose} />
      {month && alerts ? (
        <>
          <MonthCounts
            org={org}
            month={month}
            alerts={alerts}
            monthStart={monthStart}
            summary={summary}
          />
          <HomeRecent org={org} contextKey={contextKey} />
        </>
      ) : null}
    </>
  );
}

export function OrganizationStart({ org, contextKey }: { org: Organization; contextKey: string }) {
  // The pending items come from the bell's subscription, not computed again here (#569).
  const {
    now: { monthStart },
    summary,
    alerts,
  } = useHome(org, contextKey);
  // "Recentes" mounts once the summary answered; its queries go out now, in the same round trip.
  usePrewarmRecent(org, contextKey);
  // No action in the header: the task's next step, below, is the action, said once.
  const [task, choose] = useTask(org);
  return (
    <Page>
      <PageHeader title="Início" description={`${org.name} · ${membershipRoleLabels[org.role]}`} />
      {summary === undefined || alerts === undefined ? (
        <Card>
          <SkeletonBlock label="Carregando o resumo…" lines={4} />
        </Card>
      ) : (
        <HomeSections
          org={org}
          contextKey={contextKey}
          summary={summary}
          alerts={alerts}
          task={task}
          onChoose={choose}
          monthStart={monthStart}
        />
      )}
    </Page>
  );
}
/** `/app/$organizationSlug`: the organization's home, in the Início's own chunk. */
export function OrganizationOverviewRoute() {
  const { org, contextKey } = useOrganizationScope();
  return <OrganizationStart org={org} contextKey={contextKey} />;
}
