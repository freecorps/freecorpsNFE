import { useRef, useState, type FormEvent } from "react";
import { useMutation, type UsePaginatedQueryReturnType } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { usePaginatedQuery, useQuery } from "../lib/convex-query";
import {
  integrationEnvironments,
  type IntegrationEnvironment,
  type IntegrationScope,
} from "@freecorps/contracts/projects";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { Feedback } from "./project-sections";
import { useAsyncAction } from "../lib/async-action";
import { DraftConflictNotice } from "../companies/draft-notices";
import { ScopePicker, scopeNames, scopeSummary } from "./integration-controls";
import { More, useFilledPage } from "../lib/load-more";
import { Button } from "../ui/button";
import { DataTable, type Column } from "../ui/data-table";
import { ConfirmDialog } from "../ui/dialog";
import { Checkbox, FormField, Select, invalidFields, useFieldErrors } from "../ui/form";
import { Callout, Card, DisabledReason, EmptyState } from "../ui/layout";
import { ArchivedBadge } from "../companies/archived-notice";
import {
  type Props,
  type Project,
  type Grant,
  errorText,
  environmentLabel,
  productionOpensWith,
} from "./project-common";

/** What a new grant starts with: the common integration (documents, webhooks, companies). */
export function defaultGrantScopes(allowed: readonly IntegrationScope[]) {
  const defaults: IntegrationScope[] = [
    "companies:read",
    "documents:read",
    "documents:import",
    "webhooks:manage",
  ];
  return allowed.filter((s) => defaults.includes(s));
}
/**
 * Why "Salvar concessão" is unavailable, in the order the person can fix it. A company still to
 * choose is not one of the reasons: the submit points at the field (#1028).
 */
export function grantBlocker(input: {
  projectActive: boolean;
  companyId: string;
  /** The first page of companies is still loading. */
  companiesLoading?: boolean;
  /** The organization has no company this person can grant. */
  noCompany?: boolean;
  existingLoaded: boolean;
  /** The server has an active grant whose saved values are not in the loaded list. */
  savedValuesMissing?: boolean;
  /** Another session changed the grant under this person's edits, and they have not chosen yet. */
  conflict?: boolean;
  scopes: number;
  environments: number;
}) {
  if (!input.projectActive) return "Reative o projeto para conceder acesso a empresas.";
  if (!input.companyId && input.companiesLoading) return "Carregando as empresas…";
  if (!input.companyId && input.noCompany) return "Nenhuma empresa disponível para conceder.";
  if (input.companyId && !input.existingLoaded)
    return "Conferindo a concessão atual desta empresa…";
  // Saving defaults here would silently replace the saved scopes and environments.
  if (input.savedValuesMissing)
    return "Carregue mais concessões abaixo para editar esta empresa com os valores salvos.";
  if (input.conflict)
    return "Escolha entre manter suas alterações ou descartá-las antes de salvar.";
  if (!input.scopes) return "Marque pelo menos um escopo.";
  if (!input.environments) return "Marque pelo menos um ambiente.";
  return "";
}
type GrantValues = { scopes: IntegrationScope[]; environments: IntegrationEnvironment[] };
/** Unsaved edits of one company's grant and the grant version they started from. */
export type GrantDraft = GrantValues & { companyId: string; baseVersion: number };
/** The last action that worked, said next to where it was taken. */
export type GrantNotice = { at: "list" | "form"; text: string };
/**
 * Selection, confirmation and edits live above the access-versioned detail, which remounts when
 * any grant of the project changes, here or in another session.
 */
export type GrantSelection = {
  companyId: string;
  select: (companyId: string) => void;
  notice: GrantNotice | null;
  setNotice: (notice: GrantNotice | null) => void;
  draft: GrantDraft | null;
  setDraft: (draft: GrantDraft | null) => void;
};
const sameValues = (a: GrantValues, b: GrantValues) => {
  const key = (v: GrantValues) => [[...v.scopes].sort(), [...v.environments].sort()].join("|");
  return key(a) === key(b);
};
export function CompanyGrants({
  org,
  contextKey,
  project,
  grants,
  selection,
}: Props & { project: Project; grants: Grant[]; selection: GrantSelection }) {
  const companies = useFilledPage(
    usePaginatedQuery(
      api.companies.list,
      { organizationId: org.id, contextKey },
      { initialNumItems: 50 },
    ),
  );
  const revoke = useMutation(api.projects.revokeCompany);
  const [revoking, setRevoking] = useState<Grant | null>(null);
  const formRef = useRef<HTMLDivElement>(null),
    listRef = useRef<HTMLDivElement>(null);
  // With a single company there is nothing to choose; the person still confirms the save.
  const only =
    companies.status === "Exhausted" && companies.results.length === 1
      ? companies.results[0]!.id
      : "";
  const companyId = selection.companyId || only;
  const current = grants.find((g) => g.companyId === companyId);
  async function remove(g: Grant) {
    selection.setNotice(null);
    try {
      await revoke({
        organizationId: org.id,
        projectId: project.id,
        companyId: g.companyId,
        expectedVersion: g.version,
      });
      // This revocation is the person's own: their edits of the company end with it.
      if (selection.draft?.companyId === g.companyId) selection.setDraft(null);
      selection.setNotice({ at: "list", text: `Acesso a ${g.name} revogado.` });
      return "";
    } catch (error) {
      return errorText(error);
    }
  }
  function edit(g: Grant) {
    selection.setNotice(null);
    if (g.companyId !== companyId) selection.setDraft(null);
    selection.select(g.companyId);
    formRef.current?.scrollIntoView({ block: "start" });
    document.getElementById("grant-company")?.focus({ preventScroll: true });
  }
  const editReason =
    project.state === "active" ? "" : "Reative o projeto para alterar o acesso das empresas.";
  const columns: Array<Column<Grant>> = [
    {
      key: "name",
      header: "Empresa",
      primary: true,
      cell: (g) => (
        <span className="company-list-name">
          {g.name}
          {g.archived ? <ArchivedBadge /> : null}
        </span>
      ),
    },
    { key: "scopes", header: "O que o projeto pode fazer", cell: (g) => scopeSummary(g.scopes) },
    {
      key: "environments",
      header: "Ambientes",
      cell: (g) => environmentNames(g.environments),
    },
    {
      key: "actions",
      header: "Ações",
      cell: (g) => (
        <div className="ui-stack">
          <div className="ui-actions">
            {/* The access of an archived company (#1040) is only revoked. */}
            {g.archived ? null : (
              <Button
                size="sm"
                disabled={Boolean(editReason)}
                aria-describedby={editReason ? `grant-edit-${g.companyId}` : undefined}
                onClick={() => edit(g)}
              >
                {"Editar acesso "}
                <span className="ui-visually-hidden">a {g.name}</span>
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setRevoking(g)}>
              {"Revogar acesso "}
              <span className="ui-visually-hidden">a {g.name}</span>
            </Button>
          </div>
          {editReason && !g.archived ? (
            <DisabledReason id={`grant-edit-${g.companyId}`}>{editReason}</DisabledReason>
          ) : null}
        </div>
      ),
    },
  ];
  return (
    <>
      {selection.notice?.at === "list" && (
        <Callout tone="success" role="status">
          {selection.notice.text}
        </Callout>
      )}
      <div ref={listRef} tabIndex={-1}>
        <Card
          title="Empresas concedidas"
          description="As chaves e os webhooks deste projeto só alcançam estas empresas, com estes escopos e ambientes."
          flush
        >
          <DataTable
            label="Empresas concedidas"
            columns={columns}
            rows={grants}
            rowKey={(g) => g.companyId}
            empty={
              <EmptyState
                icon="building"
                headingLevel={3}
                title="O projeto ainda não tem acesso a empresas"
                description="Conceda a primeira empresa no formulário abaixo."
              />
            }
          />
        </Card>
      </div>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={`Revogar o acesso a ${revoking?.name ?? "esta empresa"}?`}
        description={`As chaves e os webhooks deste projeto deixam de alcançar ${revoking?.name ?? "a empresa"}. Conceder de novo depois não reativa as chaves atuais.`}
        confirmLabel="Confirmar revogação"
        cancelLabel="Manter acesso"
        busyLabel="Revogando…"
        onConfirm={() => (revoking ? remove(revoking) : Promise.resolve(""))}
        returnFocusTo={() => listRef.current}
      />
      <div ref={formRef}>
        <Card
          title="Conceder ou alterar acesso"
          description="Escolha a empresa e o que o projeto pode fazer com ela. Se a empresa já estiver concedida, o formulário abre com os escopos e ambientes salvos. As chaves herdam esse acesso."
        >
          <div className="ui-stack">
            {selection.notice?.at === "form" && (
              <Callout tone="success" role="status">
                {selection.notice.text}
              </Callout>
            )}
            <GrantForm
              key={companyId}
              org={org}
              contextKey={contextKey}
              project={project}
              current={current}
              companyId={companyId}
              companies={companies}
              selection={selection}
            />
          </div>
        </Card>
      </div>
    </>
  );
}
const environmentNames = (environments: readonly IntegrationEnvironment[]) =>
  environments.map((env) => environmentLabel[env]).join(", ");
const list = new Intl.ListFormat("pt-BR");
type Releases = FunctionReturnType<typeof api.projects.productionReleases>;
/**
 * What Produção still answers when no release of the company is on: nothing if it never had one,
 * or what `environmentServed` keeps after each withdrawal (#1189).
 */
function closedProductionHelp(releases: Releases) {
  const { capture, nfseCapture, issuance, cancellation } = releases.withdrawn;
  if (!capture && !nfseCapture && !issuance)
    return "A empresa nunca ativou uma captura (NF-e ou NFS-e) nem a emissão real. A API recusa as chamadas dela em Produção.";
  const captures = [
    ...(capture ? ["a captura de NF-e"] : []),
    ...(nfseCapture ? ["a captura de NFS-e"] : []),
  ];
  const kept = [
    "consulta a empresa",
    "lê os documentos dela",
    ...(captures.length ? [`consulta ${list.format(captures)}`] : []),
    ...(cancellation ? ["cancela NFS-e já emitidas"] : []),
    ...(!issuance && nfseCapture ? ["recebe os webhooks das NFS-e já capturadas"] : []),
    issuance ? "gerencia webhooks" : "desativa ou exclui destinos de webhook",
  ];
  // Named, never "everything else": the server also keeps what this text does not list.
  const refused = [
    "importar",
    "controlar captura",
    "emitir NFS-e",
    ...(issuance && !cancellation ? ["cancelar NFS-e"] : []),
  ];
  return [
    "A empresa não tem agora captura nem emissão real ativa.",
    `Se a concessão já tem Produção, o projeto continua com parte do acesso: conforme as permissões marcadas, ${list.format(kept)}.`,
    `A API recusa ${list.format(refused)} em Produção.`,
    "Enquanto nenhuma estiver ativa, Produção não entra em concessão nem em chave nova.",
  ].join(" ");
}
/**
 * What a grant reaches in Produção on the site, by the company's releases alone: the offered
 * environments come from another subscription, which may still answer for the previous state.
 */
function productionHelp(releases: Releases | undefined) {
  const imports = "A importação continua só no Sandbox.";
  // No company chosen, or still loading: a neutral text that denies no release.
  if (!releases)
    return `Produção depende de uma captura (NF-e ou NFS-e) ou da emissão real, ativada em cada empresa. ${imports}`;
  const captures = [
    { name: "a captura de NF-e", on: releases.capture },
    { name: "a captura de NFS-e", on: releases.nfseCapture },
  ];
  const all = [...captures, { name: "a emissão real de NFS-e", on: releases.issuance }];
  const names = (of: typeof all, on: boolean) => of.filter((r) => r.on === on).map((r) => r.name);
  const active = names(all, true),
    inactive = names(all, false),
    controlled = names(captures, true);
  if (!active.length) return closedProductionHelp(releases);
  const closed = list.format(inactive);
  return [
    `A empresa ativou ${list.format(active)}.`,
    "Em Produção, conforme as permissões marcadas, o projeto lê os documentos da empresa e gerencia webhooks.",
    ...(controlled.length ? [`Também consulta e controla ${list.format(controlled)}.`] : []),
    ...(releases.issuance ? ["Também emite e cancela NFS-e com validade fiscal."] : []),
    imports,
    ...(closed
      ? [`A${closed.slice(1)} não ${inactive.length > 1 ? "estão ativas" : "está ativa"}.`]
      : []),
  ].join(" ");
}

function GrantForm({
  org,
  contextKey,
  project,
  current,
  companyId,
  companies,
  selection,
}: Props & {
  project: Project;
  current: Grant | undefined;
  companyId: string;
  companies: UsePaginatedQueryReturnType<typeof api.companies.list>;
  selection: GrantSelection;
}) {
  const grant = useMutation(api.projects.grantCompany);
  const { busy, error, run } = useAsyncAction(errorText);
  const fields = useFieldErrors(busy);
  const noCompany = companies.status === "Exhausted" && !companies.results.length;
  const existing = useQuery(
    api.projects.companyGrant,
    companyId
      ? {
          organizationId: org.id,
          projectId: project.id,
          companyId: companyId as Id<"companies">,
          contextKey,
        }
      : "skip",
  );
  const savedValuesMissing = Boolean(existing?.active) && !current;
  const known = !companyId || (existing !== undefined && !savedValuesMissing);
  const version = existing?.version ?? 0;
  const server: GrantValues = {
    scopes: current?.scopes ?? defaultGrantScopes(project.grantableScopes),
    environments: current?.environments ?? [project.deploymentEnvironment],
  };
  // Without edits the form follows the server. Edits stay through another session's change, which
  // is a conflict unless both saved the same; a revocation always is, or saving would undo it.
  const edits = selection.draft?.companyId === companyId ? selection.draft : null;
  const moved = known && edits !== null && edits.baseVersion !== version;
  const draft = edits && known && (!moved || current) && sameValues(edits, server) ? null : edits;
  const conflict = moved && draft !== null;
  const { scopes, environments } = draft ?? server;
  function edit(change: Partial<GrantValues>) {
    selection.setNotice(null);
    selection.setDraft({
      companyId,
      baseVersion: draft?.baseVersion ?? version,
      scopes,
      environments,
      ...change,
    });
  }
  const keepMine = () => draft && selection.setDraft({ ...draft, baseVersion: version });
  const discardMine = () => selection.setDraft(null);
  // Edits before the saved values are here would start from defaults the grant does not have.
  const locked = busy || (!known && !draft);
  const blocker = grantBlocker({
    projectActive: project.state === "active",
    companyId,
    companiesLoading: companies.status === "LoadingFirstPage",
    noCompany,
    existingLoaded: existing !== undefined,
    savedValuesMissing,
    conflict,
    scopes: scopes.length,
    environments: environments.length,
  });
  const name = companies.results.find((c) => c.id === companyId)?.name ?? current?.name;
  // Produção is offered on the hosted site while a capture or the issuance of the
  // company is released.
  const offered = useQuery(
    api.projects.offeredEnvironments,
    companyId
      ? {
          organizationId: org.id,
          projectId: project.id,
          companyId: companyId as Id<"companies">,
        }
      : "skip",
  ) ?? [project.deploymentEnvironment];
  // Which release opened Produção, or was withdrawn: the help says what the grant reaches there
  // (#479, #1189).
  const releases = useQuery(
    api.projects.productionReleases,
    companyId && project.deploymentEnvironment !== "production"
      ? {
          organizationId: org.id,
          projectId: project.id,
          companyId: companyId as Id<"companies">,
        }
      : "skip",
  );
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const missing = { "grant-company": "Escolha uma empresa." };
    if (blocker || fields.refuse(invalidFields(event.currentTarget, missing))) return;
    selection.setNotice(null);
    await run(async () => {
      await grant({
        organizationId: org.id,
        projectId: project.id,
        companyId: companyId as Id<"companies">,
        scopes,
        environments,
        expectedVersion: version,
      });
      // The parent survives the remount caused by the new access version.
      selection.select(companyId);
      selection.setDraft(null);
      selection.setNotice({
        at: "form",
        text: `Concessão salva${name ? ` para ${name}` : ""}.`,
      });
    });
  }
  return (
    <form className="ui-form" onSubmit={save} aria-busy={busy} {...fields.props}>
      <FormField id="grant-company" label="Empresa" error={fields.errors["grant-company"]}>
        <Select
          {...fields.control("grant-company")}
          value={companyId}
          required
          disabled={busy || project.state !== "active"}
          onChange={(e) => {
            selection.setNotice(null);
            selection.setDraft(null);
            selection.select(e.target.value);
          }}
        >
          <option value="">Selecione uma empresa</option>
          {companyId && !companies.results.some((c) => c.id === companyId) && (
            <option value={companyId}>{name ?? "Empresa selecionada"}</option>
          )}
          {companies.results.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.id === current?.companyId ? " · já concedida" : ""}
            </option>
          ))}
        </Select>
      </FormField>
      <div>
        <More list="empresas" {...companies} />
      </div>
      {noCompany && (
        <Callout tone="info">
          Nenhuma empresa disponível para conceder. Cadastre uma empresa na página Empresas.
        </Callout>
      )}
      {conflict && !busy ? (
        current ? (
          <DraftConflictNotice
            subject="a concessão desta empresa"
            differences={[
              {
                field: "O que o projeto pode fazer",
                theirs: scopeNames(server.scopes),
                mine: scopeNames(scopes),
              },
              {
                field: "Ambientes",
                theirs: environmentNames(server.environments),
                mine: environmentNames(environments),
              },
            ].filter((row) => row.theirs !== row.mine)}
            onKeep={keepMine}
            onDiscard={discardMine}
          />
        ) : (
          <Callout
            tone="warning"
            role="alert"
            title="Outra sessão revogou o acesso a esta empresa enquanto você editava"
            actions={
              <>
                <Button size="sm" variant="primary" onClick={keepMine}>
                  Manter minhas alterações
                </Button>
                <Button size="sm" onClick={discardMine}>
                  Descartar as minhas alterações
                </Button>
              </>
            }
          >
            O projeto não alcança mais a empresa. Se você mantiver suas alterações e salvar, o
            acesso é concedido de novo.
          </Callout>
        )
      ) : null}
      <ScopePicker
        legend="O que o projeto pode fazer"
        allowed={project.grantableScopes}
        selected={scopes}
        onChange={(next) => edit({ scopes: next })}
        disabled={locked}
      />
      <fieldset className="gestao-fieldset" disabled={locked}>
        <legend>Ambientes</legend>
        <div className="gestao-choices">
          {integrationEnvironments.map((env) => {
            const unavailable = !offered.includes(env);
            // On the site Produção is closed by the company's releases, not by the platform.
            const reason =
              env === "production"
                ? productionOpensWith
                : "indisponível neste ambiente da plataforma";
            return (
              <Checkbox
                key={env}
                label={`${environmentLabel[env]}${unavailable ? ` · ${reason}` : ""}`}
                checked={environments.includes(env)}
                // A saved value stays removable; a new one cannot be added where it would not work.
                disabled={unavailable && !environments.includes(env)}
                onChange={(e) =>
                  edit({
                    environments: e.target.checked
                      ? [...environments, env]
                      : environments.filter((s) => s !== env),
                  })
                }
              />
            );
          })}
        </div>
        <p className="gestao-help">
          {project.deploymentEnvironment === "production"
            ? "Esta instalação atende só Produção. A API recusa as chamadas em Sandbox."
            : productionHelp(releases)}
        </p>
      </fieldset>
      <Feedback error={error} />
      <div className="gestao-submit">
        <Button
          type="submit"
          variant="primary"
          loading={busy}
          loadingLabel="Salvando…"
          disabled={Boolean(blocker)}
          aria-describedby={blocker ? "grant-blocker" : undefined}
        >
          Salvar concessão
        </Button>
        <div role="status">
          {blocker ? <DisabledReason id="grant-blocker">{blocker}</DisabledReason> : null}
        </div>
      </div>
    </form>
  );
}
