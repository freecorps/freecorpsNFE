/**
 * The terms of the NFS-e capture (ADR 0018, §6), pure data: the console will import them from
 * here, and never reaches the deployment profile that `nfseCaptureRelease.ts` reads (#130).
 *
 * Every version ever offered goes here with the SHA-256 of its archived text,
 * `docs/termos/arquivo/<version>.md`, and the day it started being asked (Brasília), like
 * `CAPTURE_TERMS_ARCHIVE`. None exists yet: the text comes with the console (#982), after the
 * owner approves it. Until then `NFSE_CAPTURE_TERMS_VERSION` is `null` and no company can
 * release the capture, whatever the deployment switch says.
 */
export const NFSE_CAPTURE_TERMS_ARCHIVE: Readonly<
  Record<string, { sha256: string; since: string }>
> = {};
/** Version the company's manager accepts in the console to release the NFS-e capture. */
export const NFSE_CAPTURE_TERMS_VERSION: string | null = null;
