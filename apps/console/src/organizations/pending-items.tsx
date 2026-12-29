import { useState, useSyncExternalStore } from "react";
import type { FunctionReturnType } from "convex/server";
import { clock } from "../lib/page-queries";
import type { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "./organizations";

/**
 * Uma pendência, como o Início e o sino da lateral a mostram, e para onde leva. O texto de cada
 * tipo fica em `pending-text.ts`, que traz as mensagens da captura e por isso só carrega com o
 * Início, com o sino que tem algo a mostrar ou com a aba Captura, que no Sandbox avisa das
 * capturas de Produção (#1210). Os três leem `consoleHome.alerts` com os mesmos argumentos
 * (`alertsArgs`), então o console mantém uma assinatura só (#569).
 */
export type Alerts = FunctionReturnType<typeof api.consoleHome.alerts>;
export type Pending = Alerts["pending"][number];

/**
 * One clock, rounded to the hour, for the bell, the Início and the capture tab: the shell stays mounted for hours,
 * so it moves on (a certificate that expired, a month that turned), and every reader sees the
 * same value at the same moment. They then ask `consoleHome.alerts` with the
 * same arguments, one subscription, and the Início's month and pending items share one month
 * (#569). One timer runs while someone reads it.
 */
let hour = clock();
const readers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
/** Moves the shared value only when the hour or the month changed, so its identity holds. */
function tick() {
  const next = clock();
  if (next.asOf === hour.asOf && next.monthStart === hour.monthStart) return false;
  hour = next;
  return true;
}
function subscribe(reader: () => void) {
  readers.add(reader);
  timer ??= setInterval(() => {
    if (tick()) for (const notify of readers) notify();
  }, 60_000);
  return () => {
    readers.delete(reader);
    if (readers.size || timer === null) return;
    clearInterval(timer);
    timer = null;
  };
}
/**
 * The shared hour, for the route's prewarm too, so it asks what the page will. Without a running
 * timer, the first reader takes the current hour.
 */
export const hourClock = () => {
  if (timer === null) tick();
  return hour;
};
export const useHourClock = () => useSyncExternalStore(subscribe, hourClock, hourClock);

/**
 * The last answer of a query while the next one loads, for the same `scope` only: the turn of
 * the hour opens another subscription, and the page does not go back to loading for it.
 */
export function useKept<T>(answer: T | undefined, scope: string): T | undefined {
  const [kept, keep] = useState<{ scope: string; answer: T } | null>(null);
  if (answer !== undefined && (kept?.answer !== answer || kept.scope !== scope))
    keep({ scope, answer });
  return answer ?? (kept?.scope === scope ? kept.answer : undefined);
}

/**
 * A tela que resolve a pendência: a emissão, a importação ou a aba da empresa. A emissão abre no
 * ambiente dela, seja qual for o escolhido (#1353, #1356); a NF-e só existe no Sandbox,
 * e a tela dela oferece a troca com Produção escolhida.
 */
export function pendingTarget(org: Organization, item: Pending) {
  const params = { organizationSlug: org.slug };
  const issuance = { company: item.companyId, issuance: item.recordId ?? undefined };
  if (item.model)
    return { to: "/app/$organizationSlug/nfe-issuances", params, search: issuance } as const;
  if (item.kind.startsWith("issuance"))
    return {
      to: "/app/$organizationSlug/issuances",
      params,
      search: { ...issuance, env: item.environment },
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
