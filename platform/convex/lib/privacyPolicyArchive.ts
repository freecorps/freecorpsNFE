/**
 * Every version of the privacy policy ever published (#428): the SHA-256 of its archived text,
 * `docs/termos/arquivo/<version>.md`, which is also the text the public page `/privacidade` shows,
 * the day it was published (`since`) and the day it takes effect (`effective`, Brasília), which
 * its own text states. A change in what is processed takes effect 30 days after publication
 * (policy, section 9), so a published version can wait for its day while an older one holds; the
 * page says which one holds today (#703). Nobody accepts the policy; the terms of use point to it.
 * A version stays here after a newer one replaces it, and the page keeps listing it.
 * `apps/console/src/terms/privacy-policy.test.tsx` fails if a file and its hash part ways, and if a
 * version takes effect less than 30 days after `since` without `shortNotice`, the reason (a change
 * required by law or security) for the shorter notice.
 *
 * Each publication e-mails the notice of every version still due (#753, `lib/privacyPolicy.ts`,
 * `termsOfUseNotice.ts`) to the owners and admins of every open organization, once per version,
 * unless `noticeWaived` records why the maintainer waived it.
 */
export type PrivacyPolicyEntry = {
  sha256: string;
  since: string;
  effective: string;
  /** Why the version takes effect less than 30 days after `since`. */
  shortNotice?: string;
  /** Why no e-mail notice goes out for this version. */
  noticeWaived?: string;
};
export const PRIVACY_POLICY_ARCHIVE: Readonly<Record<string, PrivacyPolicyEntry>> = {
  "politica-de-privacidade-2026-11-01": {
    sha256: "02742f6e09412c1120dfde651216ce4c4c9c601a63fd453aaf3109dd04a3a899",
    since: "2026-11-01",
    effective: "2026-11-01",
    shortNotice: "Primeira versão: não havia outra a substituir.",
    noticeWaived: "Primeira versão: não havia outra a substituir.",
  },
  "politica-de-privacidade-2026-11-09": {
    sha256: "73bafea7430910be042f4afa890eb02cbfab3450fd4fa30018487b67065050c5",
    since: "2026-11-09",
    effective: "2026-11-09",
    shortNotice: "Sem clientes, o mantenedor dispensou o aviso de 30 dias em 09/11/2026.",
    noticeWaived: "Sem clientes, o mantenedor dispensou o aviso em 09/11/2026.",
  },
  "politica-de-privacidade-2026-12-09": {
    sha256: "02e8ad2ef6b5cae2a8b88be51686197a26040f043e18c733c6e0ae377bbc2824",
    since: "2026-12-09",
    effective: "2027-01-08",
    noticeWaived: "Sem clientes, o mantenedor dispensou o aviso por e-mail em 09/12/2026.",
  },
  "politica-de-privacidade-2026-12-11": {
    sha256: "d62f97c5d33f7788f04085978f9f12b1957c6c927b340608717002a9a0df8956",
    since: "2026-12-11",
    effective: "2027-01-10",
    noticeWaived: "Sem clientes, o dono dispensou o aviso por e-mail em 14/12/2026 (#788).",
  },
  "politica-de-privacidade-2026-12-13": {
    sha256: "5cdf7cc83c392d1c8794ff79518df04da2385eb1196bb6c7c773d79f61851794",
    since: "2026-12-13",
    effective: "2027-01-12",
    noticeWaived: "Sem clientes, o dono dispensou o aviso por e-mail em 14/12/2026 (#788).",
  },
};
/**
 * The newest published version, shown at `/privacidade`: until its `effective` day the page is
 * also the notice, and it names the version that holds meanwhile.
 */
export const PRIVACY_POLICY_VERSION: string = "politica-de-privacidade-2026-12-13";
