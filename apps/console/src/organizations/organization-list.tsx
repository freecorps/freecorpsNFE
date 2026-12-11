import { organizationSlugPattern, suggestSlug } from "./organizations";
import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useConvexConnectionState, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { api } from "../../../../platform/convex/_generated/api";
import { taskSearch } from "../console-task";
import { More } from "../lib/load-more";
import { Button, buttonClass } from "../ui/button";
import { FormField, Input, controlProps } from "../ui/form";
import { Icon } from "../ui/icons";
import { Card, EmptyState, Page, PageHeader, SkeletonBlock } from "../ui/layout";
import { Pending, Feedback, failure, textField, labels } from "./organization-forms";
import { preloadWhenIdle } from "../lib/when-idle";
/**
 * The acceptance of the terms of use, with the archived text of every version (#566): downloaded
 * only while the server has a version in effect for a new organization to accept.
 */
const TermsOfUseAcceptance = lazy(() =>
  import("../terms/terms-of-use").then((m) => ({ default: m.TermsOfUseAcceptance })),
);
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
  // The version of the terms of use a new organization accepts; null while none is current.
  const terms = useQuery(api.termsOfUse.current, {});
  // Same rule as the shell (#538): only an explicit `false` hides the invitation, which can only
  // reach a person by e-mail; the route stays reachable for links already sent.
  const invitations = useQuery(api.account.capabilities)?.invitationEmail !== false;
  // The version whose box was checked: a newer version arriving while the page is open is unchecked.
  const [acceptedTerms, setAcceptedTerms] = useState<string | null>(null);
  const termsAccepted = !!terms && acceptedTerms === terms.version;
  const navigate = useNavigate();
  // The task chosen before the account (#510) goes on to the Início of the organization opened.
  const task = taskSearch((useSearch({ strict: false }) as { tarefa?: unknown }).tarefa);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [name, setName] = useState(""),
    // null while the address follows the name; the typed value once the person edits it.
    [typedSlug, setTypedSlug] = useState<string | null>(null);
  const slug = typedSlug ?? suggestSlug(name);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const result = await create({
        name: textField(form, "name"),
        slug: textField(form, "slug"),
        ...(terms ? { termsOfUse: terms.version } : {}),
      });
      await navigate({
        to: "/app/$organizationSlug",
        params: { organizationSlug: result.slug },
        search: task,
      });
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
                    to="/app/$organizationSlug"
                    params={{ organizationSlug: org.slug }}
                    search={task}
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
            <More status={status} loadMore={loadMore} />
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
          <form className="ui-form" onSubmit={submit} aria-busy={busy}>
            <FormField id="organization-name" label="Nome da organização">
              <Input
                id="organization-name"
                name="name"
                minLength={2}
                maxLength={80}
                required
                disabled={busy}
                autoComplete="organization"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </FormField>
            <FormField
              id="organization-slug"
              label="Endereço da organização"
              help="Sugerido a partir do nome. Letras minúsculas, números e hífens, como minha-equipe. Este endereço será permanente."
            >
              <Input
                {...controlProps("organization-slug", undefined, true)}
                name="slug"
                className="ui-mono"
                minLength={3}
                maxLength={48}
                pattern={organizationSlugPattern}
                value={slug}
                onChange={(event) => setTypedSlug(event.target.value)}
                required
                disabled={busy}
                autoCapitalize="none"
                autoComplete="off"
              />
            </FormField>
            {terms && (
              <Suspense fallback={<SkeletonBlock label="Carregando os termos de uso…" />}>
                <TermsOfUseAcceptance
                  version={terms.version}
                  accepted={termsAccepted}
                  onChange={(accepted) => setAcceptedTerms(accepted ? terms.version : null)}
                  disabled={busy}
                />
              </Suspense>
            )}
            <Feedback error={error} />
            <div>
              <Button
                type="submit"
                variant="primary"
                loading={busy}
                loadingLabel="Criando…"
                disabled={terms === undefined || (terms !== null && !termsAccepted)}
              >
                Criar organização
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </Page>
  );
}
