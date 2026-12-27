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

/**
 * The console notice that section 9 of the privacy policy promises (#788): from the day a version
 * is published until the day it takes effect, every member reads in the organization's pages which
 * version changes and when, with the link to `/privacidade`. With several waiting, it names only the
 * last one to take effect and says that others come before it (#1155): the page lists their days.
 * Nobody accepts the policy, so the notice asks for nothing and closes; closed, it stays closed in
 * this browser until a newer version is published. It leaves by itself at midnight in Brasília of
 * the last version's day.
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
  const newest = pending.at(-1);
  const [closed, setClosed] = useState(dismissed);
  if (!newest || closed === newest.version) return null;
  return (
    <div className="gestao-closure">
      <Callout
        tone="info"
        title="Nova política de privacidade"
        dismissLabel="Fechar aviso da política de privacidade"
        onDismiss={() => {
          dismiss(newest.version);
          setClosed(newest.version);
        }}
        actions={
          <Link className="ui-link" to="/privacidade">
            Ler a política de privacidade
          </Link>
        }
      >
        <p>
          A versão de {formatIsoDate(newest.since)} passa a valer em{" "}
          {formatIsoDate(newest.effective)}.{" "}
          {pending[0]!.effective === newest.effective
            ? "Até lá, vale a versão em vigor hoje."
            : "Outras mudanças passam a valer antes; as datas estão na página da política."}
        </p>
      </Callout>
    </div>
  );
}
