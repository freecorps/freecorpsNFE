import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { PRIVACY_POLICY_ARCHIVE } from "../../../../platform/convex/lib/privacyPolicyArchive";
import { formatIsoDate, todayInBrasilia } from "../lib/format";
import { useNow } from "../lib/product-components";
import { Callout } from "../ui/layout";

type Archive = Readonly<Record<string, { since: string; effective: string }>>;

/**
 * The published versions of the privacy policy that do not hold yet, by the day they take effect:
 * the ones whose `effective` day in Brasília is after `today` ("AAAA-MM-DD").
 */
export function pendingPrivacyPolicies(today: string, archive: Archive = PRIVACY_POLICY_ARCHIVE) {
  return Object.entries(archive)
    .filter(([, entry]) => entry.effective > today)
    .sort(
      ([, a], [, b]) => a.effective.localeCompare(b.effective) || a.since.localeCompare(b.since),
    )
    .map(([version, entry]) => ({ version, ...entry }));
}

/** Midnight in Brasília (UTC−3 all year since 2019) of an "AAAA-MM-DD" day. */
const brasiliaMidnight = (day: string) => Date.parse(`${day}T00:00:00-03:00`);

const DISMISS_KEY = "freecorps:privacy-policy-notice";

function dismissed(): string | null {
  try {
    return localStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

function dismiss(version: string) {
  try {
    localStorage.setItem(DISMISS_KEY, version);
  } catch {
    // Without storage the notice stays closed until the page reloads.
  }
}

/** "a versão de 11/12/2026 passa a valer em 10/01/2027 e a de 13/12/2026, em 12/01/2027". */
function sentence(pending: ReturnType<typeof pendingPrivacyPolicies>) {
  const parts = pending.map((entry, index) =>
    index === 0
      ? `a versão de ${formatIsoDate(entry.since)} passa a valer em ${formatIsoDate(entry.effective)}`
      : `a de ${formatIsoDate(entry.since)}, em ${formatIsoDate(entry.effective)}`,
  );
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} e ${parts.at(-1)!}`;
}

/**
 * The console notice that section 9 of the privacy policy promises (#788): from the day a version
 * is published until the day it takes effect, every member reads in the organization's pages which
 * version changes and when, with the link to `/privacidade`. Nobody accepts the policy, so the
 * notice asks for nothing and closes; closed, it stays closed in this browser until a newer version
 * is published. It leaves by itself at midnight in Brasília of the last version's day.
 */
export function PrivacyPolicyNotice({
  now: given,
  archive = PRIVACY_POLICY_ARCHIVE,
}: {
  /** The clock, for a test; by default the browser's. */
  now?: number;
  archive?: Archive;
}) {
  const firstPending = pendingPrivacyPolicies(todayInBrasilia(given ?? Date.now()), archive)[0];
  const clock = useNow(
    given === undefined && firstPending ? brasiliaMidnight(firstPending.effective) : null,
  );
  const now = given ?? clock;
  const pending = pendingPrivacyPolicies(todayInBrasilia(now), archive);
  const newest = pending.at(-1)?.version;
  const [closed, setClosed] = useState(dismissed);
  if (!newest || closed === newest) return null;
  return (
    <div className="gestao-closure">
      <Callout
        tone="info"
        role="status"
        title="Nova política de privacidade"
        dismissLabel="Fechar aviso da política de privacidade"
        onDismiss={() => {
          dismiss(newest);
          setClosed(newest);
        }}
        actions={
          <Link className="ui-link" to="/privacidade">
            Ler a política de privacidade
          </Link>
        }
      >
        <p>
          A política de privacidade da Freecorps Fiscal muda: {sentence(pending)}.{" "}
          {pending.length === 1
            ? "Até lá, vale a versão em vigor hoje."
            : "Até a primeira dessas datas, vale a versão em vigor hoje."}
        </p>
      </Callout>
    </div>
  );
}
