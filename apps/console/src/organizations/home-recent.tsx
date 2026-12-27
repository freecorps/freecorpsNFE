import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { useQuery } from "../lib/convex-query";
import { useCompanyChoice } from "../companies/company-context";
import { useDeployment, type ProductEnvironment } from "../lib/deployment";
import { useProductEnvironment } from "../lib/product-environment";
import { usePrewarm } from "../lib/prewarm";
import {
  COMPANIES_PAGE_SIZE,
  RECENT_ROWS,
  companiesListArgs,
  companyContextArgs,
  companyScope,
  firstPageArgs,
  recentDocumentsArgs,
  rememberedCompany,
  soleCompanyArgs,
} from "../lib/page-queries";
import { documentName, FiscalStatusLabel } from "../documents/document-labels";
import { formatBRL, formatShortDateTime, plural } from "../lib/format";
import { batchSummary } from "../imports/import-summary";
import type { Organization } from "./organizations";
import { FormField, Select } from "../ui/form";
import { Card, SkeletonBlock, StatusBadge, type Tone } from "../ui/layout";

/**
 * The environment of "Recentes": the one chosen in the shell, as in Documentos (ADR 0007, §1).
 * A production deployment serves nothing else.
 */
function useRecentEnvironment(deployment: ProductEnvironment): ProductEnvironment {
  const { environment } = useProductEnvironment();
  return deployment === "production" ? "production" : environment;
}

const badgeTone = (tone: ReturnType<typeof batchSummary>["tone"]): Tone =>
  tone === "pending" ? "neutral" : tone;

/**
 * Asks for the queries of "Recentes" while the Início waits for its summary, instead of after it
 * (#564): the company list, the company this browser remembers (or the only one, `sole`) and, once
 * the company is known, its newest documents and imports. With a remembered company everything
 * goes out in the summary's round trip; without one, the documents follow `sole`, one round trip
 * later. Nothing is rendered from here: `HomeRecent` subscribes to the same arguments
 * (`page-queries.ts`) and shows what the server confirmed, which checks access on every query.
 */
export function usePrewarmRecent(org: Organization, contextKey: string) {
  const deployment = useDeployment();
  const environment = useRecentEnvironment(deployment.environment);
  const own = environment === deployment.environment;
  const scope = { org, contextKey };
  const read = org.capabilities.readDocuments;
  // Read once, as `useCompanyChoice` does: the React Compiler would keep a value read in render.
  const [remembered] = useState(() => rememberedCompany(org.id));
  usePrewarm(
    api.companies.list,
    read ? firstPageArgs(companiesListArgs(scope), COMPANIES_PAGE_SIZE) : "skip",
  );
  // Subscribed, not only asked: its answer names the company whose documents come next.
  const sole = useQuery(
    api.consoleCompany.sole,
    read && !remembered ? soleCompanyArgs(scope) : "skip",
  );
  const candidate = remembered || sole?.id || "";
  usePrewarm(
    api.consoleCompany.context,
    read && candidate ? companyContextArgs(scope, candidate) : "skip",
  );
  const company =
    read && candidate && deployment.confirmed
      ? companyScope(org.id, candidate as Id<"companies">, environment)
      : null;
  // Outside the deployment's environment, the list waits for the server to say it is served.
  usePrewarm(api.documents.served, company && !own ? company : "skip");
  usePrewarm(api.documents.list, company && own ? recentDocumentsArgs(company) : "skip");
  usePrewarm(
    api.imports.recent,
    company && own && org.capabilities.operateDocuments ? company : "skip",
  );
}

/**
 * What arrived last in one company: the newest documents and imports, each a link to its own
 * page. The company is the one the fiscal screens remember for the organization (or the only
 * one); with several, the person switches here and the next screen opens on the same one. The
 * environment is the shell's: the same documents "Ver todos" lists.
 */
export function HomeRecent({
  org,
  contextKey,
  deploymentEnvironment,
}: {
  org: Organization;
  contextKey: string;
  deploymentEnvironment: ProductEnvironment;
}) {
  const environment = useRecentEnvironment(deploymentEnvironment);
  const own = environment === deploymentEnvironment;
  const [selected, setSelected] = useState("");
  const choice = useCompanyChoice(org, contextKey, selected);
  const company = choice.company;
  const companies = choice.companies.results;
  const readable =
    !!company?.canRead && !(company.kind === "demonstration" && environment === "production");
  const scope = readable ? { organizationId: org.id, companyId: company.id, environment } : null;
  // Whether the company has Produção is the server's answer; its own environment always is served.
  const answer = useQuery(
    api.documents.served,
    scope && !own && org.capabilities.readDocuments ? scope : "skip",
  );
  const served = own || answer;
  const documents = useQuery(
    api.documents.list,
    scope && served && org.capabilities.readDocuments ? recentDocumentsArgs(scope) : "skip",
  );
  // Imports exist only in the deployment's environment: elsewhere the server refuses to list them.
  const showImports = own && org.capabilities.operateDocuments;
  const imports = useQuery(api.imports.recent, scope && showImports ? scope : "skip");
  if (!org.capabilities.readDocuments) return null;
  // Nothing chosen and nothing to choose from: the task above already says what is missing.
  if (company === null && !choice.loading && companies.length === 0) return null;
  const params = { organizationSlug: org.slug };
  const where = environment === "production" ? "em Produção" : "no Sandbox";
  return (
    <section className="ui-section home-recent" aria-labelledby="home-recent-title">
      <div className="ui-section__header home-recent__header">
        <div>
          <h2 id="home-recent-title" className="ui-section__title">
            Recentes
          </h2>
          <p className="ui-section__description">
            {company
              ? `O que chegou por último ${where}, em ${company.name}.`
              : `O que chegou por último ${where}.`}
          </p>
        </div>
        {companies.length > 1 ? (
          <div className="home-recent__company">
            <FormField id="home-recent-company" label="Empresa">
              <Select
                id="home-recent-company"
                value={company?.id ?? ""}
                onChange={(event) => setSelected(event.target.value)}
              >
                {company ? null : <option value="">Escolha uma empresa</option>}
                {companies.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
        ) : null}
      </div>
      {company === null && !choice.loading ? (
        <Card>
          <p className="home-item__note">
            {showImports
              ? "Escolha uma empresa para ver os documentos e as importações mais recentes dela."
              : "Escolha uma empresa para ver os documentos mais recentes dela."}
          </p>
        </Card>
      ) : company && !readable ? (
        <Card>
          <p className="home-item__note">
            {company.canRead
              ? "A empresa de demonstração não tem documentos em Produção."
              : "Seu papel não lê os documentos desta empresa."}
          </p>
        </Card>
      ) : company && served === false ? (
        <Card>
          <p className="home-item__note">
            {company.name} ainda não usa Produção. Para ver os documentos de teste, troque para o
            Sandbox na lateral.
          </p>
        </Card>
      ) : (
        <div className="home-recent__grid">
          <Card
            flush
            title="Últimos documentos"
            headingLevel={3}
            actions={
              company ? (
                <Link
                  className="ui-link"
                  to="/app/$organizationSlug/documents"
                  params={params}
                  search={{ company: company.id, env: environment }}
                >
                  Ver todos <span aria-hidden="true">→</span>
                </Link>
              ) : undefined
            }
          >
            {!documents || !company ? (
              <div className="home-recent__body">
                <SkeletonBlock label="Carregando os documentos…" lines={3} />
              </div>
            ) : documents.page.length === 0 ? (
              <p className="home-recent__empty">Nenhum documento recebido nesta empresa ainda.</p>
            ) : (
              <ul className="home-recent__list">
                {documents.page.map((doc) => (
                  <li key={doc.id}>
                    <div>
                      <Link
                        className="home-recent__link"
                        to="/app/$organizationSlug/documents"
                        params={params}
                        search={{ company: company.id, env: environment, document: doc.id }}
                      >
                        {documentName(doc)}
                      </Link>
                      <p className="home-item__note">
                        {[doc.issuer, doc.total ? formatBRL(doc.total) : null]
                          .filter(Boolean)
                          .join(" · ") || "Emitente não informado"}
                      </p>
                    </div>
                    <div className="home-recent__meta">
                      <FiscalStatusLabel
                        status={doc.fiscalStatus}
                        cancellationUnread={doc.cancellationUnread}
                      />
                      <span className="home-item__note">{formatShortDateTime(doc.importedAt)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {showImports ? (
            <Card
              flush
              title="Últimas importações"
              headingLevel={3}
              actions={
                company ? (
                  <Link
                    className="ui-link"
                    to="/app/$organizationSlug/imports"
                    params={params}
                    search={{ company: company.id }}
                  >
                    Importar XML <span aria-hidden="true">→</span>
                  </Link>
                ) : undefined
              }
            >
              {!imports || !company ? (
                <div className="home-recent__body">
                  <SkeletonBlock label="Carregando as importações…" lines={3} />
                </div>
              ) : imports.length === 0 ? (
                <p className="home-recent__empty">Nenhuma importação nesta empresa ainda.</p>
              ) : (
                <ul className="home-recent__list">
                  {imports.slice(0, RECENT_ROWS).map((batch) => {
                    const summary = batchSummary(batch.files);
                    return (
                      <li key={batch.id}>
                        <div>
                          <Link
                            className="home-recent__link"
                            to="/app/$organizationSlug/imports"
                            params={params}
                            search={{ company: company.id, batch: batch.id as Id<"imports"> }}
                          >
                            {batch.files.length} {plural(batch.files.length, "arquivo", "arquivos")}{" "}
                            em {formatShortDateTime(batch.createdAt)}
                          </Link>
                          <p className="home-item__note">{summary.detail}</p>
                        </div>
                        <div className="home-recent__meta">
                          <StatusBadge tone={badgeTone(summary.tone)}>{summary.label}</StatusBadge>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          ) : null}
        </div>
      )}
    </section>
  );
}
