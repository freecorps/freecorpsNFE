import { PRIVACY_POLICY_ARCHIVE, PRIVACY_POLICY_VERSION } from "./privacyPolicyArchive";

/** Midnight in Brasília (UTC−3 all year since 2019) of an "AAAA-MM-DD" day. */
const brasiliaMidnight = (day: string) => Date.parse(`${day}T00:00:00-03:00`);

/**
 * The published versions whose notice was not waived, newest first (by `since`, then
 * `effective`), with their days as instants. Reads no clock.
 */
function noticedVersions() {
  if (!PRIVACY_POLICY_ARCHIVE[PRIVACY_POLICY_VERSION])
    throw new Error("Current privacy policy missing from the archive");
  return Object.entries(PRIVACY_POLICY_ARCHIVE)
    .filter(([, entry]) => entry.noticeWaived === undefined)
    .sort(
      ([, a], [, b]) => b.since.localeCompare(a.since) || b.effective.localeCompare(a.effective),
    )
    .map(([version, entry]) => ({
      version,
      since: brasiliaMidnight(entry.since),
      effectiveAt: brasiliaMidnight(entry.effective),
    }));
}

/**
 * The version an operator's `status` reads by default: the newest one whose notice was not
 * waived, whether or not it holds yet. A query never reads the clock (#45).
 */
export function newestNoticedPrivacyPolicy() {
  return noticedVersions()[0]?.version ?? null;
}

/**
 * The version whose e-mail notice is due (#753, policy section 9): the newest published one that
 * does not hold yet and whose notice was not waived (`noticeWaived`). A newer waived version, a
 * correction, does not cancel the notice of an earlier change still waiting for its day. Once a
 * version holds, a late notice says nothing new, and nothing is sent. Reads the clock: mutations
 * and actions only.
 */
export function privacyPolicyNoticeDue(now = Date.now()) {
  return noticedVersions().find((entry) => now < entry.effectiveAt) ?? null;
}
