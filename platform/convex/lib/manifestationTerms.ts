/**
 * The terms of the awareness event (Ciência da Operação, #590), pure data: the console imports
 * them from here, as the issuance's (`issuanceTerms.ts`).
 */

/**
 * Every version ever offered in the console: the SHA-256 of its archived text,
 * `docs/termos/arquivo/<version>.md`, which is also the text the console shows, and the day it
 * started being asked (Brasília). A version stays here after a newer one replaces it, since the
 * acceptances recorded under it still name it.
 */
export const MANIFEST_TERMS_ARCHIVE: Readonly<Record<string, { sha256: string; since: string }>> = {
  "ciencia-operacao-2026-12-19": {
    sha256: "110864ef09ff56fb06ffbbfce45111dfe02c3e5503f418057a6b190f85bd7bed",
    since: "2026-12-19",
  },
};
/** Version an owner or admin accepts before the company's first awareness. */
export const MANIFEST_TERMS_VERSION = "ciencia-operacao-2026-12-19";
export const MANIFEST_TERMS_SHA256 = MANIFEST_TERMS_ARCHIVE[MANIFEST_TERMS_VERSION]!.sha256;
