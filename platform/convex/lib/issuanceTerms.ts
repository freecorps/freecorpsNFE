/**
 * The terms of the fiscal issuance, pure data: the console imports them from here, and never
 * reaches the deployment profile that `issuanceRelease.ts` reads (#130).
 */

/**
 * Every version of the issuance terms ever offered in the console: the SHA-256 of its archived
 * text, `docs/termos/arquivo/<version>.md`, which is also the text the console shows, and the day
 * it started being asked for new releases (Brasília). A version stays here after a newer one
 * replaces it, since the releases accepted under it still name it.
 */
export const ISSUANCE_TERMS_ARCHIVE: Readonly<Record<string, { sha256: string; since: string }>> = {
  "emissao-fiscal-2026-12-06": {
    sha256: "75004cc194271663e393deca0567e5804761555157e4bc47f68c7bc9c052db30",
    since: "2026-12-06",
  },
};
/** Version the company's manager accepts in the console to release the fiscal issuance. */
export const ISSUANCE_TERMS_VERSION = "emissao-fiscal-2026-12-06";
export const ISSUANCE_TERMS_SHA256 = ISSUANCE_TERMS_ARCHIVE[ISSUANCE_TERMS_VERSION]!.sha256;
