/**
 * The terms of the NFS-e capture (ADR 0018, §6), pure data: the console imports them from
 * here, and never reaches the deployment profile that `nfseCaptureRelease.ts` reads (#130).
 *
 * Every version ever offered goes here with the SHA-256 of its archived text,
 * `docs/termos/arquivo/<version>.md`, and the day it started being asked (Brasília), like
 * `CAPTURE_TERMS_ARCHIVE`. The owner approves each text before it enters.
 */
export const NFSE_CAPTURE_TERMS_ARCHIVE: Readonly<
  Record<string, { sha256: string; since: string }>
> = {
  "captura-nfse-2026-12-23": {
    sha256: "d8ae7ef918fe83c19c250a98a4e31307671cb263ec6356444e3b74571f846fec",
    since: "2026-12-23",
  },
};
/**
 * Version the company's manager accepts in the console to release the NFS-e capture. `null` closes
 * new releases, whatever the deployment switch says; the ones that hold stay.
 */
export const NFSE_CAPTURE_TERMS_VERSION: string | null = "captura-nfse-2026-12-23";
