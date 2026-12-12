import { useSyncExternalStore, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  rememberedOrganizationSlug,
  subscribeRememberedOrganization,
} from "../session/session-handoff";

/** O início: a última organização deste navegador, direto, ou `/console`, que a encontra. */
export function HomeLink({
  className,
  children,
  ...rest
}: {
  className?: string;
  children: ReactNode;
  "aria-label"?: string;
}) {
  const slug = useSyncExternalStore(
    subscribeRememberedOrganization,
    rememberedOrganizationSlug,
    () => undefined,
  );
  return slug ? (
    <Link
      to="/app/$organizationSlug"
      params={{ organizationSlug: slug }}
      // "Voltar ao painel" numa página da organização não é a página atual (#658).
      activeOptions={{ exact: true }}
      className={className}
      {...rest}
    >
      {children}
    </Link>
  ) : (
    <Link to="/console" activeOptions={{ exact: true }} className={className} {...rest}>
      {children}
    </Link>
  );
}
