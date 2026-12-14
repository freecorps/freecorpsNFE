import { createContext, useCallback, useContext, useState } from "react";
import { useMatches, useParams } from "@tanstack/react-router";
import { useConvexConnectionState, useQuery } from "convex/react";
import { api } from "../../../../platform/convex/_generated/api";
import { discardDrafts } from "../lib/form-drafts";
import { takeOrganizationKey } from "./organization-prewarm";
import type { OrganizationView } from "./organization-scope";
import type { Organization } from "./organizations";

/**
 * The entry of the organization context: one per address and per connection
 * (docs/desenvolvimento/frontend.md, "Entrada de contexto"). It follows the router and the
 * connection, not the page: the shell opens it (`AppShell`) and hands it down, so the shell and
 * the organization layout (`OrganizationFrame`) draw the same answer of `organizations.context`
 * in the same render. Moving between pages of the organization keeps it; another address, a
 * disconnect or a reconnect is another entry, with a fresh query key.
 */
/**
 * The query key of the organization's pages: the entry's key and the membership's version, so
 * another role or grant asks again. The shell's bell uses it too, so the bell and the Início
 * share one `consoleHome.alerts` subscription (#569).
 */
export const pageContextKey = (contextKey: string, org: Pick<Organization, "membershipVersion">) =>
  `${contextKey}:${org.membershipVersion}`;

export type OrganizationEntry = {
  /** `slug:connectionCount`: the layout remounts its forms and queries when it changes. */
  key: string;
  slug: string;
  /** The query key of this entry; the cold load may have asked for it already (organization-prewarm). */
  contextKey: string;
  /** `undefined` while the server answers; `null` when the address does not open for this person. */
  org: Organization | null | undefined;
  /** The person chose another organization: shell and page let go of this one before the router moves. */
  leaving: boolean;
  /** Called before switching organization: drafts go, and shell and page unmount the organization. */
  leave: () => void;
};

/**
 * Opens the entry of the address the router shows, while the connection is up. `enabled` is false
 * while the session is still being checked: nothing private is asked before it.
 */
export function useOpenOrganizationEntry(enabled: boolean): OrganizationEntry | null {
  const { organizationSlug } = useParams({ strict: false });
  const connection = useConvexConnectionState();
  const key =
    enabled && organizationSlug && connection.isWebSocketConnected
      ? `${organizationSlug}:${connection.connectionCount}`
      : null;
  const [opened, setOpened] = useState<{
    key: string | null;
    slug: string;
    contextKey: string;
    leaving: boolean;
  }>({ key: null, slug: "", contextKey: "", leaving: false });
  // Another address or connection is another entry, adjusted in the same render that shows it:
  // a fresh key (or the one the cold load already asked for), never the previous one. The React
  // Compiler keeps the new entry by `key`; that is right, because this branch only runs after the
  // key changed, so returning to an address always passes through another key (or none) first.
  let entry = opened;
  if (opened.key !== key) {
    entry =
      key && organizationSlug
        ? {
            key,
            slug: organizationSlug,
            contextKey: takeOrganizationKey(organizationSlug) ?? crypto.randomUUID(),
            leaving: false,
          }
        : { key: null, slug: "", contextKey: "", leaving: false };
    setOpened(entry);
  }
  const org = useQuery(
    api.organizations.context,
    entry.key ? { slug: entry.slug, contextKey: entry.contextKey } : "skip",
  );
  const leave = useCallback(() => {
    discardDrafts();
    setOpened((current) => ({ ...current, leaving: true }));
  }, []);
  if (!entry.key) return null;
  return {
    key: entry.key,
    slug: entry.slug,
    contextKey: entry.contextKey,
    org,
    leaving: entry.leaving,
    leave,
  };
}

const EntryContext = createContext<OrganizationEntry | null>(null);
export const OrganizationEntryProvider = EntryContext.Provider;
/** The entry the shell opened for the address; `null` outside an organization or while offline. */
export function useOrganizationEntry() {
  return useContext(EntryContext);
}
/** The page of the organization the router shows, as its route marks it (`staticData`). */
export function useRoutedOrganizationView(): OrganizationView {
  const view = useMatches({
    select: (matches) => matches[matches.length - 1]?.staticData.organizationView,
  });
  return view ?? "overview";
}
