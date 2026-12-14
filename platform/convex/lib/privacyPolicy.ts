import { PRIVACY_POLICY_ARCHIVE, PRIVACY_POLICY_VERSION } from "./privacyPolicyArchive";

/** Midnight in Brasília (UTC−3 all year since 2019) of an "AAAA-MM-DD" day. */
const brasiliaMidnight = (day: string) => Date.parse(`${day}T00:00:00-03:00`);

/** The newest published version of the privacy policy, with its days as instants. */
export function currentPrivacyPolicy() {
  const version = PRIVACY_POLICY_VERSION;
  const archived = PRIVACY_POLICY_ARCHIVE[version];
  if (!archived) throw new Error("Current privacy policy missing from the archive");
  return {
    version,
    since: brasiliaMidnight(archived.since),
    effectiveAt: brasiliaMidnight(archived.effective),
    noticeWaived: archived.noticeWaived !== undefined,
  };
}

/**
 * The version whose e-mail notice is due (#753, policy section 9): the newest one, while it does
 * not hold yet and the maintainer did not waive its notice (`noticeWaived`). Once it holds, a late
 * notice says nothing new, and nothing is sent. Reads the clock: mutations and actions only.
 */
export function privacyPolicyNoticeDue(now = Date.now()) {
  const policy = currentPrivacyPolicy();
  if (policy.noticeWaived || now >= policy.effectiveAt) return null;
  return { version: policy.version, since: policy.since, effectiveAt: policy.effectiveAt };
}
