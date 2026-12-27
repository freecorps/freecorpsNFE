import { Component, type ReactNode } from "react";
import { Link, useParams } from "@tanstack/react-router";
import { errorCode } from "./errors";
import { Button, buttonClass } from "../ui/button";
import { Page, PageHeader } from "../ui/layout";
import { reportError } from "./error-report";
import { keepPlace } from "./screen";
import { HomeLink } from "../organizations/home-link";

/**
 * Codes with which the server says the session or the access is no longer valid
 * (`requireUser`/`requireMembership` in `platform/convex/lib/organizationAccess.ts` and
 * `access.ts`). Only these send the person to check the session again; any other failure of a
 * page stays in the console: a record that is gone leads back to its list, and a lost connection
 * or a chunk that did not load offers a retry.
 */
const accessCodes = new Set(["UNAUTHENTICATED", "EMAIL_UNVERIFIED", "ACCESS_DENIED"]);
export function isAccessFailure(error: unknown) {
  return accessCodes.has(errorCode(error));
}

type NoticeProps = {
  eyebrow?: string;
  title: string;
  children: ReactNode;
  action?: ReactNode;
};
/** `Notice` inside a page that is already on screen, in the place of the record it opened. */
export function RecordNotice({ eyebrow, title, children, action }: NoticeProps) {
  return (
    <div role="alert">
      <PageHeader eyebrow={eyebrow} title={title} description={children} actions={action} />
    </div>
  );
}
/** A screen that could not open, with what to do next. One heading, announced on arrival. */
export function Notice(props: NoticeProps) {
  return (
    <Page>
      <RecordNotice {...props} />
    </Page>
  );
}

/**
 * The way out of a record that no longer opens: the list its address belongs to, or the
 * organization's Início where the address names no record (the company of the query is gone).
 */
function BackToList() {
  const { organizationSlug, companyId, projectId } = useParams({ strict: false });
  const className = buttonClass();
  if (!organizationSlug) return <HomeLink className={className}>Voltar ao painel</HomeLink>;
  if (companyId)
    return (
      <Link
        className={className}
        to="/app/$organizationSlug/companies"
        params={{ organizationSlug }}
        activeOptions={{ exact: true }}
      >
        Voltar às empresas
      </Link>
    );
  if (projectId)
    return (
      <Link
        className={className}
        to="/app/$organizationSlug/developer/$developerSection"
        params={{ organizationSlug, developerSection: "projects" }}
        activeOptions={{ exact: true }}
      >
        Ver os projetos
      </Link>
    );
  return (
    <Link
      className={className}
      to="/app/$organizationSlug"
      params={{ organizationSlug }}
      activeOptions={{ exact: true }}
    >
      Voltar ao Início
    </Link>
  );
}

/** What a failed page shows: the access check, the way back to the list, or an in-place retry. */
export function ErrorNotice({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (errorCode(error) === "ORGANIZATION_ARCHIVED")
    return (
      <Notice
        title="Organização em arquivo econômico"
        action={<Button onClick={onRetry}>Verificar acesso</Button>}
      >
        Os dados fiscais e as novas operações desta organização ficam indisponíveis até a
        reativação, que não é imediata. O aviso no alto da página diz desde quando e o que fazer.
      </Notice>
    );
  if (isAccessFailure(error))
    return (
      <Notice
        title="Não foi possível confirmar o acesso"
        action={
          <a className={buttonClass()} href="/login">
            Verificar sessão novamente
          </a>
        }
      >
        A sessão pode ter expirado ou sua permissão foi alterada.
      </Notice>
    );
  // A record that is gone and one outside the person's organizations answer alike (NOT_FOUND).
  // Asking again answers the same, so there is no retry.
  if (errorCode(error) === "NOT_FOUND")
    return (
      <Notice title="Registro não encontrado" action={<BackToList />}>
        Ele pode ter sido removido, ou você não tem mais acesso a ele. Você continua no painel e
        nada foi alterado.
      </Notice>
    );
  return (
    <Notice
      title="Não foi possível carregar esta página"
      action={<Button onClick={onRetry}>Tentar novamente</Button>}
    >
      Confira sua conexão e tente novamente. Você continua no painel e nada foi alterado.
    </Notice>
  );
}

/**
 * Error boundary of the console: a failed read shows `fallback` (by default, the page notice)
 * instead of taking down what is around it. It forgets the failure when `resetKey` changes
 * (another address, session, query or record) or when the fallback calls `reset`, without
 * remounting what it wraps while nothing failed.
 */
export class ErrorBoundary extends Component<
  {
    resetKey?: string;
    children: ReactNode;
    fallback?: ReactNode | ((error: unknown, reset: () => void) => ReactNode);
  },
  { failed: boolean; error: unknown; resetKey?: string }
> {
  override state = { failed: false, error: null as unknown, resetKey: this.props.resetKey };
  static getDerivedStateFromProps(
    props: { resetKey?: string },
    state: { failed: boolean; resetKey?: string },
  ) {
    if (props.resetKey === state.resetKey) return null;
    return { failed: false, error: null, resetKey: props.resetKey };
  }
  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }
  // A defect, not a domain answer, reaches the operator (#665); the notice stays the same.
  override componentDidCatch(error: unknown) {
    reportError(error);
  }
  reset = () => {
    keepPlace();
    this.setState({ failed: false, error: null });
  };
  override render() {
    if (!this.state.failed) return this.props.children;
    const { fallback } = this.props;
    if (typeof fallback === "function") return fallback(this.state.error, this.reset);
    return fallback === undefined ? (
      <ErrorNotice error={this.state.error} onRetry={this.reset} />
    ) : (
      fallback
    );
  }
}
