import { organizationSlugPattern, suggestSlug } from "./organizations";
import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  useConvexConnectionState,
  useMutation,
  usePaginatedQuery,
  useQueries,
  useQuery,
} from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import { entryPlans, entrySearch, organizationEntry, type EntrySearch } from "../console-task";
import { PLATFORM_PLANS } from "../../../../platform/convex/lib/planCatalog";
import { organizationCapabilities } from "@freecorps/contracts/organizations";
import { reportError } from "../lib/error-report";
import { More } from "../lib/load-more";
import { isAccessFailure } from "../lib/route-errors";
import { Button, buttonClass } from "../ui/button";
import { FormField, Input, controlProps, focusField, type FieldErrors } from "../ui/form";
import { Icon } from "../ui/icons";
import {
  Callout,
  Card,
  DisabledReason,
  EmptyState,
  Page,
  PageHeader,
  SkeletonBlock,
} from "../ui/layout";
import { Pending, Feedback, failure, textField, labels } from "./organization-forms";
import { preloadWhenIdle } from "../lib/when-idle";

/** "Essencial mensal": the paid plan chosen in the signup, by the catalog's name. */
const chosenPlanName = ({ plano, ciclo }: EntrySearch) =>
  plano ? `${PLATFORM_PLANS[entryPlans[plano]].name} ${ciclo ?? "mensal"}` : "";
/**
 * The acceptance of the terms of use, with the archived text of every version (#566): downloaded
 * only while the server has a version in effect for a new organization to accept.
 */
const TermsOfUseFormAcceptance = lazy(() =>
  import("../terms/terms-of-use").then((m) => ({ default: m.TermsOfUseFormAcceptance })),
);
const TERMS_FIELD = "organization-terms";
const TERMS_REASON = "organization-terms-reason";
const termsQuery = { terms: { query: api.termsOfUse.current, args: {} } };
/**
 * The version of the terms of use a new organization accepts; null while none is current. A
 * failed read stays in the form (#1141) and leaves the list usable; losing the session or the
 * access still takes the page.
 */
function useCurrentTerms() {
  const answer = useQueries(termsQuery).terms as
    | FunctionReturnType<typeof api.termsOfUse.current>
    | Error
    | undefined;
  const failed = answer instanceof Error ? answer : null;
  useEffect(() => {
    if (failed) reportError(failed);
  }, [failed]);
  if (failed && isAccessFailure(failed)) throw failed;
  return { terms: answer instanceof Error ? undefined : answer, termsFailed: failed !== null };
}
const slugFormat = new RegExp(`^${organizationSlugPattern}$`);
/** What keeps a new organization from being sent, by field id, in the order of the form. */
export function creationErrors({
  name,
  slug,
  termsMissing,
}: {
  name: string;
  slug: string;
  termsMissing: boolean;
}): FieldErrors {
  const errors: FieldErrors = {};
  if (name.trim().length < 2)
    errors["organization-name"] = "Informe o nome da organização, com pelo menos 2 caracteres.";
  if (!slugFormat.test(slug))
    errors["organization-slug"] =
      "Use de 3 a 48 letras minúsculas, números e hífens, sem hífen no começo nem no fim.";
  if (termsMissing)
    errors[TERMS_FIELD] = "Marque o aceite dos termos de uso para criar a organização.";
  return errors;
}
export function OrganizationHome() {
  const connection = useConvexConnectionState();
  // From the list, the next screen is almost always an organization's Início: its layout and page
  // download while the person reads the list, as when they were one chunk with it.
  useEffect(
    () =>
      preloadWhenIdle(
        () => import("./organization-layout"),
        () => import("./organization-home"),
      ),
    [],
  );
  return connection.isWebSocketConnected ? (
    <OrganizationList key={connection.connectionCount} />
  ) : (
    <Pending />
  );
}
function OrganizationList() {
  const [contextKey] = useState(() => crypto.randomUUID());
  const { results, status, loadMore } = usePaginatedQuery(
    api.organizations.listMine,
    { contextKey },
    { initialNumItems: 20 },
  );
  const create = useMutation(api.organizations.create);
  const { terms, termsFailed } = useCurrentTerms();
  // Same rule as the shell (#538): only an explicit `false` hides the invitation, which can only
  // reach a person by e-mail; the route stays reachable for links already sent.
  const invitations = useQuery(api.account.capabilities)?.invitationEmail !== false;
  // The version whose box was checked: a newer version arriving while the page is open is unchecked.
  const [acceptedTerms, setAcceptedTerms] = useState<string | null>(null);
  const termsAccepted = !!terms && acceptedTerms === terms.version;
  const navigate = useNavigate();
  // The task (#510) or destination (#758) chosen before the account goes on to the organization.
  const entry = entrySearch(useSearch({ strict: false }) as Parameters<typeof entrySearch>[0]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [name, setName] = useState(""),
    // null while the address follows the name; the typed value once the person edits it.
    [typedSlug, setTypedSlug] = useState<string | null>(null);
  const slug = typedSlug ?? suggestSlug(name);
  // The form sends and says what is missing, field by field, like the others (#658).
  const [errors, setErrors] = useState<FieldErrors>({});
  const forget = (field: string) =>
    setErrors((current) => {
      if (!(field in current)) return current;
      const { [field]: _fixed, ...rest } = current;
      return rest;
    });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const refused = creationErrors({
      name: textField(form, "name"),
      slug: textField(form, "slug"),
      termsMissing: !!terms && !termsAccepted,
    });
    setErrors(refused);
    setError("");
    const first = Object.keys(refused)[0];
    // Without the text of the version, the box stays disabled: what is missing is a reload.
    const box = document.getElementById(TERMS_FIELD);
    if (first === TERMS_FIELD && !(box instanceof HTMLInputElement && !box.disabled)) {
      setErrors({});
      setError(
        box
          ? "Esta página não tem o texto dos termos de uso em vigor. Recarregue a página para ler os termos antes de aceitar."
          : // The acceptance is a lazy chunk: sent before it arrived, there is no box to point at yet.
            "Os termos de uso ainda estão carregando. Leia-os e marque o aceite para criar a organização.",
      );
      return;
    }
    if (first) {
      focusField(first);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await create({
        name: textField(form, "name"),
        slug: textField(form, "slug"),
        ...(terms ? { termsOfUse: terms.version } : {}),
      });
      // Who creates the organization is its owner.
      await navigate(organizationEntry(result.slug, entry, true));
    } catch (error) {
      setError(failure(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page>
      <PageHeader
        title="Organizações"
        description="Cada organização reúne sua equipe e mantém os próprios dados e permissões."
        actions={
          invitations ? (
            <Link className={buttonClass()} to="/accept-invitation">
              Aceitar um convite
            </Link>
          ) : undefined
        }
      />
      <div className="gestao-grid">
        <Card title="Suas organizações" flush>
          {status === "LoadingFirstPage" ? (
            <div className="gestao-body">
              <SkeletonBlock label="Carregando suas organizações…" />
            </div>
          ) : results.length ? (
            <ul className="gestao-links" aria-label="Organizações disponíveis">
              {results.map((org) => (
                <li key={org.id}>
                  <Link
                    {...organizationEntry(
                      org.slug,
                      entry,
                      organizationCapabilities(org.role).manageOrganization,
                    )}
                  >
                    <span className="gestao-cell">
                      <strong>{org.name}</strong>
                      {/* O endereço separa organizações de mesmo nome (#649). */}
                      <span className="gestao-meta">
                        {labels[org.role]} · endereço {org.slug}
                      </span>
                    </span>
                    <Icon name="arrowRight" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              icon="users"
              headingLevel={3}
              title="Seu primeiro espaço de trabalho"
              description={
                invitations
                  ? "Use o formulário para criar uma organização ou aceite o convite da sua equipe."
                  : "Use o formulário para criar uma organização."
              }
            />
          )}
          <div className="gestao-footer">
            <More list="organizações" status={status} results={results} loadMore={loadMore} />
          </div>
        </Card>
        <Card
          title="Criar organização"
          description={
            invitations
              ? "Você será o primeiro proprietário e poderá convidar outras pessoas."
              : "Você será o primeiro proprietário."
          }
        >
          <form className="ui-form" onSubmit={submit} aria-busy={busy} noValidate>
            <FormField
              id="organization-name"
              label="Nome da organização"
              error={errors["organization-name"]}
            >
              <Input
                {...controlProps("organization-name", errors["organization-name"])}
                name="name"
                minLength={2}
                maxLength={80}
                required
                disabled={busy}
                autoComplete="organization"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  forget("organization-name");
                  // The suggested address follows the name.
                  if (typedSlug === null) forget("organization-slug");
                }}
              />
            </FormField>
            <FormField
              id="organization-slug"
              label="Endereço da organização"
              help="Sugerido a partir do nome. Letras minúsculas, números e hífens, como minha-equipe. Este endereço será permanente."
              error={errors["organization-slug"]}
            >
              <Input
                {...controlProps("organization-slug", errors["organization-slug"], true)}
                name="slug"
                className="ui-mono"
                minLength={3}
                maxLength={48}
                pattern={organizationSlugPattern}
                value={slug}
                onChange={(event) => {
                  setTypedSlug(event.target.value);
                  forget("organization-slug");
                }}
                required
                disabled={busy}
                autoCapitalize="none"
                autoComplete="off"
              />
            </FormField>
            {termsFailed ? (
              <Callout
                tone="danger"
                role="alert"
                actions={
                  <Button onClick={() => window.location.reload()}>Recarregar a página</Button>
                }
              >
                Não foi possível carregar os termos de uso. Recarregue a página para tentar de novo.
              </Callout>
            ) : terms === undefined ? (
              <SkeletonBlock label="Carregando os termos de uso…" />
            ) : null}
            {terms && (
              <Suspense fallback={<SkeletonBlock label="Carregando os termos de uso…" />}>
                <TermsOfUseFormAcceptance
                  version={terms.version}
                  accepted={termsAccepted}
                  onChange={(accepted) => {
                    setAcceptedTerms(accepted ? terms.version : null);
                    forget(TERMS_FIELD);
                  }}
                  disabled={busy}
                  id={TERMS_FIELD}
                  error={errors[TERMS_FIELD]}
                />
              </Suspense>
            )}
            {entry.plano ? (
              <Callout tone="info" title={`Plano escolhido: ${chosenPlanName(entry)}`}>
                Depois de criar a organização, você confirma a contratação e paga no cartão, pelo
                Stripe. Até lá, nada é cobrado, e a organização começa no Sandbox.
              </Callout>
            ) : null}
            <Feedback error={error} />
            <div className="ui-actions">
              <Button
                type="submit"
                variant="primary"
                loading={busy}
                loadingLabel="Criando…"
                disabled={terms === undefined}
                aria-describedby={terms === undefined ? TERMS_REASON : undefined}
              >
                {entry.plano ? "Criar organização e contratar" : "Criar organização"}
              </Button>
              {terms === undefined ? (
                <DisabledReason id={TERMS_REASON}>
                  {termsFailed
                    ? "Sem os termos de uso, não é possível criar a organização."
                    : "Os termos de uso ainda estão carregando."}
                </DisabledReason>
              ) : null}
            </div>
          </form>
        </Card>
      </div>
    </Page>
  );
}
