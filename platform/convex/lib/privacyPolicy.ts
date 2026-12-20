import { PRIVACY_POLICY_ARCHIVE, PRIVACY_POLICY_VERSION } from "./privacyPolicyArchive";

const DAY = 86_400_000;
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
    .map(([version, entry]) => {
      const since = brasiliaMidnight(entry.since);
      const effectiveAt = brasiliaMidnight(entry.effective);
      // A version that holds on the day it is published (a change required by law or security,
      // `shortNotice`) is still noticed "com aviso" (section 9) on that day.
      return { version, since, effectiveAt, dueUntil: Math.max(effectiveAt, since + DAY) };
    });
}

/**
 * The version an operator's `status` reads by default: the newest one whose notice was not
 * waived, whether or not its notice is still due. A query never reads the clock (#45); `status`
 * takes another version by name.
 */
export function newestNoticedPrivacyPolicy() {
  return noticedVersions()[0]?.version ?? null;
}

/**
 * The versions whose e-mail notice is due (#753, policy section 9), newest first: every published
 * one whose notice was not waived (`noticeWaived`) and that does not hold yet, or holds since the
 * day it was published. Each has its own sweep, so neither a newer change nor a newer waived
 * correction cancels the notice of an earlier change still waiting for its day. Once a version
 * holds, a late notice says nothing new, and nothing is sent. Reads the clock: mutations and
 * actions only.
 */
export function privacyPolicyNoticesDue(now = Date.now()) {
  return noticedVersions()
    .filter((entry) => now < entry.dueUntil)
    .map(({ version, since, effectiveAt }) => ({ version, since, effectiveAt }));
}
