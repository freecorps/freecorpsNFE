import {
  PRIVACY_POLICY_ARCHIVE,
  PRIVACY_POLICY_VERSION,
} from "../../../../platform/convex/lib/privacyPolicyArchive";
import {
  TERMS_OF_USE_ARCHIVE,
  TERMS_OF_USE_VERSION,
} from "../../../../platform/convex/lib/termsOfUseArchive";
// The fiscal-core helper itself, not lib/format: the console build imports this module in Node
// (site-plugin.ts), where the workspace packages that lib/format pulls in do not load.
import { formatIsoDate } from "../../../../packages/fiscal-core/src/display";

/**
 * Name and summary of each public legal text (#711): the router names the tab with the title
 * (`routes.tsx`, #657), the page shows the description under its heading (`public-texts.tsx`), and
 * the console build writes both into the static HTML of each address (`site-plugin.ts`), which is
 * what link previews and search engines read.
 */
const termsDate = (version: string | undefined) => {
  const since = version === undefined ? undefined : TERMS_OF_USE_ARCHIVE[version]?.since;
  return since === undefined ? null : formatIsoDate(since);
};
const policyDate = (version: string | undefined) => {
  const since = version === undefined ? undefined : PRIVACY_POLICY_ARCHIVE[version]?.since;
  return since === undefined ? null : formatIsoDate(since);
};

/** "Termos de uso" at the stable address; the address of a version carries its date. */
export const termsOfUseTitle = (version?: string) => {
  const date = termsDate(version);
  return date ? `Termos de uso de ${date}` : "Termos de uso";
};
export const privacyPolicyTitle = (version?: string) => {
  const date = policyDate(version);
  return date ? `Política de privacidade de ${date}` : "Política de privacidade";
};
/** Whether the archive has this version: another address is a missing page (#657). */
export const isTermsOfUseVersion = (version: string | undefined) =>
  version !== undefined && Object.hasOwn(TERMS_OF_USE_ARCHIVE, version);
export const isPrivacyPolicyVersion = (version: string | undefined) =>
  version !== undefined && Object.hasOwn(PRIVACY_POLICY_ARCHIVE, version);
export const termsOfUseDescription = (version: string) =>
  `Termos de uso de ${termsDate(version)}, com a cláusula de operadora, que um proprietário aceita no painel para a organização.`;
export const privacyPolicyDescription = (version: string) =>
  `Política de privacidade e retenção de dados de ${policyDate(version)}.`;

export type LegalPage = {
  path: string;
  /** The file under docs/termos/arquivo/, without `.md`. */
  version: string;
  title: string;
  description: string;
  /**
   * Indexing (#711, the issue's recommendation, confirmed by the maintainer on 12/12/2026): only the
   * stable address (`/termos`, `/privacidade`), which shows the newest published version and says
   * from when it holds, enters the search, with canonical and in sitemap.xml, so a search for the
   * terms of the service finds them. Every address of a version (`/termos/uso/<versão>`,
   * `/privacidade/<versão>`, the newest one included) stays `noindex`: it keeps the text for
   * whoever accepted it, and a search result must not show a replaced text as the one in effect.
   */
  indexable: boolean;
};

/** Every public legal page: the two stable addresses, then each archived version. */
export function legalPages(): LegalPage[] {
  const pages: LegalPage[] = [];
  if (TERMS_OF_USE_VERSION)
    pages.push({
      path: "/termos",
      version: TERMS_OF_USE_VERSION,
      title: termsOfUseTitle(),
      description: termsOfUseDescription(TERMS_OF_USE_VERSION),
      indexable: true,
    });
  pages.push({
    path: "/privacidade",
    version: PRIVACY_POLICY_VERSION,
    title: privacyPolicyTitle(),
    description: privacyPolicyDescription(PRIVACY_POLICY_VERSION),
    indexable: true,
  });
  for (const version of Object.keys(TERMS_OF_USE_ARCHIVE).sort())
    pages.push({
      path: `/termos/uso/${version}`,
      version,
      title: termsOfUseTitle(version),
      description: termsOfUseDescription(version),
      indexable: false,
    });
  for (const version of Object.keys(PRIVACY_POLICY_ARCHIVE).sort())
    pages.push({
      path: `/privacidade/${version}`,
      version,
      title: privacyPolicyTitle(version),
      description: privacyPolicyDescription(version),
      indexable: false,
    });
  return pages;
}
