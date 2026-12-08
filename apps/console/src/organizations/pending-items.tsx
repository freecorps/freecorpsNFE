import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "./organizations";

/**
 * Uma pendência, como o Início e o sino da lateral a mostram, e para onde leva. O texto de cada
 * tipo fica em `pending-text.ts`, que traz as mensagens da captura e por isso só carrega com o
 * Início ou com o sino aberto. `consoleHome.summary` e `consoleHome.alerts` devolvem a mesma forma e a mesma ordem.
 */
export type Pending = FunctionReturnType<typeof api.consoleHome.alerts>["pending"][number];

/**
 * The month and the clock come from the browser: the query does not read the time. The hour is
 * rounded so the subscription stays the same while the page is open.
 */
export function clock() {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  return {
    monthStart,
    asOf: Math.max(monthStart, Math.floor(now.getTime() / 3_600_000) * 3_600_000),
  };
}

/** A tela que resolve a pendência: a emissão, a importação ou a aba da empresa. */
export function pendingTarget(org: Organization, item: Pending) {
  const params = { organizationSlug: org.slug };
  if (item.kind.startsWith("issuance"))
    return {
      to: "/app/$organizationSlug/issuances",
      params,
      search: { company: item.companyId, issuance: item.recordId ?? undefined },
    } as const;
  if (item.kind === "import-failed")
    return {
      to: "/app/$organizationSlug/imports",
      params,
      search: { company: item.companyId, batch: item.recordId ?? undefined },
    } as const;
  return {
    to: "/app/$organizationSlug/companies/$companyId",
    params: { ...params, companyId: item.companyId },
    search: { aba: item.kind.startsWith("capture") ? "captura" : "certificado" },
  } as const;
}
