import { useDeferredValue, useEffect, useState, type ReactNode } from "react";
import { usePaginatedQuery, useQuery } from "../lib/convex-query";
import { ConvexError } from "convex/values";
import { useQuery as useLiveQuery } from "convex/react";
import { Link } from "@tanstack/react-router";
import type { FunctionReturnType } from "convex/server";
import { membershipRoleLabels } from "@freecorps/contracts/organizations";
import { companySearchMaxLength } from "@freecorps/contracts/companies";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import type { Organization } from "../organizations/organizations";
import type { ProductEnvironment } from "../lib/deployment";
import { useScreenEnvironment } from "../lib/screen-environment";
import { projectName } from "../lib/product-components";
import { formatCnpj, plural } from "../lib/format";
import { useFilledPage } from "../lib/load-more";
import { ArchivedNotice } from "./archived-notice";
import { Button, buttonClass } from "../ui/button";
import { Combobox } from "../ui/combobox";
import { FormField } from "../ui/form";
import { Callout, EmptyState, SkeletonBlock } from "../ui/layout";
import {
  COMPANIES_PAGE_SIZE,
  companiesListArgs,
  companyContextArgs,
  companyScope,
  rememberCompany,
  rememberedCompany,
  soleCompanyArgs,
} from "../lib/page-queries";

/**
 * Console sem projeto: the fiscal screens work on a company. Access comes from the membership,
 * the member's access to the company and the role; the server checks it again on every call.
 */
export type ConsoleCompany = NonNullable<FunctionReturnType<typeof api.consoleCompany.context>>;
export type CompanyScope = {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  environment: ProductEnvironment;
};

export { rememberedCompany };

/**
 * The console reads every record of the company but changes only what was created in it; a
 * record of an integration is managed by that integration (`INTEGRATION_RECORD`).
 */
export function integrationRecordMessage(error: unknown) {
  const data = error instanceof ConvexError ? (error.data as unknown) : null;
  if (!data || typeof data !== "object" || !("code" in data) || data.code !== "INTEGRATION_RECORD")
    return undefined;
  const name =
    "integration" in data && typeof data.integration === "string" ? data.integration : null;
  return `${name ? `Criado pelo ${projectName("projeto", name)}` : "Criado por um projeto"}; gerencie pelo sistema desse projeto. O painel altera só o que foi criado nele.`;
}

const readerRoles = "Leitura, Operador, Administrador ou Proprietário";
const writerRoles = "Operador, Administrador ou Proprietário";

/** What the role can do here, said plainly; `null` when nothing is missing. */
export function RoleNotice({
  org,
  company,
  action,
}: {
  org: Organization;
  company: ConsoleCompany;
  /** What the screen would do, e.g. "enviar XML". */
  action: string;
}) {
  if (company.canWrite) return null;
  return (
    <Callout tone="info" role="status">
      <p>
        Seu papel nesta organização é {membershipRoleLabels[org.role]}: você pode consultar, mas{" "}
        {action} exige papel de {writerRoles}.
      </p>
    </Callout>
  );
}

/** On a screen that issues: the demonstration company does not, and the way to the one that does. */
export function DemonstrationNotice({
  document,
  onlyDeclared,
  onSelect,
}: {
  document: "NFS-e" | "NF-e";
  onlyDeclared: CompanyChoice["onlyDeclared"];
  onSelect: (companyId: Id<"companies">) => void;
}) {
  return (
    <div role="note">
      <Callout
        tone="warning"
        actions={
          onlyDeclared ? (
            <Button onClick={() => onSelect(onlyDeclared.id)}>Abrir {onlyDeclared.name}</Button>
          ) : undefined
        }
      >
        <p>
          A empresa de demonstração não emite {document}.
          {onlyDeclared ? null : " Escolha uma empresa declarada."}
        </p>
      </Callout>
    </div>
  );
}

/**
 * Company picker shared by the console's fiscal screens. The choice lives in the URL when the
 * screen has one (`selected`/`onSelect`) and is remembered per organization in `localStorage`,
 * so the next screen opens on the same company (the company's own page is remembered too); with a
 * single company it is selected. Explains what is missing: no company, no access to the chosen
 * one, or a role that cannot read.
 */
/**
 * The company the screen works on: the one in the URL or in the screen's state, else the one
 * remembered for the organization, else the only one available, as the server confirms it.
 * `company` is `undefined` while that answer is pending and `null` when there is none.
 * A screen that shows the company elsewhere (the steps above the picker) resolves it once and
 * hands the same choice to `CompanyContext`.
 *
 * With nothing chosen and the list not read to its end, `consoleCompany.sole` asks the server for
 * the only company in the same round trip as the list, instead of waiting for the whole list first;
 * `context` follows for the company found, with the same arguments the remembered choice will use
 * on the next render, so the subscription carries on.
 *
 * An archived company (#1040) opens by its URL and is never the default: the remembered one is
 * forgotten once archived, and the one from the URL is not remembered.
 *
 * `issuer`: the screen issues, and the demonstration company does not. With a single declared
 * company, it opens there whatever was remembered, unless the URL says otherwise (#1158).
 */
export function useCompanyChoice(
  org: Organization,
  contextKey: string,
  selected: string,
  { issuer = false }: { issuer?: boolean } = {},
) {
  const scope = { org, contextKey };
  const pages = usePaginatedQuery(api.companies.list, companiesListArgs(scope), {
    initialNumItems: COMPANIES_PAGE_SIZE,
  });
  const companies = useFilledPage(pages);
  // The remembered company is read from `localStorage` once per organization and kept in state:
  // read during the render, the React Compiler would keep the first answer for the organization
  // and miss the company forgotten below (#166). The effect below changes both together. `chosen`
  // tells the person's choice (kept by the browser or in the URL) from the only company, found here.
  const recall = () => {
    const company = rememberedCompany(org.id);
    return { org: org.id, company, chosen: !!company };
  };
  const [stored, setMemory] = useState(recall);
  let memory = stored;
  if (stored.org !== org.id) {
    memory = recall();
    setMemory(memory);
  }
  const remembered = memory.company;
  // Only the end of the list says whether there is a single company; until then, `sole` does.
  const sole = useQuery(
    api.consoleCompany.sole,
    !selected && !memory.chosen && pages.status !== "Exhausted" ? soleCompanyArgs(scope) : "skip",
  );
  const only =
    companies.status === "Exhausted" && companies.results.length === 1
      ? companies.results[0]!.id
      : "";
  const declared =
    companies.status === "Exhausted"
      ? companies.results.filter((company) => company.kind === "declared")
      : [];
  const onlyDeclared = declared.length === 1 ? declared[0]! : null;
  const candidate = selected || (issuer && onlyDeclared?.id) || remembered || sole?.id || only;
  const confirmed = useQuery(
    api.consoleCompany.context,
    candidate ? companyContextArgs(scope, candidate) : "skip",
  );
  // The only company is already confirmed by `sole`, with the same answer as `context`.
  const found =
    confirmed === undefined && !selected && sole && sole.id === candidate ? sole : confirmed;
  const fromUrl = !!selected && candidate === selected;
  const archived = !!found?.archived;
  useEffect(() => {
    // A remembered company that is gone, no longer accessible or archived is forgotten silently.
    const next =
      found && !archived
        ? found.id
        : (found === null && !fromUrl && candidate === remembered) ||
            (archived && candidate === remembered)
          ? ""
          : null;
    if (next === null) return;
    rememberCompany(org.id, next || null);
    setMemory((current) =>
      current.org === org.id && current.company === next
        ? current
        : { org: org.id, company: next, chosen: !!next && fromUrl },
    );
  }, [found, archived, fromUrl, candidate, remembered, org.id]);
  // Until the effect above forgets it, an archived default is an answer still on its way.
  const company = archived && !fromUrl ? undefined : found;
  // `sole` never holds the screen, nor does an empty page of the list once there is a candidate.
  const loading =
    (candidate ? pages : companies).status === "LoadingFirstPage" ||
    (!!candidate && company === undefined);
  return {
    companies,
    candidate,
    company: candidate ? company : null,
    onlyDeclared,
    fromUrl,
    loading,
  };
}
export type CompanyChoice = ReturnType<typeof useCompanyChoice>;
/**
 * The company whose screen `CompanyContext` renders (its `children`), or `null` while it shows
 * something else: the choice, the wait for the deployment, or a role that cannot read. A screen
 * that titles itself by what its children read derives it from here.
 */
export function openCompany(
  choice: CompanyChoice,
  deployment: { confirmed: boolean },
  need: "company" | "read" = "read",
) {
  const current = choice.company ?? null;
  if (!current || !deployment.confirmed || (need === "read" && !current.canRead)) return null;
  return current;
}

type CompanyContextProps = {
  org: Organization;
  contextKey: string;
  /** Company in the URL or in the screen's state; empty when none was chosen. */
  selected: string;
  onSelect: (companyId: Id<"companies">) => void;
  id: string;
  label: string;
  /** `company`: any member with access to the company; `read`: a reading role. */
  need?: "company" | "read";
  /**
   * `false` on a record's own page (a document, an issuance): the company comes from the URL,
   * the same checks and messages apply, but the picker gives the screen to the record.
   */
  picker?: boolean;
  /** `scope` carries the environment chosen in the shell (`useScreenEnvironment`). */
  children: (company: ConsoleCompany, scope: CompanyScope) => ReactNode;
};
export function CompanyContext({
  choice,
  ...props
}: CompanyContextProps & {
  /** The choice already resolved by the screen (`useCompanyChoice`), when it shows it too. */
  choice?: CompanyChoice;
}) {
  return choice ? <CompanyPicker {...props} choice={choice} /> : <OwnCompanyContext {...props} />;
}
function OwnCompanyContext(props: CompanyContextProps) {
  const choice = useCompanyChoice(props.org, props.contextKey, props.selected);
  return <CompanyPicker {...props} choice={choice} />;
}
function CompanyPicker({
  org,
  contextKey,
  onSelect,
  id,
  label,
  need = "read",
  picker = true,
  children,
  choice,
}: CompanyContextProps & { choice: CompanyChoice }) {
  const { companies, company, fromUrl, loading } = choice;
  const current = company ?? null;
  const screen = useScreenEnvironment();
  const manager = org.capabilities.manageOrganization;
  const open = openCompany(choice, screen, need);
  return (
    <>
      {picker ? (
        <div className="fiscal-context">
          <FormField id={id} label={label}>
            <CompanySearch
              id={id}
              org={org}
              contextKey={contextKey}
              companies={companies.results}
              listComplete={companies.status === "Exhausted"}
              current={current}
              disabled={loading}
              onSelect={onSelect}
            />
          </FormField>
          {companies.status === "CanLoadMore" || (current && manager) ? (
            <div className="fiscal-context__aside">
              {companies.status === "CanLoadMore" ? (
                <Button size="sm" onClick={() => companies.loadMore(20)}>
                  Carregar mais empresas
                </Button>
              ) : null}
              {current && manager ? (
                <Link
                  className="ui-link"
                  to="/app/$organizationSlug/companies/$companyId"
                  params={{ organizationSlug: org.slug, companyId: current.id }}
                >
                  Gerenciar quem acessa esta empresa
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {/* The scope waits for the deployment to confirm: no screen queries with the build's hint. */}
      {loading || (current && !screen.confirmed) ? (
        <SkeletonBlock label="Carregando empresas disponíveis…" lines={2} />
      ) : company === null && fromUrl ? (
        <Callout tone="danger" role="alert" headingLevel={2} title="Empresa indisponível">
          <p>
            Você não tem acesso a esta empresa ou ela não existe nesta organização.{" "}
            {picker ? "Escolha outra empresa acima." : "Volte à lista e escolha outra empresa."}
          </p>
          {manager ? (
            <p>
              <Link
                className="ui-link ui-link--action"
                to="/app/$organizationSlug/companies"
                params={{ organizationSlug: org.slug }}
              >
                Ver as empresas da organização
              </Link>
            </p>
          ) : (
            <p>
              Peça a um proprietário ou administrador para liberar seu acesso a ela em Empresas.
            </p>
          )}
        </Callout>
      ) : !current && companies.status === "Exhausted" && !companies.results.length ? (
        <EmptyState
          icon="building"
          title={manager ? "Comece por uma empresa" : "Nenhuma empresa liberada para você"}
          description={
            manager
              ? "O trabalho fiscal do painel acontece em uma empresa da organização."
              : "O acesso às empresas é dado por pessoa. Peça a um proprietário ou administrador para liberar uma empresa para você em Empresas."
          }
          actions={
            manager ? (
              <Link
                className={buttonClass({ variant: "primary" })}
                to="/app/$organizationSlug/onboarding"
                params={{ organizationSlug: org.slug }}
              >
                Ver primeiros passos
              </Link>
            ) : undefined
          }
        />
      ) : !current ? (
        <p className="ui-help">
          {picker ? "Escolha a empresa acima." : "Volte à lista e escolha a empresa."}
        </p>
      ) : null}
      {current && need === "read" && !current.canRead ? (
        <Callout tone="warning" role="alert">
          <p>
            Seu papel nesta organização é {membershipRoleLabels[org.role]}. Esta área exige papel de{" "}
            {readerRoles}; desenvolvedores acessam os dados fiscais pelos projetos (API e webhooks).
          </p>
        </Callout>
      ) : open ? (
        <>
          {open.archived ? <ArchivedNotice /> : null}
          {children(open, companyScope(org.id, open.id, screen.environment))}
        </>
      ) : null}
    </>
  );
}

type PickedCompany = { id: string; name: string; cnpj: string; archived?: true };
/**
 * The company field of the fiscal screens: the loaded page of the list, or, as the person types,
 * the server's search by name or by the start of the CNPJ among the companies the member reaches
 * (`companies.searchReachable`). Whoever manages dozens of companies finds one without paging.
 */
function CompanySearch({
  id,
  org,
  contextKey,
  companies,
  listComplete,
  current,
  disabled,
  onSelect,
}: {
  id: string;
  org: Organization;
  contextKey: string;
  companies: PickedCompany[];
  /** Whether `companies` is the whole list, with no page left to load. */
  listComplete: boolean;
  current: PickedCompany | null;
  disabled: boolean;
  onSelect: (companyId: Id<"companies">) => void;
}) {
  const [text, setText] = useState("");
  const wanted = text.trim();
  const typed = useDeferredValue(wanted);
  // Straight from `convex/react`, outside the organization's query cache: each text typed is its
  // own subscription, and keeping them idle would fill the cache the pages share.
  const found = useLiveQuery(
    api.companies.searchReachable,
    typed ? { organizationId: org.id, contextKey, text: typed } : "skip",
  );
  // Only the answer to the text in the field, as the server gave it now, is chosen. The last
  // answer stays on screen while the next one loads, so the list does not blink at each key, but
  // only for display (`busy`): an answer kept from an earlier search of the same text is not
  // chosen until the subscription answers again.
  const fresh = wanted !== "" && wanted === typed ? found : undefined;
  const [last, setLast] = useState<{ org: string; answer: NonNullable<typeof found> } | null>(null);
  if (found !== undefined && (last?.org !== org.id || last.answer !== found))
    setLast({ org: org.id, answer: found });
  const shown = fresh ?? (last?.org === org.id ? last.answer : undefined);
  const busy = !!wanted && !fresh;
  const listed: PickedCompany[] = wanted
    ? (shown?.companies ?? [])
    : current && !companies.some((row) => row.id === current.id)
      ? [current, ...companies]
      : companies;
  const count = `${listed.length} ${plural(listed.length, "empresa encontrada", "empresas encontradas")}.`;
  const status = !wanted
    ? listComplete
      ? null
      : "Digite o nome ou o início do CNPJ para buscar."
    : !fresh
      ? "Buscando empresas…"
      : fresh.partial
        ? listed.length
          ? `${count} A busca não leu todas as empresas liberadas para você: digite o CNPJ inteiro para achar outra.`
          : "Nenhuma empresa encontrada entre as consultadas. Digite o CNPJ inteiro ou apague a busca e percorra a lista."
        : !listed.length
          ? "Nenhuma empresa encontrada com esse nome ou CNPJ."
          : fresh.more
            ? `Mostrando ${plural(listed.length, "a primeira", `as ${listed.length} primeiras`)}. Refine a busca para achar outra.`
            : null;
  // Read out once the answer came, not at each key while it loads.
  const announcement = busy ? "" : (status ?? (wanted ? count : undefined));
  return (
    <Combobox
      id={id}
      options={listed.map((company) => ({
        id: company.id,
        label: company.name,
        detail: `${formatCnpj(company.cnpj)}${company.archived ? " · arquivada" : ""}`,
      }))}
      selectedId={current?.id}
      selectedLabel={current ? `${current.name} · ${formatCnpj(current.cnpj)}` : ""}
      query={text}
      onQueryChange={setText}
      onSelect={(companyId) => onSelect(companyId as Id<"companies">)}
      busy={busy}
      status={status}
      announcement={announcement}
      disabled={disabled}
      placeholder="Buscar por nome ou CNPJ"
      maxLength={companySearchMaxLength}
      listLabel="Empresas"
      toggleLabel="Mostrar empresas"
    />
  );
}
