import { useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { ErrorBoundary } from "../lib/route-errors";
import { focusLost } from "../lib/screen";
import { usePaginatedQuery, useQuery } from "../lib/convex-query";
import { More, useFilledPage } from "../lib/load-more";
import { useOpenForm } from "../lib/open-form";
import {
  STRIPE_CONNECTIONS_PAGE_SIZE,
  issuanceReleaseArgs,
  stripeConnectionsArgs,
} from "../lib/page-queries";
import { useScreenEnvironment } from "../lib/screen-environment";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import type { Organization } from "../organizations/organizations";
import { Feedback, SectionLink } from "../projects/project-sections";
import { scopeLabels } from "../projects/integration-controls";
import { Button } from "../ui/button";
import { DataTable, type Column } from "../ui/data-table";
import { FormField, Select } from "../ui/form";
import {
  Callout,
  Card,
  DisabledReason,
  EmptyState,
  SkeletonBlock,
  StatusBadge,
  type Tone,
} from "../ui/layout";
import {
  connectionStatus,
  environmentLabels,
  errorMessages,
  marketLabels,
  stopReason,
  type Connection,
} from "./stripe-shared";
import { ConfigForm, configOf } from "./stripe-config";
import { DataGuide, SetupGuide } from "./stripe-setup";
import { EventList } from "./stripe-events";

/**
 * Conexão Stripe (ADR 0006): o Stripe chama a plataforma direto e cada cobrança paga vira uma
 * emissão NFS-e da empresa, sob a concessão do projeto. O servidor valida tudo; aqui ficam o
 * passo a passo, a configuração e os eventos recebidos.
 */
// The connection itself (list, creation and detail) lives here; the setup guide, the
// configuration, the events and the taker correction have their own modules.

type Grant = FunctionReturnType<typeof api.projects.companies>["page"][number];
const MANAGERS: readonly string[] = ["owner", "admin"];
// The configuration's switch as the server issues by it, not as stored (#1008).
const configurationStates: Record<Connection["state"], { tone: Tone; label: string }> = {
  active: { tone: "success", label: "Ativa" },
  disabled: { tone: "neutral", label: "Desativada" },
  needs_confirmation: { tone: "warning", label: "Precisa confirmar" },
  access_revoked: { tone: "warning", label: "Sem acesso" },
};

/** What is missing for a connection in `environment`; `own` false is the site's Produção. */
function noCompanyReason(grants: Grant[], environment: Connection["environment"], own: boolean) {
  const production = environment === "production";
  const active = grants.some((g) => g.archived) ? " ativa" : "";
  // It may hold the scope in the Sandbox, and the server still refuses it.
  const real = grants.some((g) => g.kind === "demonstration") ? ", fora a de demonstração," : "";
  const release =
    production && !own
      ? " A conexão de Produção também exige a emissão real ativada na empresa, em Emissões NFS-e."
      : "";
  return `Nenhuma empresa${active} deste projeto${real} tem ${scopeLabels["documents:issue"]} (documents:issue) ${production ? "em Produção" : "no Sandbox"}.${release}`;
}

// ---------------------------------------------------------------------------------------------

export function StripeConnections({
  org,
  projectId,
  contextKey,
  grants,
}: {
  org: Organization;
  projectId: Id<"projects">;
  contextKey: string;
  grants: Grant[];
}) {
  const list = useFilledPage(
    usePaginatedQuery(api.stripe.listConnections, stripeConnectionsArgs({ org }, projectId), {
      initialNumItems: STRIPE_CONNECTIONS_PAGE_SIZE,
    }),
  );
  const connections = list.results;
  const [selectedId, setSelectedId] = useState<string>(),
    [creating, setCreating] = useState(false);
  const createRef = useRef<HTMLButtonElement>(null);
  const manager = MANAGERS.includes(org.role);
  // A new connection is born in the environment chosen in the shell, like an API key (#1516).
  const { environment, own } = useScreenEnvironment();
  // An archived company (#1040) takes no new connection, and the demonstration one never issues.
  const issuing = grants.filter(
    (g) =>
      !g.archived &&
      g.kind !== "demonstration" &&
      g.scopes.includes("documents:issue") &&
      g.environments.includes(environment),
  );
  const createReason = !manager
    ? "Só proprietários e administradores criam conexões Stripe, porque a conexão emite nota sozinha."
    : !issuing.length
      ? noCompanyReason(grants, environment, own)
      : "";
  const open = creating && !createReason;
  useOpenForm(open, "stripe-company", () => createRef.current);
  const selected = open
    ? undefined
    : (connections.find((c) => c.id === selectedId) ?? connections[0]);
  const company = (id: string) =>
    grants.find((g) => g.companyId === id)?.name ?? "Empresa sem concessão";
  const columns: Array<Column<Connection>> = [
    {
      key: "name",
      header: "Conexão",
      primary: true,
      cell: (c) => (
        <Button
          size="sm"
          variant={selected?.id === c.id ? "secondary" : "ghost"}
          aria-pressed={selected?.id === c.id}
          onClick={() => {
            setCreating(false);
            setSelectedId(c.id);
          }}
        >
          {c.name}
        </Button>
      ),
    },
    { key: "company", header: "Empresa", cell: (c) => company(c.companyId) },
    { key: "environment", header: "Ambiente", cell: (c) => environmentLabels[c.environment] },
    { key: "market", header: "Vende para", cell: (c) => marketLabels[c.config.market] },
    {
      key: "state",
      header: "Situação",
      cell: (c) => {
        const status = connectionStatus(c);
        return <StatusBadge tone={status.tone}>{status.label}</StatusBadge>;
      },
    },
  ];
  return (
    <>
      <Card
        title="Stripe"
        description="Emita NFS-e a cada cobrança paga no Stripe. O Stripe chama a plataforma direto: o seu sistema não precisa escutar o Stripe nem guardar os dados fiscais do cliente."
        actions={
          <Button
            ref={createRef}
            variant="primary"
            icon="plus"
            disabled={creating || Boolean(createReason)}
            aria-describedby={createReason ? "stripe-create-reason" : undefined}
            onClick={() => setCreating(true)}
          >
            Nova conexão
          </Button>
        }
        flush
      >
        {createReason ? (
          <div className="gestao-body">
            <DisabledReason id="stripe-create-reason">
              {createReason}{" "}
              {manager ? (
                <SectionLink org={org} projectId={projectId} section="projects">
                  Editar o acesso em Empresas e acesso
                </SectionLink>
              ) : null}
            </DisabledReason>
          </div>
        ) : null}
        {list.status === "LoadingFirstPage" ? (
          <div className="gestao-body">
            <SkeletonBlock label="Carregando conexões…" />
          </div>
        ) : (
          <DataTable
            label="Conexões Stripe"
            columns={columns}
            rows={connections}
            rowKey={(c) => c.id}
            empty={
              <EmptyState
                icon="layers"
                headingLevel={3}
                title="Nenhuma conexão Stripe neste projeto"
                description="Crie uma conexão para uma empresa; o passo a passo mostra o que fazer no painel do Stripe."
              />
            }
          />
        )}
        <div className="gestao-footer">
          <More list="conexões" {...list} />
        </div>
      </Card>
      {open ? (
        <ErrorBoundary
          fallback={
            <Feedback error="Não foi possível carregar o perfil NFS-e ou a emissão real da empresa." />
          }
        >
          <CreateConnection
            key={environment}
            org={org}
            projectId={projectId}
            contextKey={contextKey}
            grants={issuing}
            close={(id) => {
              setCreating(false);
              if (id) setSelectedId(id);
            }}
          />
        </ErrorBoundary>
      ) : null}
      {selected ? (
        <ConnectionDetail
          key={selected.id}
          org={org}
          contextKey={contextKey}
          connection={selected}
          grant={grants.find((g) => g.companyId === selected.companyId)}
          manager={manager}
        />
      ) : null}
    </>
  );
}

function CreateConnection({
  org,
  projectId,
  contextKey,
  grants,
  close,
}: {
  org: Organization;
  projectId: Id<"projects">;
  contextKey: string;
  grants: Grant[];
  close: (id?: string) => void;
}) {
  const create = useMutation(api.stripe.createConnection);
  const [companyId, setCompanyId] = useState<string>(grants[0]?.companyId ?? "");
  // The parent opens the form only with a company to offer.
  const grant = grants.find((g) => g.companyId === companyId) ?? grants[0]!;
  const { environment, confirmed, own } = useScreenEnvironment();
  const production = environment === "production";
  // Produção may be granted to the company for a capture alone: the connection needs the issuance.
  const site = production && !own;
  const release = useQuery(
    api.issuanceFiscal.status,
    site && confirmed
      ? issuanceReleaseArgs({ organizationId: org.id, companyId: grant.companyId })
      : "skip",
  );
  const from = own ? "" : ", o ambiente escolhido na lateral";
  return (
    <Card
      title="Nova conexão Stripe"
      description="Uma conexão liga este projeto e uma empresa a um endpoint de webhook do Stripe."
      actions={
        <Button variant="ghost" icon="close" onClick={() => close()}>
          Fechar
        </Button>
      }
    >
      <div className="ui-stack">
        <FormField id="stripe-company" label="Empresa que emite">
          <Select
            id="stripe-company"
            value={grant.companyId}
            onChange={(e) => setCompanyId(e.target.value)}
          >
            {grants.map((g) => (
              <option key={g.companyId} value={g.companyId}>
                {g.name}
              </option>
            ))}
          </Select>
        </FormField>
        {!confirmed || (site && !release) ? (
          <SkeletonBlock label="Conferindo o ambiente da conexão…" />
        ) : site && release?.state !== "released" ? (
          <Callout tone="warning">{errorMessages.ISSUANCE_PRODUCTION_DISABLED}</Callout>
        ) : (
          <>
            {production ? (
              <Callout tone="warning" title="Conexão de Produção">
                A conexão nasce em Produção{from}. Com o segredo do Stripe salvo, cada cobrança real
                desta configuração pode gerar sozinha uma NFS-e com validade fiscal, enquanto a
                emissão real da empresa valer. Eventos de teste são ignorados.
              </Callout>
            ) : (
              <Callout tone="info" title="Conexão do Sandbox">
                A conexão nasce no Sandbox, o ambiente escolhido na lateral. A emissão é simulada,
                sem validade fiscal, também para cobranças reais do Stripe. Para uma conexão de
                Produção, troque o ambiente na lateral.
              </Callout>
            )}
            <ConfigForm
              key={grant.companyId}
              org={org}
              contextKey={contextKey}
              companyId={grant.companyId}
              grantScopes={grant.scopes}
              editable
              submitLabel="Criar conexão"
              onSubmit={async (d) => {
                const result = await create({
                  organizationId: org.id,
                  projectId,
                  companyId: grant.companyId,
                  environment,
                  ...(d.startDay ? { startDay: d.startDay } : {}),
                  name: d.name,
                  config: configOf(d),
                });
                close(result.id);
              }}
            />
          </>
        )}
      </div>
    </Card>
  );
}

function ConnectionDetail({
  org,
  contextKey,
  connection,
  grant,
  manager,
}: {
  org: Organization;
  contextKey: string;
  connection: Connection;
  grant: Grant | undefined;
  manager: boolean;
}) {
  const update = useMutation(api.stripe.updateConnection);
  const archived = !!grant?.archived;
  // Kept here, by the version saved: the form remounts with it, and another save outdates it.
  const [saved, setSaved] = useState<number>();
  const notice = useRef<HTMLDivElement>(null);
  const confirmed = saved !== undefined && connection.version <= saved;
  useEffect(() => {
    // The button that had the focus left with the form.
    if (confirmed && focusLost()) notice.current?.focus({ preventScroll: true });
  }, [confirmed, connection.version]);
  return (
    <div className="gestao-stack">
      {archived ? (
        <Callout tone="info" title="Empresa arquivada">
          As cobranças desta conexão não viram nota enquanto a empresa estiver arquivada.
          {manager && connection.active ? " A conexão ainda pode ser desativada abaixo." : ""}
        </Callout>
      ) : null}
      {grant ? (
        <SetupGuide
          connection={connection}
          manager={manager}
          companyName={grant.name}
          archived={archived}
        />
      ) : (
        <Callout tone="warning">
          A empresa desta conexão não está mais concedida ao projeto. A conexão não emite até a
          concessão voltar e alguém salvar a configuração de novo.
        </Callout>
      )}
      <DataGuide market={connection.config.market} />
      <Card
        title="Configuração"
        description={`${grant?.name ?? "Empresa sem concessão"} · ${environmentLabels[connection.environment]}`}
        actions={
          connection.cancelRefused ? (
            <StatusBadge tone="warning">Falta permissão</StatusBadge>
          ) : (
            <StatusBadge tone={configurationStates[connection.state].tone}>
              {configurationStates[connection.state].label}
            </StatusBadge>
          )
        }
      >
        {connection.state === "needs_confirmation" && !archived ? (
          <Callout tone="warning" title="Conexão parada">
            {stopReason(connection)} Nenhuma nota nova sai até{" "}
            {manager
              ? "você conferir a configuração abaixo e salvá-la com a conexão ativa."
              : "um proprietário ou administrador conferir a configuração e salvá-la de novo."}
          </Callout>
        ) : null}
        {connection.cancelRefused ? (
          <Callout tone="warning" title="O reembolso não cancela a nota">
            A concessão desta empresa não tem mais {scopeLabels["documents:cancel"]}{" "}
            (documents:cancel), e o cancelamento automático é recusado.{" "}
            {manager ? (
              <>
                Devolva a permissão em{" "}
                <SectionLink org={org} projectId={connection.projectId} section="projects">
                  Empresas e acesso
                </SectionLink>{" "}
                ou escolha “Só avisar” abaixo e salve.
              </>
            ) : (
              "Um proprietário ou administrador devolve a permissão em Empresas e acesso ou escolhe “Só avisar” aqui."
            )}
          </Callout>
        ) : null}
        <ErrorBoundary
          resetKey={`${connection.id}:${connection.version}`}
          fallback={<Feedback error="Não foi possível carregar o perfil NFS-e da empresa." />}
        >
          {/* Keyed by version: a save elsewhere (or the secret) reloads the draft with the new version. */}
          <ConfigForm
            key={`${connection.id}:${connection.version}`}
            org={org}
            contextKey={contextKey}
            companyId={connection.companyId}
            connection={connection}
            grantScopes={grant?.scopes ?? []}
            editable={manager}
            archived={archived}
            submitLabel="Salvar configuração"
            onEdit={() => setSaved(undefined)}
            onSubmit={async (d) => {
              const { version } = await update({
                connectionId: connection.id,
                expectedVersion: connection.version,
                name: d.name,
                config: configOf(d),
                active: d.active,
              });
              setSaved(version);
            }}
          />
        </ErrorBoundary>
        <div role="status" tabIndex={-1} ref={notice}>
          {confirmed ? <Callout tone="success">Configuração salva.</Callout> : null}
        </div>
      </Card>
      <ErrorBoundary
        resetKey={`${connection.id}:${connection.version}`}
        fallback={
          <Callout tone="warning">
            Seu acesso não permite ler os eventos desta empresa. Quem lê as emissões da empresa lê
            também os eventos do Stripe.
          </Callout>
        }
      >
        <EventList
          org={org}
          connection={connection}
          archived={archived || connection.reactivated}
        />
      </ErrorBoundary>
    </div>
  );
}
