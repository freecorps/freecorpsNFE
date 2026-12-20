/**
 * The capture terms, pure data: the console imports them from here, and never reaches the
 * deployment profile that `fiscalCaptureRelease.ts` reads (#130).
 */

/**
 * Every version of the capture terms ever offered in the console: the SHA-256 of its archived text,
 * `docs/termos/arquivo/<version>.md`, which is also the text the console shows, and the day it
 * started being asked for new releases (Brasília). A version stays here after a newer one replaces
 * it: the releases accepted under it still name it, and the newer one's `since` is the day it was
 * replaced. `apps/console/src/terms/capture-terms.test.tsx` fails if a file and its hash part ways.
 */
export const CAPTURE_TERMS_ARCHIVE: Readonly<Record<string, { sha256: string; since: string }>> = {
  "captura-fiscal-2026-10-22": {
    sha256: "46dfca81f3c7413e2001d76c011417a9fd03a1f4bb3a863af7e7811a37379daa",
    since: "2026-10-22",
  },
};
/**
 * Version of the terms the company's manager accepts in the console to release the capture. A new
 * text is a new version, archived next to the old one, and only applies to new releases.
 */
export const CAPTURE_TERMS_VERSION = "captura-fiscal-2026-10-22";
export const CAPTURE_TERMS_SHA256 = CAPTURE_TERMS_ARCHIVE[CAPTURE_TERMS_VERSION]!.sha256;

/**
 * Days a company released under an older version has to accept the current one, counted from the
 * current version's `since` (#428). Past them, its queries wait for the acceptance, as in the
 * general stop: the release, its keys and what was received stay.
 */
export const CAPTURE_TERMS_REACCEPT_DAYS = 30;
