import { Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { usePaginatedQuery, useQuery } from "../lib/convex-query";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "../organizations/organizations";
import { Feedback, projectSections } from "./project-sections";
import { More } from "../lib/load-more";
import { Button, buttonClass } from "../ui/button";
import { DataTable, type Column } from "../ui/data-table";
import { ConfirmDialog } from "../ui/dialog";
import { FormField, Input, invalidFields, useFieldErrors } from "../ui/form";
import { Card, EmptyState, Page, PageHeader, StatusBadge } from "../ui/layout";
import { TabNav, tabLinkClass } from "../ui/tabs";
import {
  CompanyGrants,
  type GrantDraft,
  type GrantNotice,
  type GrantSelection,
} from "./project-grants";
import { pageSection } from "../lib/route-component";
import { preloadInTurn } from "../lib/when-idle";
import { useAsyncAction } from "../lib/async-action";
import { errorCode } from "../lib/errors";
import {
  organizationDraftScope,
  sendDraft,
  textVersion,
  useFormDraft,
  type DraftValues,
} from "../lib/form-drafts";
import { ShortDraftNotices } from "../lib/short-draft-notices";
import { type Props, type Project, errorText, Loading } from "./project-common";
import {
  KEYS_PAGE_SIZE,
  PROJECTS_PAGE_SIZE,
  STRIPE_CONNECTIONS_PAGE_SIZE,
  firstPageArgs,
  projectArgs,
  projectListArgs,
  projectsListArgs,
  stripeConnectionsArgs,
} from "../lib/page-queries";
import { usePrewarm } from "../lib/prewarm";

// The list opens without the code of the guided setup and of a project's sections (#1022); each one
// travels with the first query of the page that shows it, or once the browser is idle.
const sectionCode = {
  connect: () => import("./connect-system"),
  keys: () => import("./project-keys"),
  webhooks: () => import("../webhooks/webhooks"),
  stripe: () => import("../stripe/stripe"),
  quickstart: () => import("./developer-quickstart"),
};
const ConnectSystem = pageSection(sectionCode.connect, "ConnectSystem");
const Keys = pageSection(sectionCode.keys, "Keys");
const Webhooks = pageSection(sectionCode.webhooks, "Webhooks");
const StripeConnections = pageSection(sectionCode.stripe, "StripeConnections");
const DeveloperQuickstart = pageSection(sectionCode.quickstart, "DeveloperQuickstart");
function useSectionCode(section: string, project: boolean) {
  // A failure shows when the section renders.
  useEffect(() => {
    // The section comes from the address: `in` would also find `toString`.
    if (Object.hasOwn(sectionCode, section))
      sectionCode[section as keyof typeof sectionCode]().catch(() => undefined);
  }, [section]);
  useEffect(() => {
    const { connect, ...sections } = sectionCode;
    return preloadInTurn(project ? Object.values(sections) : [connect]);
  }, [project]);
}

type ProjectRow = FunctionReturnType<typeof api.projects.list>["page"][number];
export function Projects({
  org,
  contextKey,
  projectId,
  section = "projects",
}: Props & { projectId?: string; section?: string }) {
  useSectionCode(section, projectId !== undefined);
  // An unknown section is a missing page, not a permission matter.
  if (!(section === "connect" || projectSections.some(([target]) => target === section)))
    return (
      <Page>
        <div role="alert">
          <PageHeader
            title="Página não encontrada"
            description="Confira o endereço ou escolha uma página no menu da organização."
            actions={
              <Link
                className={buttonClass()}
                to="/app/$organizationSlug"
                params={{ organizationSlug: org.slug }}
                activeOptions={{ exact: true }}
              >
                Voltar à organização
              </Link>
            }
          />
        </div>
      </Page>
    );
  if (!org.capabilities.manageIntegrations)
    return (
      <Page>
        <PageHeader
          title="Página indisponível para seu papel"
          description="Escolha uma das páginas disponíveis no menu da organização."
        />
      </Page>
    );
  if (section === "connect")
    return (
      <Suspense
        fallback={
          <Page>
            <Loading label="Carregando a configuração…" />
          </Page>
        }
      >
        <ConnectSystem
          key={projectId ?? "new"}
          org={org}
          contextKey={contextKey}
          projectId={projectId}
        />
      </Suspense>
    );
  return projectId ? (
    <ProjectContext
      key={projectId}
      org={org}
      contextKey={contextKey}
      projectId={projectId}
      section={section}
    />
  ) : (
    <ProjectList org={org} contextKey={contextKey} section={section} />
  );
}
const noProject: DraftValues<"project-create"> = { name: "", externalReference: "" };
const missingProject = {
  "project-name": "Informe o nome do projeto.",
  "project-reference": "Informe a referência do sistema.",
};
function ProjectList({ org, contextKey, section }: Props & { section: string }) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.projects.list,
    projectsListArgs({ org, contextKey }),
    { initialNumItems: PROJECTS_PAGE_SIZE },
  );
  const create = useMutation(api.projects.create),
    navigate = useNavigate();
  const { busy, error, run } = useAsyncAction((failure) =>
    fields.place(
      errorCode(failure) === "PROJECT_CONFLICT" ? "project-reference" : undefined,
      errorText(failure),
    ),
  );
  const fields = useFieldErrors(busy);
  // What the person typed survives a drop that unmounts the form (#673), only in this tab.
  const draft = useFormDraft("project-create", organizationDraftScope(org), {
    version: 0,
    values: noProject,
  });
  // A send from before the drop, still without an answer: nothing to edit or resend until it comes.
  const waiting = draft.saving && !busy;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || draft.saving || fields.refuse(invalidFields(event.currentTarget, missingProject)))
      return;
    const values = draft.values,
      page = window.location.pathname;
    await run(async () => {
      // Sending again with the same reference and name reopens the project instead of a duplicate.
      const result = await sendDraft(
        draft,
        () => create({ organizationId: org.id, ...values }),
        errorText,
      );
      // Opens the project only if the person still is on this page, even after a remount.
      if (window.location.pathname !== page) return;
      await navigate({
        to: "/app/$organizationSlug/developer/$developerSection/$projectId",
        params: {
          organizationSlug: org.slug,
          developerSection: "projects",
          projectId: result.projectId,
        },
      });
    });
  }
  const columns: Array<Column<ProjectRow>> = [
    {
      key: "name",
      header: "Projeto",
      primary: true,
      cell: (p) => (
        <Link
          className="ui-link"
          to="/app/$organizationSlug/developer/$developerSection/$projectId"
          params={{ organizationSlug: org.slug, developerSection: section, projectId: p.id }}
        >
          {p.name}
        </Link>
      ),
    },
    {
      key: "reference",
      header: "Referência",
      cell: (p) => <span className="ui-mono">{p.externalReference}</span>,
    },
    {
      key: "state",
      header: "Situação",
      cell: (p) => (
        <StatusBadge tone={p.state === "active" ? "success" : "neutral"}>
          {p.state === "active" ? "Ativo" : "Desativado"}
        </StatusBadge>
      ),
    },
  ];
  return (
    <Page>
      <PageHeader
        eyebrow={`Projetos · ${projectSections.find(([target]) => target === section)?.[1] ?? "Projetos"}`}
        title={section === "projects" ? "Projetos" : "Escolha um projeto"}
        description="Um projeto representa um sistema que chama a API. As chaves de API e os webhooks dele só alcançam as empresas, os escopos e os ambientes concedidos ao projeto."
        actions={<ConnectLink org={org} />}
      />
      <div className="gestao-grid">
        <Card
          title="Projetos da organização"
          description="Abra um projeto para conceder empresas, criar chaves e cadastrar webhooks."
          flush
        >
          {status === "LoadingFirstPage" ? (
            <div className="gestao-body">
              <Loading label="Carregando os projetos…" />
            </div>
          ) : (
            <DataTable
              label="Projetos"
              columns={columns}
              rows={results}
              rowKey={(p) => p.id}
              empty={
                <EmptyState
                  icon="code"
                  headingLevel={3}
                  title="Nenhum projeto disponível"
                  description="O percurso guiado cria o projeto, concede as empresas e gera a chave até a primeira chamada. Ou crie só o projeto no formulário ao lado."
                  actions={<ConnectLink org={org} />}
                />
              }
            />
          )}
          <div className="gestao-footer">
            <More list="projetos" status={status} results={results} loadMore={loadMore} />
          </div>
        </Card>
        <Card title="Criar projeto" description="Um projeto por sistema que chama a API.">
          <form className="ui-form" onSubmit={submit} aria-busy={busy || waiting} {...fields.props}>
            <ShortDraftNotices
              draft={{
                ...draft,
                // The fields get other values without a change of their own.
                discard: () => {
                  fields.refuse({});
                  draft.discard();
                },
              }}
              waiting={waiting ? "Aguardando o servidor confirmar a criação do projeto." : null}
            />
            <FormField
              id="project-name"
              label="Nome do projeto"
              error={fields.errors["project-name"]}
            >
              <Input
                {...fields.control("project-name")}
                name="name"
                required
                maxLength={100}
                value={draft.values.name}
                onChange={(event) => draft.edit({ ...draft.values, name: event.target.value })}
                disabled={busy || waiting}
              />
            </FormField>
            {/* The server takes free text (trimmed, up to 80 characters, no control characters). */}
            <FormField
              id="project-reference"
              label="Referência do sistema"
              help="Texto livre de até 80 caracteres, único nesta organização, como erp-loja ou Portal de compras. Não muda depois de criada; criar de novo com a mesma referência e o mesmo nome reaproveita o projeto."
              error={fields.errors["project-reference"]}
            >
              <Input
                {...fields.control("project-reference", true)}
                name="reference"
                required
                maxLength={80}
                value={draft.values.externalReference}
                onChange={(event) =>
                  draft.edit({ ...draft.values, externalReference: event.target.value })
                }
                disabled={busy || waiting}
              />
            </FormField>
            <Feedback error={error} />
            <div>
              <Button
                type="submit"
                variant="primary"
                loading={busy}
                loadingLabel="Criando…"
                disabled={waiting}
              >
                Criar projeto
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </Page>
  );
}
/** Entry to the guided setup; with a project, it resumes that project's setup. */
function ConnectLink({ org, projectId }: { org: Organization; projectId?: string }) {
  const className = buttonClass({ variant: projectId ? "secondary" : "primary" });
  return projectId ? (
    <Link
      className={className}
      to="/app/$organizationSlug/developer/$developerSection/$projectId"
      params={{ organizationSlug: org.slug, developerSection: "connect", projectId }}
    >
      Continuar configuração guiada
    </Link>
  ) : (
    <Link
      className={className}
      to="/app/$organizationSlug/developer/$developerSection"
      params={{ organizationSlug: org.slug, developerSection: "connect" }}
    >
      Conectar meu sistema
    </Link>
  );
}
function ProjectContext({
  org,
  contextKey,
  projectId,
  section,
}: Props & { projectId: string; section: string }) {
  const project = useQuery(api.projects.get, projectArgs({ org, contextKey }, projectId));
  const [companyId, select] = useState(""),
    [notice, setNotice] = useState<GrantNotice | null>(null),
    [draft, setDraft] = useState<GrantDraft | null>(null);
  if (project === undefined)
    return (
      <Page>
        <Loading />
      </Page>
    );
  if (!project)
    return (
      <Page>
        <PageHeader
          title="Projeto indisponível"
          description="Confira o endereço ou solicite acesso à organização."
          actions={
            <Link
              className="ui-button ui-button--secondary"
              to="/app/$organizationSlug/developer/$developerSection"
              params={{ organizationSlug: org.slug, developerSection: "projects" }}
              activeOptions={{ exact: true }}
            >
              Ver os projetos
            </Link>
          }
        />
      </Page>
    );
  return (
    <ProjectDetail
      key={`${project.id}:${project.accessVersion}`}
      org={org}
      contextKey={`${contextKey}:${project.accessVersion}`}
      project={project}
      section={section}
      selection={{ companyId, select, notice, setNotice, draft, setDraft }}
    />
  );
}
/** Sections of one project, as route tabs; the current one is marked for assistive technology. */
export function ProjectTabs({
  org,
  projectId,
  section,
}: {
  org: Organization;
  projectId: string;
  section: string;
}) {
  return (
    <TabNav label="Seções do projeto">
      {projectSections.map(([target, label]) => (
        <li key={target}>
          <Link
            className={tabLinkClass}
            to="/app/$organizationSlug/developer/$developerSection/$projectId"
            params={{ organizationSlug: org.slug, developerSection: target, projectId }}
            aria-current={target === section ? "page" : undefined}
          >
            {label}
          </Link>
        </li>
      ))}
    </TabNav>
  );
}
function ProjectDetail({
  org,
  contextKey,
  project,
  section,
  selection,
}: Props & { project: Project; section: string; selection: GrantSelection }) {
  const listArgs = projectListArgs({ org, contextKey }, project.id);
  const grants = usePaginatedQuery(api.projects.companies, listArgs, { initialNumItems: 50 });
  // The section below mounts only with the grants, but its list does not depend on them: asked
  // here, both answers travel together (#1025). Webhooks wait: their list needs a granted company.
  usePrewarm(api.keys.list, section === "keys" ? firstPageArgs(listArgs, KEYS_PAGE_SIZE) : "skip");
  usePrewarm(
    api.stripe.listConnections,
    section === "stripe"
      ? firstPageArgs(stripeConnectionsArgs({ org }, project.id), STRIPE_CONNECTIONS_PAGE_SIZE)
      : "skip",
  );
  const active = project.state === "active";
  return (
    <Page>
      <PageHeader
        eyebrow={
          <>
            Projeto · Referência <span className="ui-mono">{project.externalReference}</span>
          </>
        }
        title={project.name}
        description={
          active
            ? "Projeto ativo"
            : "Projeto desativado. As chaves anteriores não serão reativadas."
        }
        actions={
          <>
            <StatusBadge tone={active ? "success" : "neutral"}>
              {active ? "Ativo" : "Desativado"}
            </StatusBadge>
            {active ? <ConnectLink org={org} projectId={project.id} /> : null}
          </>
        }
      />
      <div className="gestao-stack">
        <ProjectTabs org={org} projectId={project.id} section={section} />
        <Suspense key={section} fallback={<Loading />}>
          {grants.status === "LoadingFirstPage" ? (
            <Loading />
          ) : section === "projects" ? (
            <>
              <CompanyGrants
                org={org}
                contextKey={contextKey}
                project={project}
                grants={grants.results}
                selection={selection}
              />
              <ProjectSettings org={org} project={project} />
            </>
          ) : section === "keys" ? (
            <Keys org={org} contextKey={contextKey} project={project} grants={grants.results} />
          ) : section === "webhooks" ? (
            <Webhooks
              org={org}
              projectId={project.id}
              projectActive={active}
              grants={grants.results}
              complete={grants.status === "Exhausted"}
            />
          ) : section === "stripe" ? (
            <StripeConnections
              org={org}
              projectId={project.id}
              contextKey={contextKey}
              grants={grants.results}
            />
          ) : (
            <DeveloperQuickstart
              key={project.id}
              org={org}
              project={project}
              grants={grants.results}
              complete={grants.status === "Exhausted"}
            />
          )}
        </Suspense>
        <More list="empresas concedidas" {...grants} />
      </div>
    </Page>
  );
}
function ProjectSettings({ org, project }: { org: Organization; project: Project }) {
  const update = useMutation(api.projects.update);
  const { busy, error, run } = useAsyncAction(errorText),
    change = useAsyncAction(errorText),
    fields = useFieldErrors(busy);
  const [confirming, setConfirming] = useState(false);
  const stateArea = useRef<HTMLDivElement>(null);
  // The new name survives a drop (#673); another session's rename meanwhile is a conflict. The
  // draft follows the saved name, not the project version, which deactivating also moves.
  const draft = useFormDraft("project-name", organizationDraftScope(org, project.id), {
    version: textVersion(project.name),
    values: { name: project.name },
  });
  const waiting = draft.saving && !busy;
  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || draft.saving || draft.conflict) return;
    const missing = { "edit-project-name": missingProject["project-name"] };
    if (fields.refuse(invalidFields(event.currentTarget, missing))) return;
    const { name } = draft.values;
    await run(() =>
      sendDraft(
        draft,
        () =>
          update({
            organizationId: org.id,
            projectId: project.id,
            name,
            state: project.state,
            expectedVersion: project.version,
          }),
        errorText,
      ),
    );
  }
  function setState(state: Project["state"]) {
    // The deactivation confirmation shows its own failure; reactivation shows it here.
    return change.run(
      () =>
        update({
          organizationId: org.id,
          projectId: project.id,
          name: project.name,
          state,
          expectedVersion: project.version,
        }),
      { quiet: state !== "active" },
    );
  }
  const active = project.state === "active";
  return (
    <div className="gestao-grid gestao-grid--even">
      <Card title="Configuração do projeto">
        <form className="ui-form" onSubmit={rename} aria-busy={busy || waiting} {...fields.props}>
          <ShortDraftNotices
            draft={{
              ...draft,
              // The fields get other values without a change of their own.
              discard: () => {
                fields.refuse({});
                draft.discard();
              },
              takeTheirs: () => {
                fields.refuse({});
                draft.takeTheirs();
              },
            }}
            subject="o nome do projeto"
            field={{ key: "name", label: "Nome do projeto" }}
            waiting={waiting ? "Aguardando o servidor salvar o nome do projeto." : null}
          />
          <FormField
            id="edit-project-name"
            label="Nome do projeto"
            help={
              <>
                Referência <code>{project.externalReference}</code>, fixa desde a criação.
              </>
            }
            error={fields.errors["edit-project-name"]}
          >
            <Input
              {...fields.control("edit-project-name", true)}
              name="name"
              value={draft.values.name}
              onChange={(event) => draft.edit({ name: event.target.value })}
              required
              maxLength={100}
              disabled={busy || waiting}
            />
          </FormField>
          <Feedback error={error} />
          <div>
            <Button
              type="submit"
              loading={busy}
              loadingLabel="Salvando…"
              disabled={waiting || !!draft.conflict}
            >
              Salvar nome
            </Button>
          </div>
        </form>
      </Card>
      <div ref={stateArea} tabIndex={-1}>
        <Card
          title={active ? "Desativar projeto" : "Reativar projeto"}
          className={active ? "gestao-danger" : undefined}
          description={
            active
              ? "Desativar invalida na hora todas as chaves atuais deste projeto. Reativar depois não devolve essas chaves: será preciso criar outras."
              : "Reativar permite conceder empresas e criar chaves novas. As chaves invalidadas continuam recusadas."
          }
        >
          {active ? (
            <Button variant="danger" disabled={change.busy} onClick={() => setConfirming(true)}>
              Desativar projeto
            </Button>
          ) : (
            <div className="ui-stack">
              <Feedback error={change.error} />
              <div>
                <Button
                  loading={change.busy}
                  loadingLabel="Reativando…"
                  onClick={() => void setState("active")}
                >
                  Reativar projeto
                </Button>
              </div>
            </div>
          )}
        </Card>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Desativar ${project.name}?`}
        description="Todas as chaves de API deste projeto deixam de funcionar imediatamente. Reativar o projeto não as recupera; os sistemas precisarão de chaves novas."
        confirmLabel="Desativar projeto"
        cancelLabel="Manter ativo"
        busyLabel="Desativando…"
        onConfirm={() => setState("disabled")}
        returnFocusTo={() => stateArea.current}
      />
    </div>
  );
}
