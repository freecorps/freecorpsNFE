import { environmentNames, type ProductEnvironment } from "../lib/deployment";
import { useScreenEnvironment } from "../lib/screen-environment";
import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { usePaginatedQuery, useQuery } from "../lib/convex-query";
import { operationFailure as failure } from "./operation-messages";
import { api } from "../../../../platform/convex/_generated/api";
import type { Doc, Id } from "../../../../platform/convex/_generated/dataModel";
import {
  FAILED_NO_OUTCOME,
  operationLabels,
} from "../../../../platform/convex/lib/operationLabels";
import type { Organization } from "../organizations/organizations";
import { formatDateTime, formatInteger, plural, todayInBrasilia } from "../lib/format";
import { integrationManaged, useMinute } from "../lib/product-components";
import { sampleValue } from "./metric-value";
import {
  actionLabel,
  actionTitle,
  actorLabel,
  auditCodeLabel,
  auditedCode,
  metricLabels,
  operationCodeLabel,
  stepCode,
  UNDESCRIBED,
  UNTITLED_ACTION,
} from "./operation-labels";
import { errorCode } from "../lib/errors";
import { More } from "../lib/load-more";
import { useOpenForm } from "../lib/open-form";
import {
  AUDIT_PAGE_SIZE,
  auditArgs,
  auditFiltersFrom,
  auditPeriod,
  auditReference,
  defaultAuditFilters,
  operationsOverviewArgs,
  readTotalsArgs,
  scopeSearch,
} from "../lib/page-queries";
import { useHourClock, useKept } from "../organizations/pending-items";
import { Button } from "../ui/button";
import { CopyButton } from "../ui/copy-button";
import { Checkbox, FormField, Input, Select, invalidFields, useFieldErrors } from "../ui/form";
import { DataTable } from "../ui/data-table";
import { ConfirmDialog } from "../ui/dialog";
import { Icon } from "../ui/icons";
import {
  Callout,
  Card,
  DescriptionList,
  EmptyState,
  Page,
  PageHeader,
  SkeletonBlock,
  StatusBadge,
} from "../ui/layout";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const guidance = {
  queue: "Confira a operação e a próxima tentativa. Pause ou retome pelo controle autorizado.",
  lease:
    "Confira a recuperação da execução. Um resultado externo incerto exige reconciliação antes de nova tentativa.",
  cursor:
    "Confira a captura, o certificado e a próxima consulta permitida. Retomar preserva a janela da fonte.",
  source:
    "Confira o código de falha e a origem da operação. Com a fonte indisponível, espere o intervalo entre tentativas que ela pede.",
  webhook:
    "Confira o destino e o histórico. Reenvie pela tela de webhooks preservando o evento original.",
  certificate:
    "Envie e valide o certificado substituto pela tela da empresa. Confira o estado ativo antes de retomar.",
};
/** `?ref=` da URL. O parser do roteador pode entregar número para uma referência só de dígitos. */
export function referenceFrom(search: unknown) {
  const ref = search && typeof search === "object" && "ref" in search ? search.ref : undefined;
  const value = typeof ref === "string" ? ref : typeof ref === "number" ? String(ref) : "";
  return value.trim().slice(0, 120);
}
const knownActions = [
  "operation.accepted",
  "operation.succeeded",
  "operation.retry_requested",
  "operation.PAUSED_BY_USER",
  "operation.TRANSPORT_UNCERTAIN",
  "operation.RECONCILIATION_REQUIRED",
  "export.requested",
  "export.revoked",
  "monitor.configured",
  "alert.open",
  "alert.recovered",
  "webhook.attempt",
  "member.joined",
  "member.email-changed",
  "key.created",
];
function field(data: FormData, name: string) {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
}
function Copy({ text }: { text: string }) {
  return (
    <span className="gestao-reference">
      <code>{text}</code>
      <CopyButton value={text} label="Copiar referência" />
    </span>
  );
}
/**
 * Referência que abre a investigação pela URL (`?ref=`), sem copiar e colar. O nome acessível
 * leva a linha (`about`): numa lista de links do leitor de tela, cada um diz a que pertence (#658).
 */
function InvestigateLink({
  org,
  reference,
  about,
}: {
  org: Organization;
  reference: string;
  about: string;
}) {
  // The audit's filters of the URL stay, as in the investigation's own form.
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  return (
    <Link
      className="ui-link"
      to="/app/$organizationSlug/operations"
      params={{ organizationSlug: org.slug }}
      search={{ ...auditSearch(search), ref: reference }}
      aria-label={`Investigar esta referência: ${about}`}
    >
      Investigar esta referência
    </Link>
  );
}
type Names = {
  actor: (actor: string) => string;
  company: (id: string) => string | undefined;
  project: (id: string) => string | undefined;
};
/**
 * Nomes legíveis resolvidos pelo servidor, que só responde por referências da organização
 * atual. Enquanto carrega, ou para referências fora dela, a tela usa rótulos genéricos.
 */
function useNames(
  org: Organization,
  contextKey: string,
  refs: { actors?: string[]; companyIds?: string[]; projectIds?: string[] },
): Names {
  const unique = (list: string[] = []) => [...new Set(list)].slice(0, 100).sort();
  const actors = unique(refs.actors),
    companyIds = unique(refs.companyIds),
    projectIds = unique(refs.projectIds);
  const result = useQuery(
    api.observability.names,
    actors.length || companyIds.length || projectIds.length
      ? { organizationId: org.id, contextKey, actors, companyIds, projectIds }
      : "skip",
  );
  const lookup = (list: { ref: string; name: string }[] | undefined) =>
    new Map((list ?? []).map((n) => [n.ref, n.name]));
  const actorNames = lookup(result?.actors),
    companies = lookup(result?.companies),
    projects = lookup(result?.projects);
  return {
    actor: (actor) => actorLabel(actor, actorNames.get(actor)),
    company: (id) => companies.get(id),
    project: (id) => projects.get(id),
  };
}
type AuditRow = Doc<"operationalAudit">;
export type AuditGroup = { first: AuditRow; last: AuditRow; count: number };
/**
 * Junta registros idênticos seguidos da mesma operação ou alvo (mesma ação, ator, código, ambiente
 * e status), como retentativas que repetem `operation.TRANSPORT_UNCERTAIN`, mesmo quando eventos
 * de outras operações aparecem no meio. Um registro diferente da mesma operação encerra o
 * grupo, para não esconder a sequência dela. O grupo fica na posição do primeiro registro.
 */
export function groupAuditRows(rows: AuditRow[]): AuditGroup[] {
  const groups: AuditGroup[] = [];
  const latest = new Map<string, AuditGroup>();
  const same = (a: AuditRow, b: AuditRow) =>
    a.action === b.action &&
    a.actor === b.actor &&
    stepCode(a.action, a.code) === stepCode(b.action, b.code) &&
    a.environment === b.environment &&
    a.status === b.status;
  for (const row of rows) {
    const subject = row.operationId ?? row.target;
    const previous = latest.get(subject);
    if (previous && same(previous.last, row)) {
      previous.last = row;
      previous.count += 1;
    } else {
      const group = { first: row, last: row, count: 1 };
      groups.push(group);
      latest.set(subject, group);
    }
  }
  return groups;
}
/**
 * Why the evaluation turned a monitor off by itself (#422): it no longer stops in silence. A
 * production monitor stops when the company's captures, NF-e and NFS-e, are withdrawn and it never
 * released the issuance, and any monitor once its company is archived (#1040); any other loss of
 * access (owner, project, grant) is revoked. None comes back by itself.
 */
function MonitorStopped({
  stopped,
}: {
  stopped: NonNullable<Doc<"operationalMonitors">["stopped"]>;
}) {
  const withdrawn = stopped.code === "CAPTURE_RELEASE_WITHDRAWN",
    archived = stopped.code === "COMPANY_ARCHIVED";
  return (
    <Callout tone={archived ? "info" : "warning"}>
      <h4 className="gestao-callout-heading">
        {archived
          ? "Monitor parado: empresa arquivada"
          : withdrawn
            ? "Monitor parado: captura desativada"
            : "Monitor parado: acesso revogado"}
      </h4>
      <p>
        {archived
          ? `Parou em ${formatDateTime(stopped.at)}, porque a empresa está arquivada e não recebe operações novas. O monitor não volta sozinho: com a empresa ativa de novo, salve-o para voltar a acompanhar.`
          : withdrawn
            ? `Parou em ${formatDateTime(stopped.at)}, quando a empresa ficou sem captura ativada em Produção, de NF-e ou de NFS-e. Os documentos já capturados continuam disponíveis. O monitor não volta sozinho: com uma das duas ou a emissão real ativada, salve-o para voltar a acompanhar.`
            : `Parou em ${formatDateTime(stopped.at)}: o responsável, o projeto ou a concessão da empresa perdeu o acesso. Escolha um responsável com acesso e salve o monitor de novo.`}
      </p>
    </Callout>
  );
}
/** Remounted for each reference of the URL, so an error never outlives the value it was about. */
function ReferenceForm({
  reference,
  investigate,
}: {
  reference: string;
  investigate: (reference: string) => void;
}) {
  const fields = useFieldErrors();
  return (
    <form
      className="gestao-inline-form"
      {...fields.props}
      onSubmit={(e) => {
        e.preventDefault();
        const missing = { "support-reference": "Informe a referência que quer investigar." };
        if (fields.refuse(invalidFields(e.currentTarget, missing))) return;
        investigate(field(new FormData(e.currentTarget), "reference").trim());
      }}
    >
      <FormField
        id="support-reference"
        label="Referência da solicitação, operação ou evento"
        error={fields.errors["support-reference"]}
      >
        <Input
          {...fields.control("support-reference")}
          name="reference"
          className="ui-mono"
          maxLength={120}
          required
          defaultValue={reference}
          placeholder="Cole a referência ou abra pelo link de outra tela"
        />
      </FormField>
      <div className="ui-actions">
        <Button type="submit" variant="primary" icon="search">
          Investigar
        </Button>
        {reference ? (
          <Button variant="ghost" onClick={() => investigate("")}>
            Limpar investigação
          </Button>
        ) : null}
      </div>
    </form>
  );
}
type Editing = { environment: ProductEnvironment; existing?: Doc<"operationalMonitors"> };
/** Which form is open: another click on its own button keeps it, with what was typed. */
const formKey = ({ environment, existing }: Editing) =>
  existing ? `${existing._id}:${existing.generation}` : `new:${environment}`;
export function Operations({ org, contextKey }: { org: Organization; contextKey: string }) {
  const { environment, confirmed } = useScreenEnvironment();
  const overview = useQuery(
    api.observability.overview,
    operationsOverviewArgs({ org, contextKey }),
  );
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const reference = referenceFrom(search);
  const audit = useAudit(org, contextKey, search);
  const minute = useMinute();
  const remove = useMutation(api.observability.remove);
  // The dialog and its focus target live here: on success the monitor's card disappears.
  const [removing, setRemoving] = useState<Doc<"operationalMonitors"> | null>(null);
  const monitorList = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  // A new object on each click: the button of a form already open takes the focus back to it.
  const [editing, setEditing] = useState<Editing | null>(null);
  // An open form belongs to the environment it was opened in: switching in the sidebar closes it.
  if (editing && editing.environment !== environment) setEditing(null);
  // The company and the project of a saved monitor do not change: its first field is the owner.
  useOpenForm(
    editing,
    editing?.existing ? "monitor-owner" : "monitor-project",
    () => monitorList.current,
  );
  const monitors = overview?.monitors ?? [];
  const names = useNames(org, contextKey, {
    actors: monitors.map((m) => m.ownerMembershipId),
    companyIds: monitors.map((m) => m.companyId),
    projectIds: monitors.map((m) => m.projectId),
  });
  function investigate(ref: string) {
    void navigate({
      to: "/app/$organizationSlug/operations",
      params: { organizationSlug: org.slug },
      // The audit's filters stay: the investigation and the trail are read side by side.
      search: { ...auditSearch(search), ...(ref ? { ref } : {}) },
    });
  }
  const header = (
    <PageHeader
      eyebrow={`Operação · ${environmentNames[environment]}`}
      title="Operação e suporte"
      description="Investigue uma ocorrência, acompanhe os alertas e consulte a trilha de ações."
    />
  );
  if (overview === undefined || !confirmed)
    return (
      <Page>
        {header}
        <SkeletonBlock label="Carregando operação e suporte…" lines={4} />
      </Page>
    );
  const monitorName = (m: Doc<"operationalMonitors">) =>
    names.company(m.companyId) ?? "Empresa sem nome disponível";
  const monitorAbout = (m: Doc<"operationalMonitors">) =>
    `de ${monitorName(m)} no projeto ${names.project(m.projectId) ?? "sem nome disponível"}`;
  // The cards are the screen's environment; the limit and the notifications cover both.
  const shown = monitors.filter((m) => m.environment === environment);
  const elsewhere = monitors.length - shown.length;
  const elsewhereName = environmentNames[environment === "production" ? "sandbox" : "production"];
  const monitorRow = (m: Doc<"operationalMonitors">) =>
    `${monitorAbout(m)}, ${environmentNames[m.environment]}`;
  return (
    <Page>
      {header}
      <Card
        title="Investigar uma ocorrência"
        className="ui-card--split"
        description="Cole a referência de uma solicitação, operação ou evento, ou abra pelo link de outra tela. Compartilhe apenas a referência com o suporte."
      >
        <ReferenceForm key={reference} reference={reference} investigate={investigate} />
      </Card>
      {reference ? (
        <Investigation key={reference} org={org} contextKey={contextKey} reference={reference} />
      ) : null}
      {/* Side by side while both are short; stacked while the monitor form is open. */}
      <div className={editing ? "ops-pair ops-pair--stack" : "ops-pair"}>
        <Card
          title="Monitoramento e alertas"
          description="Até 20 escopos por organização. Avaliação a cada minuto enquanto o monitor estiver ativo."
          actions={
            <Button variant="primary" icon="plus" onClick={() => setEditing({ environment })}>
              Configurar monitoramento
            </Button>
          }
        >
          <div className="gestao-stack" ref={monitorList} tabIndex={-1}>
            {editing ? (
              <MonitorForm
                key={formKey(editing)}
                org={org}
                contextKey={contextKey}
                environment={editing.environment}
                existing={editing.existing}
                archivedCompanies={overview.archivedCompanies}
                defaults={overview.defaults}
                // An answer that arrives late never closes another form opened after it.
                onClose={() =>
                  setEditing((open) => (open && formKey(open) !== formKey(editing) ? open : null))
                }
              />
            ) : null}
            {!shown.length ? (
              <EmptyState
                icon="gauge"
                headingLevel={3}
                title={`Nenhum monitor em ${environmentNames[environment]}`}
                description="Escolha a empresa, o projeto e o responsável."
              />
            ) : null}
            {elsewhere ? (
              <p className="ui-help">
                {`Há também ${elsewhere} ${plural(elsewhere, "monitor", "monitores")} em ${elsewhereName}, no mesmo limite de 20. Troque o ambiente na lateral para ver.`}
              </p>
            ) : null}
            {shown.map((m) => (
              <Card
                key={m._id}
                flat
                headingLevel={3}
                title={monitorName(m)}
                description={
                  <>
                    Projeto: {names.project(m.projectId) ?? "projeto sem nome disponível"} ·
                    Responsável: {names.actor(m.ownerMembershipId)} · Última mudança nas métricas:{" "}
                    {m.checkedAt ? formatDateTime(m.checkedAt) : "aguardando a primeira avaliação"}
                  </>
                }
                actions={
                  <>
                    <StatusBadge tone={m.enabled ? "success" : "neutral"}>
                      {m.enabled ? "Monitor ativo" : "Monitor pausado"}
                    </StatusBadge>
                    <Button size="sm" onClick={() => setEditing({ environment, existing: m })}>
                      {"Editar monitor "}
                      <span className="ui-visually-hidden">{monitorRow(m)}</span>
                    </Button>
                    {!m.enabled ? (
                      <Button size="sm" variant="ghost" onClick={() => setRemoving(m)}>
                        {"Remover monitor pausado "}
                        <span className="ui-visually-hidden">{monitorRow(m)}</span>
                      </Button>
                    ) : null}
                  </>
                }
              >
                <div className="ui-stack">
                  {!m.enabled && m.stopped ? <MonitorStopped stopped={m.stopped} /> : null}
                  <dl className="gestao-stats">
                    {m.metrics.map((sample) => {
                      const value = sampleValue(sample, minute);
                      return (
                        <div key={sample.kind}>
                          <dt>{metricLabels[sample.kind]}</dt>
                          <dd>
                            {value === null
                              ? "Sem medição"
                              : sample.kind === "lease" || sample.kind === "source"
                                ? `${sample.capped ? "≥ " : ""}${value}`
                                : sample.kind === "certificate"
                                  ? `${Math.ceil(value / DAY)} dias`
                                  : `${Math.floor(value / 60_000)} min`}
                            {sample.sources ? (
                              <small>
                                {sample.sources
                                  .map((s) => `${s.source}: ${s.capped ? "≥" : ""}${s.count}`)
                                  .join(" · ")}
                              </small>
                            ) : null}
                            {sample.capped ? (
                              <small>Observação limitada; não comprova recuperação.</small>
                            ) : null}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                  {overview.alerts
                    .filter((a) => a.monitorId === m._id)
                    .map((a) => (
                      <Callout key={a._id} tone="warning">
                        <h4 className="gestao-callout-heading">
                          {metricLabels[a.kind]} · {monitorName(m)}
                        </h4>
                        <p>
                          Aberto em {formatDateTime(a.openedAt)}. {guidance[a.kind]}
                        </p>
                        <div className="ui-actions">
                          <InvestigateLink
                            org={org}
                            reference={a.target}
                            about={`${metricLabels[a.kind]} ${monitorRow(m)}`}
                          />
                          <Link
                            className="ui-link"
                            to="/app/$organizationSlug/companies/$companyId"
                            params={{ organizationSlug: org.slug, companyId: m.companyId }}
                          >
                            {"Abrir empresa, certificado e captura "}
                            <span className="ui-visually-hidden">de {monitorName(m)}</span>
                          </Link>
                          <Link
                            className="ui-link"
                            to="/app/$organizationSlug/developer/$developerSection/$projectId"
                            params={{
                              organizationSlug: org.slug,
                              developerSection: "webhooks",
                              projectId: m.projectId,
                            }}
                            search={scopeSearch(m)}
                          >
                            {"Abrir projeto e webhooks "}
                            <span className="ui-visually-hidden">{monitorRow(m)}</span>
                          </Link>
                        </div>
                        <Copy text={a.target} />
                      </Callout>
                    ))}
                  <details className="gestao-details gestao-details--plain">
                    <summary>
                      Referências para suporte
                      <Icon name="chevronDown" />
                    </summary>
                    <p className="gestao-meta">
                      Monitor <code>{m._id}</code> · Empresa <code>{m.companyId}</code> · Projeto{" "}
                      <code>{m.projectId}</code> · Responsável <code>{m.ownerMembershipId}</code>
                    </p>
                  </details>
                </div>
              </Card>
            ))}
          </div>
        </Card>
        <ConfirmDialog
          open={removing !== null}
          onOpenChange={(open) => {
            if (!open) setRemoving(null);
          }}
          title={
            removing ? `Remover o monitor ${monitorAbout(removing)}?` : "Remover este monitor?"
          }
          description="O monitor pausado sai da lista e os alertas abertos dele somem. As notificações já enviadas e a trilha de ações continuam. Para voltar a monitorar, configure o monitoramento de novo."
          confirmLabel="Confirmar remoção"
          busyLabel="Removendo…"
          onConfirm={async () => {
            if (!removing) return "";
            try {
              await remove({
                organizationId: org.id,
                monitorId: removing._id,
                expectedGeneration: removing.generation,
              });
              return "";
            } catch (e) {
              return failure(e, "remove");
            }
          }}
          returnFocusTo={() => monitorList.current}
        />
        <Card title="Notificações no painel" flush>
          {overview.notifications.length ? (
            <ul className="gestao-list">
              {overview.notifications.map((n) => {
                const monitor = overview.monitors.find((m) => m._id === n.monitorId);
                const alert = overview.alerts.find((a) => a._id === n.alertId);
                return (
                  <li key={n._id}>
                    <p className="gestao-row__title">
                      <StatusBadge tone={n.transition === "open" ? "warning" : "success"}>
                        {n.transition === "open" ? "Alerta aberto" : "Alerta recuperado"}
                      </StatusBadge>
                      {alert ? metricLabels[alert.kind] : null}
                    </p>
                    <p className="gestao-meta">
                      <span className="gestao-time">{formatDateTime(n.createdAt)}</span> ·{" "}
                      {monitor
                        ? `${monitorName(monitor)}, ${environmentNames[monitor.environment]}`
                        : "monitor removido"}{" "}
                      · alerta <code>{n.alertId}</code>
                    </p>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState
              icon="inbox"
              headingLevel={3}
              title="Nenhuma notificação"
              description="A abertura e a recuperação dos alertas aparecem aqui."
            />
          )}
        </Card>
      </div>
      <Audit org={org} contextKey={contextKey} audit={audit} />
      <ReadTotals org={org} contextKey={contextKey} filters={audit.filters} />
    </Page>
  );
}
function Investigation({
  org,
  contextKey,
  reference,
}: {
  org: Organization;
  contextKey: string;
  reference: string;
}) {
  const rows = useQuery(api.observability.investigate, {
    organizationId: org.id,
    reference,
    contextKey,
  });
  const operationId = rows?.find((r) => r.operationId)?.operationId;
  const environment = rows?.find(
    (r) => r.operationId === operationId && r.environment,
  )?.environment;
  const heading = useRef<HTMLHeadingElement>(null);
  // Aberta por link ou pela busca, a investigação recebe o foco para leitores de tela.
  useEffect(() => heading.current?.focus(), []);
  return (
    <section className="ui-card" aria-labelledby="support-investigation">
      <div className="ui-card__header">
        <div>
          <h2
            id="support-investigation"
            className="ui-card__title gestao-heading-focus"
            ref={heading}
            tabIndex={-1}
          >
            Investigação da ocorrência
          </h2>
          <p className="ui-card__description">
            Compartilhe apenas esta referência com o suporte. Documentos fiscais não são anexados.
          </p>
        </div>
      </div>
      <div className="gestao-stack">
        <Copy text={reference} />
        {operationId ? (
          <OperationControl
            operationId={operationId}
            organizationId={org.id}
            environment={environment}
          />
        ) : null}
        {rows === undefined ? (
          <SkeletonBlock label="Buscando ocorrência…" />
        ) : !rows.length ? (
          <Callout tone="info" role="status">
            Nenhuma ocorrência encontrada nesta organização. Confira se a referência foi copiada
            inteira e se pertence à organização atual. Uma consulta do seu sistema que deu certo não
            tem registro próprio: ela aparece somada em “Leituras da API”.
          </Callout>
        ) : (
          <AuditRows org={org} contextKey={contextKey} rows={rows} current={reference} />
        )}
      </div>
    </section>
  );
}
/**
 * Por que a operação pausada não retoma, pelo código de `observability.operation` ou da recusa do
 * comando. Quando o efeito pode já ter acontecido, nada aqui manda fazer outro pedido: ele poderia
 * repetir a nota. Aqui, e não em `operation-messages.ts`, que toda página baixa.
 */
function resumeDenialMessage(code: string, effectPossible: boolean) {
  if (code === "COMPANY_ARCHIVED")
    return "A empresa está arquivada. Reative a empresa para retomar esta operação.";
  if (effectPossible && (code === "ACCESS_REVOKED" || code === "ATTEMPTS_EXHAUSTED"))
    return `${code === "ACCESS_REVOKED" ? "O acesso que originou esta operação mudou desde o pedido" : "A operação esgotou as tentativas"}, e ela não pode ser retomada. O efeito dela pode já ter acontecido. Não faça um novo pedido: fale com o suporte informando a referência da operação.`;
  return failure(new ConvexError({ code }), "control");
}
function OperationControl({
  operationId,
  organizationId,
  environment,
}: {
  operationId: Id<"operations">;
  organizationId: Id<"organizations">;
  environment: ProductEnvironment | undefined;
}) {
  const op = useQuery(api.observability.operation, { operationId, organizationId });
  const control = useMutation(api.operations.control);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  if (!op) return <SkeletonBlock label="Carregando operação…" lines={2} />;
  const { tone } = operationLabels[op.state];
  const label = op.noOutcome ? FAILED_NO_OUTCOME : operationLabels[op.state].label;
  return (
    <Card
      flat
      headingLevel={3}
      title={`Operação: ${label}`}
      actions={<StatusBadge tone={tone}>{label}</StatusBadge>}
    >
      <div className="ui-stack">
        <DescriptionList
          items={[
            ...(environment ? [{ term: "Ambiente", value: environmentNames[environment] }] : []),
            { term: "Tentativas", value: op.attempts },
            {
              term: "Próxima tentativa",
              value:
                op.nextAttemptAt !== null
                  ? formatDateTime(op.nextAttemptAt)
                  : "Sem próxima tentativa agendada.",
            },
            ...(op.code
              ? [
                  {
                    term: "Situação",
                    value: (
                      <>
                        {operationCodeLabel(op.code) ?? UNDESCRIBED}{" "}
                        <span className="gestao-meta">
                          (código <code>{op.code}</code>)
                        </span>
                      </>
                    ),
                  },
                ]
              : []),
          ]}
        />
        {op.uncertain && !op.resumeDenial ? (
          <Callout tone="warning">
            Resultado externo incerto. Retomar inicia a reconciliação: a operação consulta o fisco
            ou o destino antes de qualquer reenvio e não repete o efeito às cegas.
          </Callout>
        ) : null}
        {op.noOutcome ? (
          <Callout tone="warning">
            A operação terminou sem resposta registrada do fisco, e o efeito dela pode ter
            acontecido. Procure o suporte antes de fazer um novo pedido.
          </Callout>
        ) : null}
        {error && !op.resumeDenial ? (
          <Callout tone="danger" role="alert">
            {error}
          </Callout>
        ) : null}
        {op.resumeDenial ? (
          <p className="ui-help">{resumeDenialMessage(op.resumeDenial, op.effectPossible)}</p>
        ) : ["succeeded", "failed"].includes(op.state) ? null : op.origin.kind === "integration" ? (
          <p className="ui-help">{integrationManaged(op.origin)}</p>
        ) : (
          <div>
            <Button
              variant={op.state === "paused" ? "primary" : "secondary"}
              loading={busy}
              loadingLabel={op.state === "paused" ? "Retomando…" : "Pausando…"}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await control({
                    operationId,
                    action: op.state === "paused" ? "retry" : "pause",
                    expectedGeneration: op.generation,
                  });
                } catch (e) {
                  // The access may end after the query answered.
                  setError(
                    errorCode(e) === "ACCESS_REVOKED"
                      ? resumeDenialMessage("ACCESS_REVOKED", op.effectPossible)
                      : failure(e, "control"),
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              {op.state === "paused" ? "Retomar operação" : "Pausar operação"}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}
function AuditRows({
  org,
  contextKey,
  rows,
  current,
}: {
  org: Organization;
  contextKey: string;
  rows: AuditRow[];
  current?: string;
}) {
  const names = useNames(org, contextKey, {
    actors: rows.map((r) => r.actor),
    companyIds: rows.flatMap((r) => (r.companyId ? [r.companyId] : [])),
    projectIds: rows.flatMap((r) => (r.projectId ? [r.projectId] : [])),
  });
  return (
    <ul className="gestao-list ops-audit">
      {groupAuditRows(rows).map((group) => (
        <AuditItem key={group.first._id} org={org} group={group} names={names} current={current} />
      ))}
    </ul>
  );
}
/**
 * One record of the trail in two lines: what happened and when, then who and where. The way to
 * investigate it and its technical details sit at the end of the second line; the details open
 * under the record.
 */
function AuditItem({
  org,
  group: { first, last, count },
  names,
  current,
}: {
  org: Organization;
  group: AuditGroup;
  names: Names;
  current?: string;
}) {
  const [open, setOpen] = useState(false);
  const reference = last.requestId ?? last.operationId ?? last.eventId ?? last.target;
  const company = last.companyId ? names.company(last.companyId) : undefined;
  const project = last.projectId ? names.project(last.projectId) : undefined;
  const detailsId = `audit-${first._id}`;
  const title = actionTitle(last.action);
  const code = auditedCode(last.action, last.code),
    recorded = stepCode(last.action, last.code);
  const codeText = code && auditCodeLabel(last.action, code);
  // A linha no nome dos controles: a mesma ação se repete na lista, a hora a distingue (#658).
  const about = `${title ?? last.action}, ${formatDateTime(last.createdAt)}`;
  return (
    <li>
      <div className="ops-audit__head">
        <strong className="gestao-row__title">
          {title ?? (
            <>
              {UNTITLED_ACTION} <code>{last.action}</code>
            </>
          )}
        </strong>
        <span className="gestao-meta gestao-time">
          {count > 1
            ? `${count} vezes, de ${formatDateTime(Math.min(first.createdAt, last.createdAt))} a ${formatDateTime(Math.max(first.createdAt, last.createdAt))}`
            : formatDateTime(last.createdAt)}
        </span>
      </div>
      <div className="ops-audit__line">
        <p className="gestao-meta">
          Por {names.actor(last.actor)}
          {company ? <> · Empresa: {company}</> : null}
          {project ? <> · Projeto: {project}</> : null}
          {last.environment ? <> · Ambiente: {environmentNames[last.environment]}</> : null}
          {codeText && title !== codeText ? <> · {codeText}</> : null}
          {last.status && !codeText?.includes(`HTTP ${last.status}`) ? (
            <> · HTTP {last.status}</>
          ) : null}
        </p>
        <div className="ops-audit__actions">
          {reference !== current ? (
            <InvestigateLink org={org} reference={reference} about={about} />
          ) : null}
          <button
            type="button"
            className="ops-audit__toggle"
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={`Detalhes técnicos: ${about}`}
            onClick={() => setOpen((value) => !value)}
          >
            Detalhes técnicos
            <Icon name="chevronDown" />
          </button>
        </div>
      </div>
      <div id={detailsId} className="ops-audit__details ui-stack" hidden={!open}>
        <p className="gestao-meta">
          Ação <code>{last.action}</code> · Ator <code>{last.actor}</code>
          {recorded ? (
            <>
              {" "}
              · Código <code>{recorded}</code>
            </>
          ) : null}
          {count > 1 ? <> · {count} registros agrupados</> : null}
        </p>
        <Copy text={reference} />
      </div>
    </li>
  );
}
/**
 * The audit trail and its filters. The page subscribes to it at once, together with the overview,
 * instead of after the overview answered: both answers arrive in the same round trip.
 */
function useAudit(org: Organization, contextKey: string, search: Record<string, unknown>) {
  // The filters live in the URL, so a reload keeps them. Without a period there, the default one
  // follows the console's hour (`useHourClock`), not the millisecond: coming back within the hour
  // asks the same query, which the organization's query cache still holds. A page left open keeps
  // its period, and the list its loaded pages, while the period still reaches the current hour;
  // past its end, the period moves to the current hour.
  const { asOf } = useHourClock();
  const [anchor, setAnchor] = useState(asOf);
  if (asOf >= defaultAuditFilters(anchor).until) setAnchor(asOf);
  const filters = auditFiltersFrom(search, anchor);
  // The URL carries no period (or one refused): the dates are the default, moved by the clock.
  const defaults = defaultAuditFilters(anchor);
  const defaultPeriod = filters.from === defaults.from && filters.until === defaults.until;
  const navigate = useNavigate();
  const ref = referenceFrom(search);
  function setFilters(next: AuditSearch) {
    void navigate({
      to: "/app/$organizationSlug/operations",
      params: { organizationSlug: org.slug },
      search: { ...(ref ? { ref } : {}), ...next },
      resetScroll: false,
    });
  }
  const page = usePaginatedQuery(api.observability.audit, auditArgs({ org, contextKey }, filters), {
    initialNumItems: AUDIT_PAGE_SIZE,
  });
  return { filters, defaultPeriod, setFilters, page };
}
type AuditSearch = { actor?: string; action?: string; from?: string; until?: string };
/** The audit's parameters present in the URL, to carry them when the investigation changes. */
function auditSearch(search: Record<string, unknown>): AuditSearch {
  const kept: AuditSearch = {};
  for (const key of ["actor", "action", "from", "until"] as const) {
    const value = search[key];
    if (typeof value === "string" || typeof value === "number") kept[key] = String(value);
  }
  return kept;
}
function Audit({
  org,
  contextKey,
  audit: { filters, defaultPeriod, setFilters, page },
}: {
  org: Organization;
  contextKey: string;
  audit: ReturnType<typeof useAudit>;
}) {
  const errors = useFieldErrors();
  /** The filters of code share one help, below the row. */
  const describedByHelp = (id: string) =>
    `audit-filter-help${errors.errors[id] ? ` ${id}-error` : ""}`;
  // The fields follow the filters of the URL, also after going back in the history. They are
  // written in place, without remounting the form, so the focus stays on "Filtrar auditoria".
  const form = useRef<HTMLFormElement>(null);
  const { actor, action, from, until } = filters;
  const forget = useEffectEvent(errors.forget);
  // The one exception: the default period moving with the clock (`useAudit`), with the same
  // actor and action, is not a change of the URL. It moves only the dates still showing the
  // previous default, so an actor, an action or a date being typed stays as typed.
  const shown = useRef<{ values: Record<string, string>; defaultPeriod: boolean } | null>(null);
  useEffect(() => {
    const fields = form.current?.elements;
    const previous = shown.current;
    const values: Record<string, string> = {
      actor,
      action,
      from: todayInBrasilia(from),
      until: todayInBrasilia(until),
    };
    const clockTurn =
      previous !== null &&
      previous.defaultPeriod &&
      defaultPeriod &&
      previous.values.actor === actor &&
      previous.values.action === action;
    for (const [name, value] of Object.entries(values)) {
      const field = fields?.namedItem(name);
      if (!(field instanceof HTMLInputElement)) continue;
      if (clockTurn && field.value !== previous.values[name]) continue;
      field.value = value;
      forget(field.id);
    }
    shown.current = { values, defaultPeriod };
  }, [actor, action, from, until, defaultPeriod]);
  return (
    <Card
      title="Auditoria"
      description="A trilha unificada começa com a ativação desta versão. Registros anteriores permanecem nas auditorias de cada domínio."
      flush
    >
      <div className="gestao-body">
        <form
          className="gestao-inline-form ops-filters"
          aria-label="Filtros da auditoria"
          ref={form}
          {...errors.props}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const next = {
              actor: field(data, "actor").trim(),
              action: field(data, "action").trim(),
              from: field(data, "from"),
              until: field(data, "until"),
            };
            const refused = invalidFields(e.currentTarget, {
              "audit-from": "Informe a data inicial.",
              "audit-until": "Informe a data final.",
            });
            for (const name of ["actor", "action"] as const)
              if (next[name] && !auditReference.test(next[name]))
                refused[`audit-${name}`] = "Use o código técnico, sem espaços.";
            if (next.from && next.until && !auditPeriod(next.from, next.until))
              refused["audit-until"] =
                "Informe um período de até 366 dias, com o fim depois do início.";
            if (errors.refuse(refused)) return;
            setFilters({
              ...(next.actor ? { actor: next.actor } : {}),
              ...(next.action ? { action: next.action } : {}),
              from: next.from,
              until: next.until,
            });
          }}
        >
          <FormField id="audit-actor" label="Ator" error={errors.errors["audit-actor"]}>
            <Input
              {...errors.control("audit-actor")}
              name="actor"
              defaultValue={filters.actor}
              maxLength={120}
              aria-describedby={describedByHelp("audit-actor")}
            />
          </FormField>
          <FormField id="audit-action" label="Ação" error={errors.errors["audit-action"]}>
            <Input
              {...errors.control("audit-action")}
              name="action"
              defaultValue={filters.action}
              maxLength={120}
              list="audit-actions"
              aria-describedby={describedByHelp("audit-action")}
            />
          </FormField>
          <datalist id="audit-actions">
            {knownActions.map((action) => (
              <option key={action} value={action}>
                {actionLabel(action)}
              </option>
            ))}
          </datalist>
          <div className="gestao-narrow">
            <FormField
              id="audit-from"
              label="De, no horário de Brasília"
              error={errors.errors["audit-from"]}
            >
              <Input
                {...errors.control("audit-from")}
                name="from"
                type="date"
                required
                defaultValue={todayInBrasilia(filters.from)}
                // The error of the period is on the other date; an empty one keeps its own.
                onChange={({ target }) => {
                  const other = target.form?.elements.namedItem("until");
                  if (other instanceof HTMLInputElement && other.value)
                    errors.forget("audit-until");
                }}
              />
            </FormField>
          </div>
          <div className="gestao-narrow">
            <FormField
              id="audit-until"
              label="Até, no horário de Brasília"
              error={errors.errors["audit-until"]}
            >
              <Input
                {...errors.control("audit-until")}
                name="until"
                type="date"
                required
                defaultValue={todayInBrasilia(filters.until)}
              />
            </FormField>
          </div>
          <div className="ui-actions">
            <Button type="submit" icon="search">
              Filtrar auditoria
            </Button>
          </div>
          <p id="audit-filter-help" className="ui-help">
            Os filtros usam o código técnico exibido em “Detalhes técnicos” de cada registro, como{" "}
            <code>export.requested</code> ou <code>system</code>.
          </p>
        </form>
      </div>
      <div className="gestao-divider">
        {page.status === "LoadingFirstPage" ? (
          <div className="gestao-body">
            <SkeletonBlock label="Carregando auditoria…" />
          </div>
        ) : !page.results.length ? (
          <EmptyState
            icon="inbox"
            headingLevel={3}
            title="Nenhum registro neste período e filtro"
            description="Amplie o período ou limpe os filtros de ator e ação."
          />
        ) : (
          <AuditRows org={org} contextKey={contextKey} rows={page.results} />
        )}
      </div>
      <div className="gestao-footer">
        <More key={JSON.stringify(filters)} list="registros da auditoria" {...page} />
      </div>
    </Card>
  );
}
type ReadTotal = FunctionReturnType<typeof api.observability.readTotals>["totals"][number];
/**
 * As leituras REST com sucesso do seu sistema (#641): sem linha própria na trilha, somadas por
 * chave, rota e minuto no servidor e aqui por chave e rota, no período do filtro da auditoria.
 */
function ReadTotals({
  org,
  contextKey,
  filters,
}: {
  org: Organization;
  contextKey: string;
  filters: ReturnType<typeof useAudit>["filters"];
}) {
  // The console's hour, so the closed hours to sum move when it turns, with the page open too.
  const args = readTotalsArgs({ org, contextKey }, filters, useHourClock().asOf);
  // The turn of the hour asks again: the last answer of the same period stays meanwhile.
  const answer = useKept(
    useQuery(api.observability.readTotals, args),
    `${org.id}:${contextKey}:${filters.from}:${filters.until}`,
  );
  // A period that starts in the current hour has no closed hour to sum yet.
  const thisHourOnly = filters.from > args.until;
  const names = useNames(org, contextKey, {
    actors: answer?.totals.map((row) => `key:${row.keyId}`),
    projectIds: answer?.totals.map((row) => row.projectId),
  });
  const rows = [...(answer?.totals ?? [])].sort((a, b) => b.count - a.count);
  return (
    <Card
      title="Leituras da API"
      description="Consultas do seu sistema que deram certo, somadas por chave e rota no período da auditoria, até o início desta hora. Elas não têm registro próprio na trilha; erros, operações, eventos e alterações continuam lá, um por chamada."
      flush
    >
      {answer?.capped ? (
        <div className="gestao-body">
          <Callout tone="info" role="status">
            O período tem mais leituras do que a tela soma de uma vez: os totais cobrem os minutos
            mais recentes e são um mínimo. Diminua o período para ver a soma completa.
          </Callout>
        </div>
      ) : null}
      <DataTable<ReadTotal>
        label="Leituras da API por chave e rota"
        rows={rows}
        rowKey={(row) => `${row.keyId}:${row.route}`}
        loading={
          answer === undefined ? { label: "Carregando leituras da API…", rows: 2 } : undefined
        }
        empty={
          <EmptyState
            icon="inbox"
            headingLevel={3}
            title={
              thisHourOnly
                ? "Leituras desta hora ainda não somadas"
                : "Nenhuma leitura neste período"
            }
            description={
              thisHourOnly
                ? "O período começa nesta hora. As consultas dela entram aqui quando ela terminar."
                : "As consultas com sucesso do seu sistema aparecem aqui, somadas por minuto."
            }
          />
        }
        columns={[
          {
            key: "route",
            header: "Consulta",
            primary: true,
            cell: (row) => actionLabel(`http.${row.route}`),
          },
          {
            key: "key",
            header: "Chave",
            cell: (row) => (
              <>
                {names.actor(`key:${row.keyId}`)}
                <small className="gestao-meta">
                  {names.project(row.projectId) ?? "Projeto sem nome disponível"} ·{" "}
                  {environmentNames[row.environment]}
                </small>
              </>
            ),
          },
          {
            key: "count",
            header: "Chamadas",
            align: "end",
            cell: (row) => formatInteger(row.count),
          },
          {
            key: "duration",
            header: "Duração média",
            align: "end",
            cell: (row) =>
              row.count ? `${formatInteger(Math.round(row.durationMs / row.count))} ms` : "—",
          },
          {
            key: "last",
            header: "Última, por minuto",
            cell: (row) => formatDateTime(row.lastMinute),
          },
        ]}
      />
    </Card>
  );
}
/** What one unit typed in an alert limit is worth: a count, a day or a minute. */
const limitUnit = (kind: keyof typeof metricLabels) =>
  kind === "lease" || kind === "source" ? 1 : kind === "certificate" ? DAY : 60_000;
const largestLimit = (kind: keyof typeof metricLabels) =>
  limitUnit(kind) === 1 ? 100 : (365 * DAY) / limitUnit(kind);
function MonitorForm({
  org,
  contextKey,
  environment,
  existing,
  archivedCompanies,
  defaults,
  onClose,
}: {
  org: Organization;
  contextKey: string;
  /** The environment it saves in: the screen's, which is also that of the monitor being edited. */
  environment: ProductEnvironment;
  existing?: Doc<"operationalMonitors">;
  archivedCompanies: Id<"companies">[];
  defaults: Doc<"operationalMonitors">["thresholds"];
  onClose: () => void;
}) {
  const projects = usePaginatedQuery(
    api.projects.list,
    { organizationId: org.id, contextKey },
    { initialNumItems: 20 },
  );
  const members = usePaginatedQuery(
    api.organizations.members,
    { organizationId: org.id, contextKey },
    { initialNumItems: 20 },
  );
  const [projectId, setProjectId] = useState<Id<"projects"> | "">(existing?.projectId ?? "");
  const [companyId, setCompanyId] = useState<Id<"companies"> | "">(existing?.companyId ?? "");
  const [ownerId, setOwnerId] = useState(existing?.ownerMembershipId ?? org.membershipId);
  const companies = usePaginatedQuery(
    api.projects.companies,
    projectId ? { organizationId: org.id, projectId, contextKey } : "skip",
    { initialNumItems: 20 },
  );
  // What the selectors offer is also what "Carregar mais" counts.
  const offeredCompanies = companies.results.filter(
    (c) => !c.archived && c.environments.includes(environment),
  );
  const current = companies.results.find((c) => c.companyId === companyId);
  // An archived company (#1040) keeps the monitor it has, and none is turned on for it. The server
  // says which are, since the project's companies come in pages and may not have this one yet.
  const archived = companyId !== "" && archivedCompanies.includes(companyId);
  const staysOff = archived && !existing?.enabled;
  const owners = members.results.filter((m) => ["owner", "admin"].includes(m.role));
  const configure = useMutation(api.observability.configure);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const fields = useFieldErrors(busy);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const missing: Record<string, string> = {
      "monitor-project": "Selecione o projeto.",
      "monitor-company": "Selecione a empresa.",
      "monitor-owner": "Selecione o responsável.",
    };
    for (const kind of Object.keys(metricLabels) as Array<keyof typeof metricLabels>)
      missing[`monitor-${kind}`] =
        `Informe um número inteiro de 1 a ${formatInteger(largestLimit(kind))}.`;
    if (fields.refuse(invalidFields(e.currentTarget, missing))) return;
    if (!projectId || !companyId) return;
    setBusy(true);
    setError("");
    const data = new FormData(e.currentTarget);
    try {
      await configure({
        organizationId: org.id,
        ...(existing ? { monitorId: existing._id } : {}),
        projectId,
        companyId,
        environment,
        ownerMembershipId: ownerId,
        enabled: data.get("enabled") === "on",
        notify: data.get("notify") === "on",
        expectedGeneration: existing?.generation ?? 0,
        thresholds: {
          queue: Number(data.get("queue")) * 60_000,
          lease: Number(data.get("lease")),
          cursor: Number(data.get("cursor")) * 60_000,
          source: Number(data.get("source")),
          webhook: Number(data.get("webhook")) * 60_000,
          certificate: Number(data.get("certificate")) * DAY,
        },
      });
      onClose();
    } catch (e) {
      setError(failure(e, "monitor"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="ui-card ui-card--flat">
      <form
        className="ui-form"
        aria-labelledby="monitor-config-title"
        aria-describedby="monitor-config-environment"
        onSubmit={submit}
        {...fields.props}
      >
        <h3 id="monitor-config-title" className="ui-card__title">
          Configuração do monitor
        </h3>
        <p id="monitor-config-environment" className="ui-help">
          O monitor é salvo em {environmentNames[environment]} e acompanha só esse ambiente.
        </p>
        {error ? (
          <Callout tone="danger" role="alert">
            {error}
          </Callout>
        ) : null}
        <div className="gestao-grid gestao-grid--thirds">
          <div className="ui-stack">
            <FormField
              id="monitor-project"
              label="Projeto"
              error={fields.errors["monitor-project"]}
            >
              <Select
                {...fields.control("monitor-project")}
                required
                value={projectId}
                disabled={!!existing}
                onChange={(e) => {
                  setProjectId(e.target.value as Id<"projects">);
                  setCompanyId("");
                }}
              >
                <option value="">Selecione</option>
                {projectId && !projects.results.some((p) => p.id === projectId) ? (
                  <option value={projectId}>Projeto atual</option>
                ) : null}
                {projects.results.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <div>
              <More list="projetos" {...projects} />
            </div>
          </div>
          <div className="ui-stack">
            <FormField
              id="monitor-company"
              label="Empresa"
              error={fields.errors["monitor-company"]}
            >
              <Select
                {...fields.control("monitor-company")}
                required
                value={companyId}
                disabled={!!existing || !projectId}
                onChange={(e) => setCompanyId(e.target.value as Id<"companies">)}
              >
                <option value="">Selecione</option>
                {companyId && !offeredCompanies.some((c) => c.companyId === companyId) ? (
                  <option value={companyId}>
                    {current?.name ?? "Empresa atual"}
                    {archived || current?.archived ? " · arquivada" : ""}
                  </option>
                ) : null}
                {offeredCompanies.map((c) => (
                  <option key={c.companyId} value={c.companyId}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <div>
              <More key={projectId} list="empresas" {...companies} results={offeredCompanies} />
            </div>
          </div>
          <div className="ui-stack">
            <FormField
              id="monitor-owner"
              label="Responsável"
              error={fields.errors["monitor-owner"]}
            >
              <Select
                {...fields.control("monitor-owner")}
                name="owner"
                value={ownerId}
                onChange={(e) => setOwnerId(e.target.value as Id<"memberships">)}
                required
              >
                {!owners.some((m) => m.id === ownerId) ? (
                  <option value={ownerId}>Responsável atual</option>
                ) : null}
                {owners.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <div>
              <More list="responsáveis" {...members} results={owners} />
            </div>
          </div>
        </div>
        <fieldset className="gestao-fieldset">
          <legend>Limites de alerta</legend>
          <div className="gestao-grid gestao-grid--thirds">
            {Object.keys(metricLabels).map((key) => {
              const kind = key as keyof typeof metricLabels;
              const unit = limitUnit(kind);
              return (
                <FormField
                  key={kind}
                  id={`monitor-${kind}`}
                  label={`${metricLabels[kind]} ${unit === 1 ? "(quantidade)" : unit === DAY ? "(dias)" : "(minutos)"}`}
                  error={fields.errors[`monitor-${kind}`]}
                >
                  <Input
                    {...fields.control(`monitor-${kind}`)}
                    type="number"
                    name={kind}
                    min={1}
                    max={largestLimit(kind)}
                    step={1}
                    required
                    defaultValue={(existing?.thresholds ?? defaults)[kind] / unit}
                  />
                </FormField>
              );
            })}
          </div>
        </fieldset>
        <div className="ui-stack">
          <Checkbox
            name="enabled"
            defaultChecked={existing?.enabled ?? true}
            disabled={staysOff}
            label="Monitor ativo"
            help={staysOff ? "O monitor de uma empresa arquivada não pode ser ativado." : undefined}
          />
          <Checkbox
            name="notify"
            defaultChecked={existing?.notify ?? true}
            label="Notificar abertura e recuperação no painel"
          />
        </div>
        <div className="ui-actions">
          <Button type="submit" variant="primary" loading={busy} loadingLabel="Salvando…">
            Salvar monitor
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Fechar configuração
          </Button>
        </div>
      </form>
    </div>
  );
}
