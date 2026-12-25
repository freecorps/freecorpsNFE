import { environmentNames, useDeployment, type ProductEnvironment } from "../lib/deployment";
import { useProductEnvironment } from "../lib/product-environment";
import { UsageErrorNotice, isUsageCode } from "../billing/usage-errors";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation } from "convex/react";
import { usePaginatedQuery, useQuery } from "../lib/convex-query";
import type { FunctionReturnType } from "convex/server";
import {
  webhookEventScope,
  webhookEvents,
  type WebhookEventType,
} from "@freecorps/contracts/webhooks";
import { errorCode, errorField, messageForError } from "../lib/errors";
import { useSearch, useNavigate } from "@tanstack/react-router";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import type { Organization } from "../organizations/organizations";
import { More } from "../lib/load-more";
import { MAX_RESENDS } from "../../../../platform/convex/lib/webhookValues";
import { formatDateTimeSeconds, plural } from "../lib/format";
import { Feedback, SectionLink } from "../projects/project-sections";
import { OneTimeSecret, scopeLabels } from "../projects/integration-controls";
import { useAsyncAction, useSecretOnce } from "../lib/async-action";
import { useRecentLogin } from "../session/recent-login";
import { Button } from "../ui/button";
import { DataTable, type Column } from "../ui/data-table";
import { ConfirmDialog } from "../ui/dialog";
import {
  Checkbox,
  FormField,
  Input,
  Select,
  controlProps,
  invalidFields,
  useFieldErrors,
} from "../ui/form";
import {
  Callout,
  Card,
  DescriptionList,
  DisabledReason,
  EmptyState,
  SkeletonBlock,
  StatusBadge,
  type Tone,
} from "../ui/layout";
type Grant = FunctionReturnType<typeof api.projects.companies>["page"][number];
function formText(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}
type Endpoint = FunctionReturnType<typeof api.webhooks.list>[number];
type Delivery = FunctionReturnType<typeof api.webhooks.deliveries>["page"][number];
// The state the server delivers by, not the stored switch: a destination kept on through a revoked
// and granted-again access (or a disabled and enabled project) sends nothing until confirmed.
const endpointStates: Record<Endpoint["state"], { tone: Tone; label: string }> = {
  active: { tone: "success", label: "Ativo" },
  disabled: { tone: "neutral", label: "Desativado" },
  needs_confirmation: { tone: "warning", label: "Precisa confirmar" },
  access_revoked: { tone: "warning", label: "Sem acesso" },
};
function EndpointState({ endpoint }: { endpoint: Pick<Endpoint, "state" | "refusedEvents"> }) {
  // Still delivering, but the grant lost the scope of events it subscribes to (#1059).
  const { tone, label } = endpoint.refusedEvents.length
    ? { tone: "warning" as const, label: "Falta permissão" }
    : endpointStates[endpoint.state];
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}
const labels: Record<WebhookEventType, string> = {
  "connection.attention_required": "Captura precisa de aten\u00e7\u00e3o",
  "connection.release_withdrawn": "Captura retirada",
  "connection.history_limited": "Perda aceita na captura",
  "document.received": "Documento recebido",
  "document.updated": "Documento atualizado",
  "document.event_received": "Evento fiscal recebido",
  "import.completed": "Importação concluída",
  "issuance.authorized": "NFS-e autorizada",
  "issuance.rejected": "NFS-e rejeitada",
  "issuance.cancelled": "NFS-e cancelada",
  "issuance.cancellation_rejected": "Cancelamento de NFS-e rejeitado",
  "nfe_issuance.authorized": "NF-e autorizada",
  "nfe_issuance.rejected": "NF-e rejeitada",
  "nfe_issuance.denied": "NF-e denegada",
  "nfe_issuance.cancelled": "NF-e cancelada",
  "nfe_issuance.cancellation_rejected": "Cancelamento de NF-e rejeitado",
  "nfe_issuance.voided": "Número de NF-e inutilizado",
  "nfe_issuance.voiding_rejected": "Inutilização de NF-e rejeitada",
};
const states: Record<Delivery["state"], [Tone, string]> = {
  queued: ["info", "Na fila"],
  running: ["info", "Enviando"],
  retry_wait: ["warning", "Aguardando nova tentativa"],
  delivered: ["success", "Entregue"],
  failed: ["danger", "Falha"],
  paused: ["neutral", "Pausada"],
};
/**
 * O servidor grava `HTTP_<status>` em toda resposta, inclusive 2xx; numa entrega aceita o código
 * é só um dado. Os demais códigos viram, aqui, a causa e o que fazer (#1013).
 */
const deliveryCodes: Record<string, [attempt: string, cause: string]> = {
  NETWORK_ERROR: [
    "Sem resposta do destino",
    "O destino não respondeu: falha de conexão, DNS, TLS ou tempo esgotado. Confira se o seu sistema está no ar.",
  ],
  DESTINATION_DENIED: [
    "Destino não permitido",
    "A URL aponta para um endereço que não aceitamos, como rede privada, porta diferente de 443 ou parâmetros na URL. Altere o destino.",
  ],
  SIGNING_UNAVAILABLE: [
    "Assinatura indisponível",
    "A entrega não foi assinada e não saiu. Reenvie; se repetir, fale com o suporte citando a referência.",
  ],
  DELIVERY_UNCERTAIN: [
    "Resultado incerto",
    "Não há confirmação de que o destino recebeu a entrega. Seu sistema deve ignorar o evento repetido pelo id do evento.",
  ],
  NOT_SENT: [
    "Não saiu",
    "O envio foi interrompido antes de sair, então o destino não recebeu esta tentativa.",
  ],
  ATTEMPTS_EXHAUSTED: [
    "Tentativas esgotadas",
    "As tentativas automáticas acabaram. Confira o destino e reenvie a entrega.",
  ],
  ACCESS_REVOKED: [
    "Acesso retirado",
    "Destino ou concessão desativados. Confira o acesso antes de reenviar.",
  ],
};
function httpStatusOf(code: string | null) {
  const match = /^HTTP_(\d{3})$/.exec(code ?? "");
  return match ? Number(match[1]) : null;
}
function httpCause(status: number) {
  if (status === 429) return "O destino pediu para esperar (HTTP 429).";
  if (status >= 500) return `O destino respondeu HTTP ${status}, um erro no seu sistema.`;
  if (status >= 300 && status < 400)
    return `O destino respondeu HTTP ${status}, um redirecionamento, que não é seguido. Cadastre a URL final.`;
  return `O destino recusou a entrega com HTTP ${status}. Confira a URL e a verificação da assinatura no seu sistema e reenvie.`;
}
function deliveryCause(code: string, state: Delivery["state"]) {
  const status = httpStatusOf(code);
  const cause = status !== null ? httpCause(status) : (deliveryCodes[code]?.[1] ?? code);
  if (state === "retry_wait") return `${cause} Uma nova tentativa automática está agendada.`;
  if (state === "failed" && (status === 429 || (status ?? 0) >= 500))
    return `${cause} As tentativas automáticas acabaram; reenvie quando o destino voltar.`;
  if (state === "failed" && code === "NOT_SENT")
    return `${cause} As tentativas automáticas acabaram; reenvie a entrega.`;
  return cause;
}
function attemptLabel(code: string | null) {
  if (code === null) return "Em andamento";
  const status = httpStatusOf(code);
  if (status === null) return deliveryCodes[code]?.[0] ?? code;
  return status >= 200 && status < 300 ? `Aceita (HTTP ${status})` : `Falhou (HTTP ${status})`;
}
/** Com segundos: tentativas do mesmo minuto ficam em ordem legível. */
function date(value: number | null) {
  return value === null ? "—" : formatDateTimeSeconds(value);
}
/** The refusal of the destination URL, shown on the URL field instead of above the buttons. */
export const urlRefused =
  "Use https:// com um nome de domínio público, na porta 443, e até 2048 caracteres. A URL não pode ter IP, localhost, domínio interno, credenciais, parâmetros nem fragmento.";
/**
 * O que `INVALID_REQUEST` recusou em cada ação: no formulário, nome e eventos (a URL tem o
 * próprio texto, pelo `field`); na troca de segredo, a janela de coexistência; no teste, o
 * destino desligado.
 */
const invalidRequest = {
  save: "Confira o nome, de até 100 caracteres, e escolha ao menos um evento.",
  rotate: "Escolha uma das janelas de coexistência da lista, de zero a 24 horas.",
  test: "Ative o destino antes de enviar um teste.",
  retry: "Este reenvio não foi aceito. Recarregue a página e tente novamente.",
  remove: "A exclusão não foi aceita. Recarregue a página e tente novamente.",
} as const;
type WebhookAction = keyof typeof invalidRequest;
export function webhookError(error: unknown, action: WebhookAction) {
  if (errorCode(error) === "INVALID_REQUEST" && errorField(error) === "url") return urlRefused;
  // Quota and plan never come from these mutations: they pause the delivery, whose row explains
  // them by role.
  return messageForError(
    error,
    {
      ENDPOINT_CHANGED: "O destino mudou. Confira os dados e tente novamente.",
      ENDPOINT_LIMIT:
        "Esta empresa atingiu o limite de destinos neste ambiente: 20 ativos e 50 cadastrados. Desative ou exclua um destino que não usa mais.",
      ROTATION_IN_PROGRESS: "Aguarde o fim da coexistência antes de uma nova rotação.",
      RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
      INVALID_REQUEST: invalidRequest[action],
      OPERATION_CONFLICT:
        "A entrega mudou, o destino foi desativado ou os reenvios acabaram. Confira o histórico.",
      NOT_FOUND: "Este destino ou entrega não está mais disponível. Recarregue a página.",
    },
    "Não foi possível concluir. Confira sua conexão e tente novamente.",
    "Não foi possível concluir. Confira seu acesso e tente novamente.",
  );
}
/**
 * Why the webhooks of Produção are not served for the company (#1012), by the server's rule
 * (`webhookProduction`), not by the environments a new grant may name: after the issuance is
 * withdrawn the destinations are still listed and delivered.
 */
const productionBlockers: Record<Exclude<Grant["webhookProduction"], "served">, string> = {
  demonstration: "A empresa de demonstração só tem Sandbox.",
  capture_withdrawn:
    "Esta empresa não tem mais webhooks em Produção: a captura de NF-e dela não está liberada. Os destinos voltam com uma nova liberação; até lá, eles só podem ser desativados ou excluídos.",
  nfse_capture_withdrawn:
    "A captura de NFS-e desta empresa não está liberada em Produção. Os destinos que assinam eventos de documento ainda recebem os das NFS-e já capturadas. Fora o aviso da retirada, os outros eventos param. Até uma nova liberação, eles só podem ser desativados ou excluídos.",
  never_released:
    "Esta empresa não tem Produção: nenhuma captura (NF-e ou NFS-e) nem a emissão real foi ativada para ela.",
};
export function webhookProductionBlocker(
  grant: Pick<Grant, "webhookProduction">,
  environment: ProductEnvironment,
) {
  return environment === "production" && grant.webhookProduction !== "served"
    ? productionBlockers[grant.webhookProduction]
    : "";
}
/** Why a granted company cannot hold webhook destinations; the list filters by the same rule. */
export function webhookCompanyBlocker(
  grant: Pick<Grant, "scopes" | "environments">,
  environment: ProductEnvironment = "sandbox",
) {
  if (!grant.environments.includes(environment))
    return `Esta empresa não tem acesso em ${environmentNames[environment]} neste projeto.`;
  if (!grant.scopes.includes("webhooks:manage"))
    return `Esta empresa não tem o escopo Webhooks (${scopeLabels["webhooks:manage"]}, webhooks:manage) neste projeto.`;
  return "";
}
/** Why no event can be chosen: each event needs its own reading scope besides webhooks:manage. */
export function webhookEventsBlocker(available: readonly WebhookEventType[]) {
  return available.length
    ? ""
    : "Nenhum evento disponível. Além de Webhooks, conceda a esta empresa Importar e consultar documentos, Emitir e cancelar NFS-e ou Captura de NF-e e NFS-e.";
}
export function Webhooks({
  org,
  projectId,
  projectActive,
  grants,
}: {
  org: Organization;
  projectId: Id<"projects">;
  projectActive: boolean;
  grants: Grant[];
}) {
  const search = useSearch({ strict: false }),
    navigate = useNavigate();
  const deployment = useDeployment();
  const chosen = useProductEnvironment().environment;
  const company = search.company;
  // The environment chosen in the shell (ADR 0007, §1).
  const environment = deployment.environment === "production" ? "production" : chosen;
  const blockerOf = (g: Grant) =>
    webhookProductionBlocker(g, environment) || webhookCompanyBlocker(g, environment);
  // Every granted company is listed; the ones that cannot hold destinations say why. An archived
  // one (#1040) comes last and only by choice: its destinations are only switched off or deleted.
  const active = grants.filter((g) => !g.archived),
    listed = [...active, ...grants.filter((g) => g.archived)];
  const selected = company
    ? grants.find((g) => g.companyId === company)
    : (active.find((g) => !blockerOf(g)) ?? active[0]);
  const productionBlocker = selected ? webhookProductionBlocker(selected, environment) : "";
  const withdrawn =
    !!productionBlocker &&
    (selected?.webhookProduction === "capture_withdrawn" ||
      selected?.webhookProduction === "nfse_capture_withdrawn");
  const accessBlocker = selected ? webhookCompanyBlocker(selected, environment) : "";
  // Either way the server still lists the destinations (`webhooks.list`) and takes both actions.
  const offOnly = (withdrawn || (!!selected?.archived && !productionBlocker)) && !accessBlocker;
  const blocker =
    selected?.archived && offOnly
      ? "Esta empresa está arquivada: os destinos dela só podem ser desativados ou excluídos."
      : productionBlocker || accessBlocker;
  // A disabled project serves no webhook query (`projectAccess`, #1009): the tab says so instead
  // of opening a listing the server refuses.
  if (!projectActive)
    return (
      <Card title="Webhooks">
        <Callout
          tone="warning"
          title="Projeto desativado"
          actions={
            <SectionLink org={org} projectId={projectId} section="projects">
              Reativar em Empresas e acesso
            </SectionLink>
          }
        >
          Os destinos deste projeto não recebem eventos nem podem ser alterados. Ao reativar,
          confirme cada destino para que volte a receber eventos.
        </Callout>
      </Card>
    );
  return (
    <>
      <Card
        title="Webhooks"
        description="Receba mudanças no seu sistema por eventos assinados, com histórico e reenvio. Uma entrega repetida mantém o mesmo evento."
        actions={
          <StatusBadge tone={environment === "production" ? "info" : "warning"}>
            {environmentNames[environment]}
          </StatusBadge>
        }
      >
        {grants.length ? (
          <div className="ui-stack">
            <FormField id="webhook-company" label="Empresa do destino">
              <Select
                id="webhook-company"
                value={selected?.companyId ?? ""}
                aria-describedby={blocker ? "webhook-company-blocker" : undefined}
                onChange={(e) =>
                  void navigate({
                    to: "/app/$organizationSlug/developer/$developerSection/$projectId",
                    params: { organizationSlug: org.slug, developerSection: "webhooks", projectId },
                    search: { company: e.target.value },
                  })
                }
              >
                {selected ? null : <option value="">Selecione uma empresa</option>}
                {listed.map((g) => (
                  <option key={g.companyId} value={g.companyId}>
                    {g.name}
                    {g.archived ? " · arquivada" : ""}
                    {webhookProductionBlocker(g, environment)
                      ? g.webhookProduction === "nfse_capture_withdrawn"
                        ? " · captura de NFS-e não liberada"
                        : ` · sem webhooks em ${environmentNames[environment]}`
                      : webhookCompanyBlocker(g, environment)
                        ? " · sem permissão de webhooks"
                        : ""}
                  </option>
                ))}
              </Select>
            </FormField>
            {!selected && !company ? (
              <p className="ui-help">
                As empresas deste projeto estão arquivadas. Escolha uma para desativar ou excluir os
                destinos dela.
              </p>
            ) : !selected ? (
              <Callout tone="warning" role="alert">
                Empresa indisponível neste projeto. Escolha uma empresa concedida.
              </Callout>
            ) : blocker ? (
              <div id="webhook-company-blocker">
                <Callout tone={selected.archived && offOnly ? "info" : "warning"}>
                  {blocker}
                  {/* The release of Produção is the company's, not the project's access; and the
                      access of an archived company is not edited. */}
                  {productionBlocker || selected.archived ? null : (
                    <>
                      {" "}
                      <SectionLink org={org} projectId={projectId} section="projects">
                        Editar o acesso em Empresas e acesso
                      </SectionLink>
                    </>
                  )}
                </Callout>
              </div>
            ) : null}
          </div>
        ) : (
          <EmptyState
            icon="building"
            headingLevel={3}
            title="O projeto ainda não tem empresas concedidas"
            actions={
              <SectionLink org={org} projectId={projectId} section="projects">
                Conceder acesso em Empresas e acesso
              </SectionLink>
            }
          />
        )}
      </Card>
      {selected && (!blocker || offOnly) ? (
        <EndpointList
          key={`${selected.companyId}:${selected.version}:${environment}`}
          org={org}
          projectId={projectId}
          grant={selected}
          environment={environment}
          offOnly={offOnly}
          // The server refuses to list the deliveries of a withdrawn Produção.
          history={!withdrawn}
        />
      ) : null}
    </>
  );
}
function EndpointList({
  org,
  projectId,
  grant,
  environment,
  offOnly,
  history,
}: {
  org: Organization;
  projectId: Id<"projects">;
  grant: Grant;
  environment: ProductEnvironment;
  /** The destinations are only switched off and deleted (#1040). */
  offOnly: boolean;
  /** The server serves the deliveries of this company and environment. */
  history: boolean;
}) {
  const { confirmed, environment: deploymentEnvironment } = useDeployment();
  const scope = {
    organizationId: org.id,
    projectId,
    companyId: grant.companyId,
    environment,
  };
  // No fiscal-scoped query leaves before the deployment confirms its environment.
  const endpoints = useQuery(api.webhooks.list, confirmed ? scope : "skip");
  const search = useSearch({ strict: false }),
    navigate = useNavigate();
  const selected = search.endpoint;
  function setSelected(endpoint?: string) {
    void navigate({
      to: "/app/$organizationSlug/developer/$developerSection/$projectId",
      params: { organizationSlug: org.slug, developerSection: "webhooks", projectId },
      search: {
        company: grant.companyId,
        endpoint,
        env: environment === deploymentEnvironment ? undefined : environment,
      },
    });
  }
  const [creating, setCreating] = useState(false);
  // The destination being deleted, then deleted: while the server answers, the list may lose it
  // before the selection is cleared, and that is not an unavailable destination.
  const [removal, setRemoval] = useState<Removal | null>(null);
  function onRemoval(next: Removal | null) {
    setRemoval(next);
    if (next?.done) setSelected();
  }
  // The detail, its button and its dialog leave with the deleted destination: the focus goes to
  // the notice that says what happened.
  const removedNotice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (removal?.done) removedNotice.current?.focus();
  }, [removal]);
  const endpoint = endpoints?.find((e) => e.id === selected);
  // Same rule the server applies when the endpoint is saved and before each delivery.
  const available = webhookEvents.filter((e) => grant.scopes.includes(webhookEventScope(e)));
  const eventsBlocker = offOnly ? "" : webhookEventsBlocker(available);
  if (!endpoints) return <SkeletonBlock label="Carregando destinos…" />;
  const columns: Array<Column<Endpoint>> = [
    {
      key: "name",
      header: "Destino",
      primary: true,
      cell: (e) => (
        <Button
          size="sm"
          variant={selected === e.id ? "secondary" : "ghost"}
          aria-pressed={selected === e.id}
          onClick={() => {
            setCreating(false);
            setRemoval(null);
            setSelected(e.id);
          }}
        >
          {e.name}
        </Button>
      ),
    },
    { key: "url", header: "URL", cell: (e) => <span className="ui-mono">{e.url}</span> },
    {
      key: "state",
      header: "Situação",
      cell: (e) => <EndpointState endpoint={e} />,
    },
  ];
  return (
    <>
      <Card
        title="Destinos"
        description={`URLs HTTPS que recebem os eventos de ${grant.name}.`}
        actions={
          offOnly ? null : (
            <Button
              variant="primary"
              icon="plus"
              disabled={creating || Boolean(eventsBlocker)}
              aria-describedby={eventsBlocker ? "webhook-events-blocker" : undefined}
              onClick={() => {
                setSelected();
                setRemoval(null);
                setCreating(true);
              }}
            >
              Novo destino
            </Button>
          )
        }
        flush
      >
        {eventsBlocker ? (
          <div className="gestao-body">
            <DisabledReason id="webhook-events-blocker">
              {eventsBlocker}{" "}
              <SectionLink org={org} projectId={projectId} section="projects">
                Editar o acesso em Empresas e acesso
              </SectionLink>
            </DisabledReason>
          </div>
        ) : null}
        {removal?.done ? (
          <div ref={removedNotice} tabIndex={-1} className="gestao-body">
            <Callout tone="success" role="status">
              Destino {removal.name} excluído. Ele não recebe mais eventos e as entregas pendentes
              não serão enviadas.
            </Callout>
          </div>
        ) : null}
        <DataTable
          label="Destinos"
          columns={columns}
          rows={endpoints}
          rowKey={(e) => e.id}
          empty={
            <EmptyState
              icon="layers"
              headingLevel={3}
              title="Nenhum destino cadastrado para esta empresa"
              description={
                offOnly
                  ? undefined
                  : "Cadastre a URL que recebe os eventos e envie um teste sintético."
              }
            />
          }
        />
      </Card>
      {creating && !offOnly ? (
        <EndpointForm
          key="create"
          scope={scope}
          available={available}
          close={() => setCreating(false)}
        />
      ) : null}
      {selected && !endpoint && selected !== removal?.id ? (
        <Callout tone="warning" role="alert">
          Destino indisponível para esta empresa e projeto.
        </Callout>
      ) : null}
      {endpoint ? (
        <EndpointDetail
          key={endpoint.id}
          org={org}
          endpoint={endpoint}
          scope={scope}
          available={available}
          offOnly={offOnly}
          history={history}
          onRemoval={onRemoval}
        />
      ) : null}
    </>
  );
}
type Removal = { id: Id<"webhookEndpoints">; name: string; done: boolean };
type Scope = {
  organizationId: Id<"organizations">;
  projectId: Id<"projects">;
  companyId: Id<"companies">;
  environment: ProductEnvironment;
};
export function EndpointForm({
  scope,
  endpoint: currentEndpoint,
  available,
  close,
  nested = false,
}: {
  scope: Scope;
  endpoint?: Endpoint;
  available: readonly WebhookEventType[];
  close: () => void;
  nested?: boolean;
}) {
  // The version must describe the draft being edited, not a later live update.
  const [endpoint] = useState(currentEndpoint);
  const create = useMutation(api.webhooks.create),
    update = useMutation(api.webhooks.update);
  const [events, setEvents] = useState<WebhookEventType[]>(() =>
    endpoint ? endpoint.events.filter((event) => available.includes(event)) : [...available],
  );
  const { secret, discard, receive } = useSecretOnce();
  const { guard, dialog } = useRecentLogin();
  const formId = endpoint ? "webhook-edit" : "webhook-create";
  const { busy, error, run } = useAsyncAction((failure) =>
    fields.place(
      errorField(failure) === "url" ? `${formId}-url` : undefined,
      webhookError(failure, "save"),
    ),
  );
  const fields = useFieldErrors(busy);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const missing = {
      [`${formId}-name`]: "Informe o nome do destino.",
      [`${formId}-url`]: urlRefused,
    };
    if (fields.refuse(invalidFields(event.currentTarget, missing))) return;
    const form = new FormData(event.currentTarget),
      input = { name: formText(form, "name"), url: formText(form, "url"), events };
    await (endpoint
      ? run(
          () =>
            guard(() =>
              update({
                ...input,
                endpointId: endpoint.id,
                expectedVersion: endpoint.version,
                active: endpoint.active,
              }),
            ),
          { done: close },
        )
      : run(() => receive(async () => (await guard(() => create({ ...scope, ...input }))).secret)));
  }
  return (
    <Card
      title={endpoint ? "Editar destino" : "Novo destino"}
      headingLevel={nested ? 3 : 2}
      flat={nested}
      actions={
        <Button
          variant="ghost"
          icon="close"
          onClick={() => {
            discard();
            close();
          }}
        >
          Fechar
        </Button>
      }
    >
      {dialog}
      {secret ? (
        <OneTimeSecret
          id="webhook-secret"
          label="Segredo do webhook"
          value={secret}
          created="Destino criado."
          onDone={() => {
            discard();
            close();
          }}
        />
      ) : (
        <form className="ui-form" onSubmit={submit} aria-busy={busy} {...fields.props}>
          <div className="gestao-grid gestao-grid--even">
            <FormField
              id={`${formId}-name`}
              label="Nome do destino"
              error={fields.errors[`${formId}-name`]}
            >
              <Input
                {...fields.control(`${formId}-name`)}
                name="name"
                required
                maxLength={100}
                defaultValue={endpoint?.name}
                disabled={busy}
              />
            </FormField>
            <FormField
              id={`${formId}-url`}
              label="URL HTTPS"
              help="Porta 443, sem credenciais ou parâmetros. A conexão valida o endereço público a cada tentativa."
              error={fields.errors[`${formId}-url`]}
            >
              <Input
                {...fields.control(`${formId}-url`, true)}
                name="url"
                type="url"
                required
                maxLength={2048}
                placeholder="https://seu-sistema.com.br/webhooks"
                defaultValue={endpoint?.url}
                disabled={busy}
              />
            </FormField>
          </div>
          <fieldset className="gestao-fieldset" disabled={busy}>
            <legend>Eventos recebidos</legend>
            <div className="gestao-choices">
              {available.map((e) => (
                <Checkbox
                  key={e}
                  label={labels[e]}
                  checked={events.includes(e)}
                  onChange={(v) =>
                    setEvents(
                      v.target.checked ? [...events, e] : events.filter((item) => item !== e),
                    )
                  }
                />
              ))}
            </div>
          </fieldset>
          <Feedback error={error} />
          <div className="gestao-submit">
            <Button
              type="submit"
              variant="primary"
              loading={busy}
              loadingLabel="Salvando…"
              disabled={!events.length}
              aria-describedby={events.length ? undefined : `${formId}-events`}
            >
              {endpoint ? "Salvar destino" : "Criar destino"}
            </Button>
            {events.length ? null : (
              <DisabledReason id={`${formId}-events`}>Marque pelo menos um evento.</DisabledReason>
            )}
          </div>
        </form>
      )}
    </Card>
  );
}
export function EndpointDetail({
  org,
  endpoint,
  scope,
  available,
  offOnly = false,
  history = true,
  onRemoval,
}: {
  org: Organization;
  endpoint: Endpoint;
  scope: Scope;
  available: readonly WebhookEventType[];
  offOnly?: boolean;
  history?: boolean;
  onRemoval: (removal: Removal | null) => void;
}) {
  const test = useMutation(api.webhooks.test),
    update = useMutation(api.webhooks.update),
    remove = useMutation(api.webhooks.remove);
  const [editing, setEditing] = useState(false),
    [rotating, setRotating] = useState(false),
    [notice, setNotice] = useState(""),
    [confirmOff, setConfirmOff] = useState(false),
    [confirmRemove, setConfirmRemove] = useState(false);
  // The refusal is read for the action that ran: the test and the switch refuse different fields.
  const acting = useRef<WebhookAction>("test");
  const { busy, error, run, clearError } = useAsyncAction((failure) =>
    webhookError(failure, acting.current),
  );
  const area = useRef<HTMLDivElement>(null);
  function act(kind: "test" | "toggle" | "confirm") {
    setNotice("");
    acting.current = kind === "test" ? "test" : "save";
    if (kind === "test")
      return run(() => test({ endpointId: endpoint.id, key: crypto.randomUUID() }), {
        done: (result) =>
          setNotice(
            `Teste sintético enfileirado. Evento ${result.eventId}. Acompanhe o resultado abaixo.`,
          ),
      });
    // Saving the destination as it is pins the access in force again (the server's rule).
    const active = kind === "confirm" || !endpoint.active;
    // The confirmation shows its own failure; the page shows the others.
    return run(
      () =>
        update({
          endpointId: endpoint.id,
          expectedVersion: endpoint.version,
          active,
          name: endpoint.name,
          url: endpoint.url,
          events: endpoint.events,
        }),
      {
        quiet: !active,
        ...(kind === "confirm"
          ? {
              done: () =>
                setNotice(
                  "Destino confirmado. Os eventos novos voltam a ser entregues; reenvie no histórico as entregas pausadas que ainda interessam.",
                ),
            }
          : {}),
      },
    );
  }
  /**
   * The list hears about the deletion before and after it: the subscription drops the destination
   * as soon as the server commits, which unmounts this detail, so the result is not left to it.
   */
  async function removeEndpoint() {
    setNotice("");
    acting.current = "remove";
    const removal = { id: endpoint.id, name: endpoint.name };
    onRemoval({ ...removal, done: false });
    const failure = await run(
      async () => {
        await remove({ endpointId: endpoint.id, expectedVersion: endpoint.version });
        onRemoval({ ...removal, done: true });
      },
      { quiet: true },
    );
    if (failure) onRemoval(null);
    return failure;
  }
  const testReason =
    offOnly || endpoint.state === "active"
      ? ""
      : endpoint.state === "disabled"
        ? "Ative o destino para enviar um teste."
        : endpoint.state === "needs_confirmation"
          ? "Confirme o destino para enviar um teste."
          : "O projeto não tem acesso a esta empresa para entregar eventos.";
  return (
    <div ref={area} tabIndex={-1} className="gestao-stack">
      <Card
        title={endpoint.name}
        label="Detalhe do destino"
        actions={<EndpointState endpoint={endpoint} />}
      >
        <div className="ui-stack">
          {/* `offOnly`: the company's card above already says why it stopped. */}
          {offOnly ? null : endpoint.state === "needs_confirmation" ? (
            <Callout
              tone="warning"
              title="Destino parado"
              actions={
                <Button variant="primary" disabled={busy} onClick={() => void act("confirm")}>
                  Confirmar destino
                </Button>
              }
            >
              O acesso do projeto a esta empresa foi revogado e concedido de novo, ou o projeto foi
              desativado e reativado. O destino não recebe eventos até alguém confirmá-lo.
            </Callout>
          ) : endpoint.state === "access_revoked" ? (
            <Callout tone="warning">
              {/* Out of cold custody the listing itself is refused without this access, so this
                  shows mostly for an archived or closing organization: the text names both. */}
              Este destino não recebe eventos: o acesso do projeto a esta empresa foi retirado, ou a
              organização está arquivada ou encerrada. Confira o acesso em{" "}
              <SectionLink org={org} projectId={scope.projectId} section="projects">
                Empresas e acesso
              </SectionLink>
              .
            </Callout>
          ) : endpoint.refusedEvents.length ? (
            <Callout tone="warning" title="Eventos sem permissão">
              O projeto não tem mais a permissão destes eventos, que não são entregues:{" "}
              {endpoint.refusedEvents.map((e) => labels[e]).join(", ")}. Devolva a permissão em{" "}
              <SectionLink org={org} projectId={scope.projectId} section="projects">
                Empresas e acesso
              </SectionLink>
              {endpoint.refusedEvents.length < endpoint.events.length
                ? " ou edite o destino e salve, para deixar de assiná-los."
                : " ou desative o destino."}
            </Callout>
          ) : null}
          <DescriptionList
            items={[
              { term: "URL", value: <span className="ui-mono">{endpoint.url}</span> },
              {
                term: "Segredo",
                value: `Versão ${endpoint.secretVersion}${endpoint.previousUntil ? ` · Coexistência até ${date(endpoint.previousUntil)}` : ""}`,
              },
              { term: "Eventos", value: endpoint.events.map((e) => labels[e]).join(" · ") },
            ]}
          />
          <div className="ui-actions">
            {offOnly ? null : (
              <>
                <Button
                  variant="primary"
                  disabled={busy || Boolean(testReason)}
                  aria-describedby={testReason ? `test-${endpoint.id}` : undefined}
                  onClick={() => void act("test")}
                >
                  Enviar teste sintético
                </Button>
                <Button
                  disabled={busy}
                  aria-expanded={editing}
                  onClick={() => setEditing(!editing)}
                >
                  Editar destino
                </Button>
                <Button
                  disabled={busy}
                  aria-expanded={rotating}
                  onClick={() => setRotating(!rotating)}
                >
                  Rotacionar segredo
                </Button>
              </>
            )}
            {offOnly && !endpoint.active ? null : (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  clearError();
                  if (endpoint.active) setConfirmOff(true);
                  else void act("toggle");
                }}
              >
                {endpoint.active ? "Desativar destino" : "Ativar destino"}
              </Button>
            )}
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                clearError();
                setConfirmRemove(true);
              }}
            >
              Excluir destino
            </Button>
          </div>
          {testReason ? (
            <DisabledReason id={`test-${endpoint.id}`}>{testReason}</DisabledReason>
          ) : null}
          <Feedback error={error} />
          {notice ? (
            <Callout tone="success" role="status">
              {notice}
            </Callout>
          ) : null}
          {editing && !offOnly ? (
            <EndpointForm
              nested
              scope={scope}
              endpoint={endpoint}
              available={available}
              close={() => setEditing(false)}
            />
          ) : null}
          {rotating && !offOnly ? (
            <Rotation endpoint={endpoint} close={() => setRotating(false)} />
          ) : null}
        </div>
      </Card>
      <ConfirmDialog
        open={confirmOff}
        onOpenChange={setConfirmOff}
        title={`Desativar ${endpoint.name}?`}
        description={`As entregas pendentes ficam pausadas e novos eventos não são enviados a este destino até ${offOnly ? "ele ser ativado" : "você ativá-lo"} de novo.`}
        confirmLabel="Desativar destino"
        cancelLabel="Manter ativo"
        busyLabel="Desativando…"
        onConfirm={() => act("toggle")}
        returnFocusTo={() => area.current}
      />
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={`Excluir ${endpoint.name}?`}
        description="O destino para de receber eventos, as entregas pendentes não serão enviadas e o segredo de assinatura é apagado. A exclusão não pode ser desfeita; o histórico de entregas continua na auditoria e na API."
        confirmLabel="Excluir destino"
        cancelLabel="Manter destino"
        busyLabel="Excluindo…"
        onConfirm={removeEndpoint}
        returnFocusTo={() => area.current}
      />
      {history ? (
        <DeliveryHistory
          org={org}
          endpointId={endpoint.id}
          endpointState={endpoint.state}
          offOnly={offOnly}
        />
      ) : null}
    </div>
  );
}
export function Rotation({ endpoint, close }: { endpoint: Endpoint; close: () => void }) {
  const rotate = useMutation(api.webhooks.rotate);
  const { secret, discard, receive } = useSecretOnce();
  const { guard, dialog } = useRecentLogin();
  const { busy, error, run } = useAsyncAction((failure) => webhookError(failure, "rotate"));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await run(() =>
      receive(async () => {
        const result = await guard(() =>
          rotate({
            endpointId: endpoint.id,
            expectedVersion: endpoint.version,
            overlapMs: Number(form.get("overlap")),
          }),
        );
        return result.secret;
      }),
    );
  }
  return (
    <Card title="Trocar segredo" headingLevel={3} flat>
      {dialog}
      {secret ? (
        <OneTimeSecret
          id="webhook-secret"
          label="Segredo do webhook"
          value={secret}
          created="Segredo trocado."
          onDone={() => {
            discard();
            close();
          }}
        />
      ) : (
        <form className="ui-form" onSubmit={submit} aria-busy={busy}>
          <FormField
            id="webhook-overlap"
            label="Coexistência com o segredo anterior"
            help="Atualize o receptor antes do fim da janela. Durante a coexistência, as entregas levam as duas assinaturas."
          >
            <Select
              {...controlProps("webhook-overlap", undefined, true)}
              name="overlap"
              defaultValue="3600000"
              disabled={busy}
            >
              <option value="0">Substituir imediatamente</option>
              <option value="3600000">1 hora</option>
              <option value="86400000">24 horas</option>
            </Select>
          </FormField>
          <Feedback error={error} />
          <div className="ui-actions">
            <Button type="submit" variant="primary" loading={busy} loadingLabel="Gerando…">
              Confirmar rotação
            </Button>
            <Button variant="ghost" onClick={close} disabled={busy}>
              Cancelar
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
function DeliveryHistory({
  org,
  endpointId,
  endpointState,
  offOnly,
}: {
  org: Organization;
  endpointId: Id<"webhookEndpoints">;
  endpointState: Endpoint["state"];
  offOnly: boolean;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.webhooks.deliveries,
    { endpointId },
    { initialNumItems: 20 },
  );
  return (
    <Card
      title="Histórico de entregas"
      description="O receptor deve deduplicar pelo eventId e ignorar versões antigas. A ordem de chegada não é garantida."
      flush
    >
      {status === "LoadingFirstPage" ? (
        <div className="gestao-body">
          <SkeletonBlock label="Carregando histórico…" />
        </div>
      ) : results.length ? (
        <ul className="gestao-list">
          {results.map((d) => (
            <DeliveryRow
              key={d.id}
              org={org}
              delivery={d}
              endpointState={endpointState}
              offOnly={offOnly}
            />
          ))}
        </ul>
      ) : (
        <EmptyState
          icon="inbox"
          headingLevel={3}
          title="Nenhuma entrega"
          description={offOnly ? undefined : "Envie um teste sintético para conferir o destino."}
        />
      )}
      <div className="gestao-footer">
        <More list="entregas" status={status} results={results} loadMore={loadMore} />
      </div>
    </Card>
  );
}
/**
 * Why a delivery the server would otherwise resend is not offered (#1010). `canRetry` already
 * decides, with the destination's switch; this only names the cause.
 */
function retryBlocker(d: Delivery, endpointState: Endpoint["state"]) {
  if (d.canRetry || !["retry_wait", "failed", "paused", "delivered"].includes(d.state)) return "";
  // The limit first: switching the destination on does not bring a spent resend back.
  if (d.resends >= MAX_RESENDS) return `Os ${MAX_RESENDS} reenvios desta entrega já foram usados.`;
  if (endpointState === "disabled") return "Ative o destino para reenviar esta entrega.";
  if (endpointState === "needs_confirmation")
    return "Confirme o destino para reenviar esta entrega.";
  return "";
}
export function DeliveryRow({
  org,
  delivery: d,
  endpointState,
  offOnly = false,
}: {
  org: Organization;
  delivery: Delivery;
  endpointState: Endpoint["state"];
  /** No resend is offered (#1040). */
  offOnly?: boolean;
}) {
  const retry = useMutation(api.webhooks.retry);
  const [expanded, setExpanded] = useState(false),
    [confirm, setConfirm] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const attempts = useQuery(api.webhooks.attempts, expanded ? { deliveryId: d.id } : "skip");
  async function resend() {
    try {
      await retry({ deliveryId: d.id, expectedGeneration: d.generation, key: crypto.randomUUID() });
      return "";
    } catch (e) {
      return webhookError(e, "retry");
    }
  }
  const [tone, state] = states[d.state];
  const blocked = offOnly ? "" : retryBlocker(d, endpointState);
  const kind = d.type === "webhook.test" ? "Teste sintético" : labels[d.type as WebhookEventType];
  // Two deliveries may share the type and the second they were created; never the event.
  const about = `${kind}, ${date(d.createdAt)}, evento ${d.eventId}`;
  return (
    <li ref={row} tabIndex={-1}>
      <div className="gestao-row">
        <p className="gestao-row__title">
          <span>{kind}</span>
          <StatusBadge tone={tone}>{state}</StatusBadge>
        </p>
        <div className="ui-actions">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Ocultar tentativas " : "Ver tentativas "}
            <span className="ui-visually-hidden">de {about}</span>
          </Button>
          {d.canRetry && !offOnly ? (
            <Button size="sm" onClick={() => setConfirm(true)}>
              {"Reenviar entrega "}
              <span className="ui-visually-hidden">de {about}</span>
            </Button>
          ) : null}
        </div>
      </div>
      <p className="gestao-meta">
        {d.attempts} {plural(d.attempts, "tentativa", "tentativas")} · {date(d.createdAt)} · Versão{" "}
        {d.resourceVersion} · Próxima tentativa: {date(d.nextAttemptAt)}
        {d.durationMs !== null ? ` · Duração ${d.durationMs} ms` : ""}
        {d.httpStatus !== null ? ` · HTTP ${d.httpStatus}` : ""}
      </p>
      <p className="gestao-meta">
        Evento <code>{d.eventId}</code> · Referência de suporte <code>{d.id}</code>
      </p>
      {blocked ? <DisabledReason>{blocked}</DisabledReason> : null}
      {d.code === "DELIVERY_DISABLED" ? (
        <Callout tone="info">
          O envio está desativado neste ambiente. O teste foi registrado e pode ser reenviado quando
          a operação habilitar o transporte.
        </Callout>
      ) : isUsageCode(d.code) ? (
        <UsageErrorNotice tone="warning" code={d.code} org={org} />
      ) : d.code && d.state !== "delivered" ? (
        <Callout tone="warning">{deliveryCause(d.code, d.state)}</Callout>
      ) : null}
      {expanded ? (
        attempts ? (
          <ol className="gestao-list" aria-label="Tentativas">
            {attempts.map((a) => (
              <li key={a.number} className="gestao-meta">
                Tentativa {a.number} · {date(a.startedAt)} · {attemptLabel(a.code)}
                {a.durationMs !== null ? ` · ${a.durationMs} ms` : ""}
              </li>
            ))}
          </ol>
        ) : (
          <SkeletonBlock label="Carregando tentativas…" lines={2} />
        )
      ) : null}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        tone="primary"
        title="Reenviar a entrega?"
        description="O receptor pode receber o mesmo evento novamente. Confirmar reenvio?"
        confirmLabel="Confirmar reenvio"
        busyLabel="Reenviando…"
        onConfirm={resend}
        returnFocusTo={() => row.current}
      />
    </li>
  );
}
