import type { ReactNode } from "react";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import {
  PRIVACY_POLICY_ARCHIVE,
  PRIVACY_POLICY_VERSION,
} from "../../../../platform/convex/lib/privacyPolicyArchive";
import {
  TERMS_OF_USE_ARCHIVE,
  TERMS_OF_USE_VERSION,
} from "../../../../platform/convex/lib/termsOfUseArchive";
import { AuthLayout } from "../session/auth-layout";
import { BackLink, TermsText } from "./capture-terms";
import { formatIsoDate, todayInBrasilia } from "../lib/format";
import { ArchivedText, archivedTextUrls } from "./archived-text";
import { archivedTermsOfUse } from "./terms-of-use";
import { CopyButton } from "../ui/copy-button";
import {
  isPrivacyPolicyVersion,
  isTermsOfUseVersion,
  privacyPolicyDescription,
  termsOfUseDescription,
} from "./legal-pages";
import { Card, DescriptionList } from "../ui/layout";

/**
 * The privacy policy as archived (#428): `docs/termos/arquivo/<version>.md` is the only copy of
 * each text, and this page shows those bytes. The versions in force or announced on the day the
 * newest was published are in the code, so the turn from one to the next needs no other read; the
 * ones replaced before that open from `archived-text.tsx`. `privacy-policy.test.tsx` fails if a file and its
 * hash (`PRIVACY_POLICY_ARCHIVE`) part ways.
 */
const files = import.meta.glob<string>(
  "../../../../docs/termos/arquivo/politica-de-privacidade-2026-{11-09,12-*}.md",
  {
    query: "?raw",
    import: "default",
    eager: true,
  },
);
export const archivedPrivacyPolicy: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(files).map(([path, text]) => [path.slice(path.lastIndexOf("/") + 1, -3), text]),
);

type Archive = Readonly<Record<string, { sha256: string; since: string }>>;

/** The versions of an archive, newest first. */
const newestFirst = (archive: Archive) =>
  Object.entries(archive).sort(([, a], [, b]) => b.since.localeCompare(a.since));

/** "2026-12-11" plus `days` civil days, as "AAAA-MM-DD". */
const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Which text holds, for the "Situação" line and the list of versions (#703): `label` for the
 * version shown, `marker` after its name in the list.
 */
type Situation = { label: string; marker: string };

/**
 * Days between a version of the terms entering the console and taking effect for the
 * organizations that existed before it (terms, section 11; `TERMS_OF_USE_NOTICE_DAYS` on the
 * server, whose module the console does not import).
 */
export const TERMS_NOTICE_DAYS = 30;

/**
 * The terms bind each organization by its acceptance: the current version holds for the new ones
 * from creation and for the others from their acceptance or 30 days after it entered the console.
 * A replaced version still holds, for whoever accepted it, until that day of the next version.
 * `today` is the civil day in Brasília, "AAAA-MM-DD".
 */
export function termsOfUseSituation(version: string, today: string): Situation {
  const since = TERMS_OF_USE_ARCHIVE[version]!.since;
  if (version === TERMS_OF_USE_VERSION)
    return {
      label: `Versão atual. Vale para as organizações criadas desde ${formatIsoDate(since)}; para as que já existiam, desde o aceite ou a partir de ${formatIsoDate(addDays(since, TERMS_NOTICE_DAYS))}.`,
      marker: " (atual)",
    };
  const next = Object.values(TERMS_OF_USE_ARCHIVE)
    .map((entry) => entry.since)
    .filter((day) => day > since)
    .sort()[0];
  if (next === undefined) return { label: "Substituída por uma versão mais nova.", marker: "" };
  const lastDay = addDays(next, TERMS_NOTICE_DAYS - 1);
  if (today > lastDay) return { label: `Substituída em ${formatIsoDate(next)}.`, marker: "" };
  return {
    label: `Substituída em ${formatIsoDate(next)} para as organizações novas. Para as que a aceitaram, vale até o aceite de uma versão mais nova ou até ${formatIsoDate(lastDay)}.`,
    marker: ` (vale até ${formatIsoDate(lastDay)} para quem a aceitou)`,
  };
}

/**
 * The policy binds everyone from its `effective` day until the next version's: a published
 * version can wait for its day while the one before it holds. `today` is the civil day in
 * Brasília, "AAAA-MM-DD".
 */
export function privacyPolicySituation(version: string, today: string): Situation {
  const byEffective = Object.entries(PRIVACY_POLICY_ARCHIVE).sort(
    ([, a], [, b]) => a.effective.localeCompare(b.effective) || a.since.localeCompare(b.since),
  );
  const index = byEffective.findIndex(([name]) => name === version);
  const effective = byEffective[index]![1].effective;
  const next = byEffective[index + 1]?.[1].effective;
  if (next !== undefined && next <= today)
    return { label: `Substituída em ${formatIsoDate(next)}.`, marker: "" };
  if (effective <= today)
    return { label: `Em vigor desde ${formatIsoDate(effective)}.`, marker: " (em vigor)" };
  const holding = byEffective.filter(([, entry]) => entry.effective <= today).at(-1)?.[1];
  const period =
    next === undefined
      ? `Vale a partir de ${formatIsoDate(effective)}`
      : `Vale de ${formatIsoDate(effective)} a ${formatIsoDate(addDays(next, -1))}`;
  return {
    label: holding
      ? `${period}. Hoje vale a versão publicada em ${formatIsoDate(holding.since)}.`
      : `${period}.`,
    marker: ` (vale a partir de ${formatIsoDate(effective)})`,
  };
}

/**
 * A public legal text (terms of use, privacy policy): outside the login, so that anyone reads it
 * before signing up, with the version, the SHA-256 of the archived file and the other versions.
 */
function PublicText({
  title,
  description,
  text,
  version,
  situationOf,
  archive,
  href,
  voltar,
  other,
}: {
  title: string;
  description: string;
  /** The text the code carries; undefined for a replaced version, read from its file. */
  text: string | undefined;
  version: string;
  situationOf: (version: string) => Situation;
  archive: Archive;
  href: (version: string) => string;
  voltar: string | undefined;
  other: ReactNode;
}) {
  const archived = archive[version]!;
  const versions = newestFirst(archive);
  return (
    <AuthLayout>
      <article className="public-text ui-stack" aria-labelledby="public-text-title">
        <header className="public-text__header">
          <h1 id="public-text-title" className="auth-card__title">
            {title}
          </h1>
          <p className="ui-help">{description}</p>
          <nav className="ui-actions" aria-label="Textos legais">
            {voltar && <BackLink href={voltar} />}
            {other}
          </nav>
        </header>
        <Card>
          {text === undefined ? (
            <ArchivedText key={version} url={archivedTextUrls[version]!} sha256={archived.sha256} />
          ) : (
            <TermsText text={text} />
          )}
        </Card>
        <Card title="Identificação do texto" headingLevel={2}>
          <div className="ui-stack">
            <DescriptionList
              items={[
                { term: "Situação", value: situationOf(version).label },
                { term: "Publicada em", value: formatIsoDate(archived.since) },
                { term: "Versão", value: <code>{version}</code> },
                {
                  term: "SHA-256 do texto",
                  value: (
                    <span className="gestao-reference capture-terms__hash">
                      <code>{archived.sha256}</code>
                      <CopyButton
                        value={archived.sha256}
                        label="Copiar SHA-256 do texto"
                        iconOnly
                      />
                    </span>
                  ),
                },
              ]}
            />
            <p className="ui-help">
              O hash é calculado sobre o arquivo docs/termos/arquivo/{version}.md, em UTF-8 com
              quebras de linha LF. Cada versão tem um texto só: um texto novo recebe outra versão.
            </p>
          </div>
        </Card>
        <Card title="Versões" headingLevel={2}>
          <ul className="public-text__versions">
            {versions.map(([name, entry]) => (
              <li key={name}>
                {name === version ? (
                  <span aria-current="page">{formatIsoDate(entry.since)}</span>
                ) : (
                  <a className="ui-link ui-link--action" href={href(name)}>
                    {formatIsoDate(entry.since)}
                  </a>
                )}{" "}
                <code>{name}</code>
                {situationOf(name).marker}
              </li>
            ))}
          </ul>
        </Card>
      </article>
    </AuthLayout>
  );
}

function Missing({ what, current }: { what: string; current: ReactNode }) {
  return (
    <AuthLayout>
      <section className="auth-card" aria-labelledby="public-text-title">
        <h1 id="public-text-title" className="auth-card__title">
          Versão {what} não encontrada
        </h1>
        <div className="auth-status">
          <p className="auth-card__description">Confira o endereço.</p>
          {current}
        </div>
      </section>
    </AuthLayout>
  );
}

const termsHref = (version: string) => `/termos/uso/${encodeURIComponent(version)}`;
const policyHref = (version: string) =>
  version === PRIVACY_POLICY_VERSION
    ? "/privacidade"
    : `/privacidade/${encodeURIComponent(version)}`;

/** One version of the terms of use, operator clause included, public. */
export function TermsOfUseVersion({ version, voltar }: { version: string; voltar?: string }) {
  if (!isTermsOfUseVersion(version))
    return (
      <Missing
        what="dos termos de uso"
        current={
          TERMS_OF_USE_VERSION && (
            <Link className="ui-link" to="/termos">
              Ler os termos em vigor
            </Link>
          )
        }
      />
    );
  const today = todayInBrasilia();
  return (
    <PublicText
      title="Termos de uso"
      description={termsOfUseDescription(version)}
      text={archivedTermsOfUse[version]}
      version={version}
      situationOf={(name) => termsOfUseSituation(name, today)}
      archive={TERMS_OF_USE_ARCHIVE}
      href={termsHref}
      voltar={voltar}
      other={
        <a className="ui-link" href="/privacidade">
          Política de privacidade
        </a>
      }
    />
  );
}

/** One version of the privacy policy, public. */
export function PrivacyPolicyVersion({ version }: { version: string }) {
  if (!isPrivacyPolicyVersion(version))
    return (
      <Missing
        what="da política de privacidade"
        current={
          <a className="ui-link" href="/privacidade">
            Ler a política atual
          </a>
        }
      />
    );
  // The day of the page load: a policy that takes effect while the page stays open shows on the
  // next load, like any change to the archive.
  const today = todayInBrasilia();
  return (
    <PublicText
      title="Política de privacidade"
      description={privacyPolicyDescription(version)}
      text={archivedPrivacyPolicy[version]}
      version={version}
      situationOf={(name) => privacyPolicySituation(name, today)}
      archive={PRIVACY_POLICY_ARCHIVE}
      href={policyHref}
      voltar={undefined}
      other={
        TERMS_OF_USE_VERSION && (
          <a className="ui-link" href="/termos">
            Termos de uso
          </a>
        )
      }
    />
  );
}

/** `/termos`: the terms of use in effect. */
export function CurrentTermsOfUsePage() {
  if (!TERMS_OF_USE_VERSION) return <Missing what="dos termos de uso" current={null} />;
  return <TermsOfUseVersion version={TERMS_OF_USE_VERSION} />;
}

/**
 * `/termos/uso/<version>`: a version of the terms of use. Links from the console carry where they
 * were opened (`voltar`, checked like a login return), and "Voltar" brings the person back there.
 */
export function TermsOfUsePage() {
  const { version } = useParams({ from: "/termos/uso/$version" });
  const { voltar } = useSearch({ from: "/termos/uso/$version" });
  return <TermsOfUseVersion version={version} voltar={voltar} />;
}

/** `/privacidade`: the newest privacy policy, with which version holds today. */
export function CurrentPrivacyPolicyPage() {
  return <PrivacyPolicyVersion version={PRIVACY_POLICY_VERSION} />;
}

/** `/privacidade/<version>`: an earlier version of the privacy policy. */
export function PrivacyPolicyPage() {
  const { version } = useParams({ from: "/privacidade/$version" });
  return <PrivacyPolicyVersion version={version} />;
}
