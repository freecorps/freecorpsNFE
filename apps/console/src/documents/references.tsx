import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery } from "../lib/convex-query";
import { ErrorBoundary } from "../lib/route-errors";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import type {
  CClassTribDetails,
  CCredPresDetails,
  CfopDetails,
  ReferenceDataset,
  ReferenceDetails,
} from "@freecorps/contracts/references";
import { formatRate, todayInBrasilia } from "../lib/format";
import type { Organization } from "../organizations/organizations";
import { CompanyContext } from "../companies/company-context";
import {
  Button,
  Callout,
  Card,
  EmptyState,
  FormField,
  Input,
  Page,
  PageHeader,
  Select,
  SkeletonBlock,
  StatusBadge,
} from "../ui";
import { invalidFields, useFieldErrors } from "../ui/form";

const labels = {
  valid: "Vigente na data consultada",
  out_of_validity: "Fora de vigência",
  validity_unknown: "Vigência não informada para esta data",
  not_found: "Código inexistente nesta versão",
};
/** Each table: name in the selector, heading of the result and digits of an exact code. */
const tables: Record<ReferenceDataset, { option: string; title: string; digits: number }> = {
  municipalities: { option: "Municípios", title: "Municípios brasileiros", digits: 7 },
  ncm: { option: "NCM", title: "Nomenclatura Comum do Mercosul", digits: 8 },
  cfop: { option: "CFOP", title: "Código Fiscal de Operações e Prestações", digits: 4 },
  "cst-ibs-cbs": {
    option: "CST do IBS e da CBS",
    title: "Situação tributária do IBS e da CBS (CST)",
    digits: 3,
  },
  cclasstrib: {
    option: "cClassTrib",
    title: "Classificação tributária do IBS e da CBS (cClassTrib)",
    digits: 6,
  },
  ccredpres: {
    option: "cCredPres",
    title: "Crédito presumido do IBS e da CBS (cCredPres)",
    digits: 2,
  },
};
/** Indicators other than 0, as `name=value` with the sheet's own names. */
function Indicators({ values }: { values: Array<[string, number | null]> }) {
  const set = values.filter(([, value]) => value !== 0 && value !== null);
  return (
    <span>
      Indicadores da IT:{" "}
      <span className="ui-mono">
        {set.length ? set.map(([name, value]) => `${name}=${value}`).join(", ") : "nenhum"}
      </span>
    </span>
  );
}
const flagsOf = (details: object, names: readonly string[]) =>
  names.map((name): [string, number | null] => [
    name,
    (details as Record<string, number | null>)[name] ?? null,
  ]);
function Note({ title, text }: { title: string; text: string | null }) {
  return text ? (
    <details>
      <summary>{title}</summary>
      <p className="reference-rows__note">{text}</p>
    </details>
  ) : null;
}
const classFlags = [
  "ind_gTribRegular",
  "ind_gCredPresOper",
  "ind_gMonoPadrao",
  "ind_gMonoReten",
  "ind_gMonoRet",
  "ind_gpBioDiferenca",
  "ind_gEstornoCred",
  "indNFeABI",
  "indNFe",
  "indNFCe",
  "indCTe",
  "indCTeOS",
  "indBPe",
  "indBPeTA",
  "indBPeTM",
  "indNF3e",
  "indNFSe",
  "indNFSeVia",
  "indNFCom",
  "indNFAg",
  "indNFGas",
  "indDERE",
  "indDIR",
  "indDUIMP",
] as const;
function ClassTribFacts({ details }: { details: CClassTribDetails }) {
  return (
    <>
      <p className="fiscal-meta">
        <span>
          CST: <span className="ui-mono">{details.cst}</span>
        </span>
        <span>Tipo de alíquota: {details.rateType}</span>
        <span>
          pRedIBS: <span className="fiscal-num">{formatRate(details.pRedIBS)}</span>
        </span>
        <span>
          pRedCBS: <span className="fiscal-num">{formatRate(details.pRedCBS)}</span>
        </span>
        <span>
          tpRBSN: <span className="ui-mono">{details.tpRBSN}</span>
        </span>
        <span>
          tpDoacao: <span className="ui-mono">{details.tpDoacao}</span>
        </span>
        {details.annex ? <span>Anexo: {details.annex}</span> : null}
        {details.legalBasis ? (
          <span>
            LC 214/2025:{" "}
            {details.link ? (
              <a className="ui-link" href={details.link} target="_blank" rel="noreferrer">
                {details.legalBasis}
              </a>
            ) : (
              details.legalBasis
            )}
          </span>
        ) : null}
      </p>
      <p className="fiscal-meta">
        <Indicators values={flagsOf(details, classFlags)} />
      </p>
      <Note title="Descrição da classificação" text={details.note} />
    </>
  );
}
/** A rate the IT gives as a number shows as %; a rule or formula shows as the sheet wrote it. */
function rate(kind: string | null, percent: string | null, text: string | null) {
  const value = percent !== null ? formatRate(percent) : text;
  return [kind, value].filter(Boolean).join(": ") || "não informada";
}
function CredPresFacts({ details }: { details: CCredPresDetails }) {
  const short = (text: string | null) =>
    text && text.length <= 60 && !text.includes("\n") ? text : null;
  const cbsText = short(details.pAliqCredPresCBSText),
    ibsText = short(details.pAliqCredPresIBSText);
  const long = [
    details.pAliqCredPresCBSText !== cbsText ? `CBS: ${details.pAliqCredPresCBSText}` : null,
    details.pAliqCredPresIBSText !== ibsText ? `IBS: ${details.pAliqCredPresIBSText}` : null,
    details.pRedTransicaoIBS ? `pRedTransicaoIBS: ${details.pRedTransicaoIBS}` : null,
  ].filter(Boolean);
  return (
    <>
      <p className="fiscal-meta">
        <span>CBS: {rate(details.aliquotaCBS, details.pAliqCredPresCBS, cbsText)}</span>
        <span>
          Vigência CBS:{" "}
          <span className="fiscal-num">
            {details.dIniVigCBS ?? "não informada"}
            {details.dFimVigCBS ? ` a ${details.dFimVigCBS}` : ""}
          </span>
        </span>
        <span>IBS: {rate(details.aliquotaIBS, details.pAliqCredPresIBS, ibsText)}</span>
        <span>
          Vigência IBS:{" "}
          <span className="fiscal-num">
            {details.dIniVigIBS ?? "não informada"}
            {details.dFimVigIBS ? ` a ${details.dFimVigIBS}` : ""}
          </span>
        </span>
        {details.cClassTribNota ? <span>cClassTrib: {details.cClassTribNota}</span> : null}
      </p>
      <p className="fiscal-meta">
        <Indicators
          values={flagsOf(details, [
            "apropriaViaNF",
            "apropriaViaEvento",
            "indDeduzCredPres",
            "ind_gCBSCredPres",
            "ind_gIBSCredPres",
            "indDecPag",
            "indNFe",
            "indNFCe",
            "indCTe",
            "indNFSe",
          ])}
        />
      </p>
      <Note title="Alíquotas e reduções por extenso" text={long.join("\n\n") || null} />
    </>
  );
}
const cfopFlags = [
  "indNFe",
  "indComunica",
  "indTransp",
  "indDevol",
  "indRetor",
  "indAnula",
  "indRemes",
  "indComb",
  "indExcIBSCBS",
] as const;
function CfopFacts({ details }: { details: CfopDetails }) {
  return (
    <>
      <p className="fiscal-meta">
        <Indicators values={flagsOf(details, cfopFlags)} />
      </p>
      <Note title="Nota explicativa" text={details.note} />
    </>
  );
}
/**
 * The columns keep the names and values of the official sheet: the console shows what the IT
 * declares, without translating it into a rule for the operation or a tax framing.
 */
function ReferenceFacts({
  details,
  onClassifications,
}: {
  details: ReferenceDetails;
  onClassifications: () => void;
}) {
  if (details.kind === "cfop") return <CfopFacts details={details} />;
  if (details.kind === "cclasstrib") return <ClassTribFacts details={details} />;
  if (details.kind === "ccredpres") return <CredPresFacts details={details} />;
  const { kind: _, ...flags } = details;
  return (
    <>
      <p className="fiscal-meta">
        <Indicators values={Object.entries(flags)} />
      </p>
      <div className="reference-rows__actions">
        <Button size="sm" onClick={onClassifications}>
          Ver classificações (cClassTrib)
        </Button>
      </div>
    </>
  );
}
/**
 * A failed consultation, until the next one: another query, page or retry (`resetKey`) forgets
 * it, without remounting the result while nothing failed.
 */
function ReferenceError({
  children,
  retry,
  resetKey,
}: {
  children: ReactNode;
  retry: () => void;
  resetKey: string;
}) {
  return (
    <ErrorBoundary
      resetKey={resetKey}
      fallback={() => (
        <Callout
          tone="danger"
          role="alert"
          headingLevel={2}
          title="Não foi possível consultar a tabela"
          actions={
            <Button icon="arrowRight" onClick={retry}>
              Tentar novamente
            </Button>
          }
        >
          <p>
            Confira sua conexão e o acesso à empresa. Os dados anteriores não confirmam esta
            consulta.
          </p>
        </Callout>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
export function References({ org, contextKey }: { org: Organization; contextKey: string }) {
  // The consultation lives in the URL (`Search`), but no company does: the choice stays in the
  // screen and in the remembered context.
  // The choice belongs to one organization: another organization starts from its own memory,
  // even if this screen is not remounted. `CompanyContext` reads that memory.
  const [choice, setChoice] = useState({ organizationId: org.id, companyId: "" });
  const companyId = choice.organizationId === org.id ? choice.companyId : "";
  const setCompanyId = (id: string) => setChoice({ organizationId: org.id, companyId: id });
  return (
    <Page>
      <PageHeader
        eyebrow="Tabelas auxiliares"
        title="Tabelas de referência"
        description="Pesquise códigos e descrições com a fonte e a versão utilizadas. A presença de um código não determina imposto devido, regularidade fiscal, o CFOP de uma operação nem o enquadramento tributário."
      />
      <CompanyContext
        org={org}
        contextKey={contextKey}
        selected={companyId}
        onSelect={setCompanyId}
        id="reference-company"
        label="Empresa da consulta"
        need="company"
      >
        {(company) => (
          <Search
            key={`${contextKey}:${company.id}`}
            organizationSlug={org.slug}
            organizationId={org.id}
            companyId={company.id}
            contextKey={contextKey}
          />
        )}
      </CompanyContext>
    </Page>
  );
}
type Scope = {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  contextKey: string;
};
/** The consultation as the URL carries it; `mode` is absent for the search by prefix. */
export type ReferenceSearch = { table?: string; q?: string; mode?: "exact"; date?: string };
type Filters = { dataset: ReferenceDataset; text: string; exact: boolean; date: string };

const exactCode = (dataset: ReferenceDataset, text: string) =>
  text.length === tables[dataset].digits && /^\d+$/.test(text);
/** `referenceDate` of the contracts, whose module would bring zod: no 30/02, a year of four digits. */
function isDay(value: string) {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
}
/**
 * What the URL asks, with what the server would refuse left out: an unknown table opens the first
 * one, a date that is not a day opens `today`, and "exact" without a whole code of that table is
 * the search by prefix.
 */
function filtersFrom(search: ReferenceSearch, today: string): Filters {
  const dataset =
    search.table && Object.hasOwn(tables, search.table)
      ? (search.table as ReferenceDataset)
      : "municipalities";
  const text = search.q?.trim() ?? "";
  return {
    dataset,
    text: text.length > 100 ? "" : text,
    exact: search.mode === "exact" && exactCode(dataset, text),
    date: search.date && isDay(search.date) ? search.date : today,
  };
}
const consultationOf = ({ dataset, text, exact, date }: Filters) =>
  JSON.stringify([dataset, text, exact, date]);
function Search({ organizationSlug, ...scope }: Scope & { organizationSlug: string }) {
  const navigate = useNavigate();
  // The tables' validity is a civil date of Brasília: after 21:00 there, UTC is already tomorrow.
  const [today] = useState(() => todayInBrasilia());
  const filters = filtersFrom(useSearch({ strict: false }) as ReferenceSearch, today);
  const { dataset, text, exact, date } = filters;
  // The page stays in memory, as in the other lists: its cursor belongs to one consultation and one
  // version of the table, so another consultation, also by going back, starts at the first page.
  const consultation = consultationOf(filters);
  const [page, setPage] = useState<{ of: string; cursor?: string }>({ of: consultation });
  if (page.of !== consultation) setPage({ of: consultation });
  const cursor = page.of === consultation ? page.cursor : undefined;
  const setCursor = (next?: string) => setPage({ of: consultation, cursor: next });
  const [retry, setRetry] = useState(0);
  const fields = useFieldErrors();
  // The fields are the form's, and follow the URL, also after going back in the history. They are
  // written in place, without remounting the form, so the focus stays on the control that was used.
  // A consultation asked here writes them at once (`consult`): the router delivers the address a
  // moment later, and what the person typed meanwhile stays.
  const form = useRef<HTMLFormElement>(null);
  const shown = useRef(consultation);
  function show(next: Filters) {
    shown.current = consultationOf(next);
    const values = {
      table: next.dataset,
      mode: next.exact ? "exact" : "prefix",
      q: next.text,
      date: next.date,
    };
    for (const [name, value] of Object.entries(values)) {
      const field = form.current?.elements.namedItem(name);
      if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) continue;
      field.value = value;
      fields.forget(field.id);
    }
  }
  const follow = useEffectEvent(() => {
    if (shown.current !== consultation) show(filters);
  });
  useEffect(() => follow(), [consultation]);
  function consult(next: Filters) {
    // The same consultation again returns to its first page, without another entry in the history.
    const again = consultationOf(next) === consultation;
    if (again) setCursor();
    show(next);
    void navigate({
      to: "/app/$organizationSlug/references",
      params: { organizationSlug },
      search: {
        table: next.dataset,
        ...(next.text ? { q: next.text } : {}),
        ...(next.exact ? { mode: "exact" as const } : {}),
        date: next.date,
      },
      replace: again,
      resetScroll: false,
    });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const value = (name: string) => {
      const entry = data.get(name);
      return typeof entry === "string" ? entry.trim() : "";
    };
    const next = {
      dataset: value("table") as ReferenceDataset,
      text: value("q"),
      exact: value("mode") === "exact",
      date: value("date"),
    };
    const refused = invalidFields(event.currentTarget, {
      "reference-date": "Informe a data de referência.",
    });
    if (next.date && !isDay(next.date))
      refused["reference-date"] = "Informe uma data com o ano em quatro dígitos.";
    if (next.exact && !exactCode(next.dataset, next.text))
      refused["reference-query"] =
        `Informe os ${tables[next.dataset].digits} dígitos do código, sem pontuação.`;
    if (fields.refuse(refused)) return;
    consult(next);
  }
  const queryHelp = `Busca por início da descrição, sem distinguir maiúsculas ou acentos. Código exato usa ${tables[dataset].digits} dígitos, sem pontuação.`;
  return (
    <>
      <Card label="Consulta">
        <form
          className="fiscal-filters reference-search"
          onSubmit={submit}
          ref={form}
          {...fields.props}
        >
          <FormField id="reference-dataset" label="Tabela">
            <Select
              id="reference-dataset"
              name="table"
              defaultValue={dataset}
              // Another table has other codes: the text and the exact code stay behind.
              onChange={(e) =>
                consult({
                  dataset: e.target.value as ReferenceDataset,
                  text: "",
                  exact: false,
                  date,
                })
              }
            >
              {Object.entries(tables).map(([value, table]) => (
                <option key={value} value={value}>
                  {table.option}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="reference-mode" label="Tipo de pesquisa">
            <Select
              id="reference-mode"
              name="mode"
              defaultValue={exact ? "exact" : "prefix"}
              // What the exact code refused may be a fine prefix.
              onChange={() => fields.forget("reference-query")}
            >
              <option value="prefix">Início do código ou da descrição</option>
              <option value="exact">Código exato</option>
            </Select>
          </FormField>
          <div className="reference-search__query">
            <FormField
              id="reference-query"
              label="Código ou descrição"
              error={fields.errors["reference-query"]}
            >
              <Input
                {...fields.control("reference-query", queryHelp)}
                name="q"
                maxLength={100}
                defaultValue={text}
              />
            </FormField>
          </div>
          <FormField
            id="reference-date"
            label="Data de referência"
            error={fields.errors["reference-date"]}
          >
            <Input
              {...fields.control("reference-date")}
              name="date"
              type="date"
              defaultValue={date}
              required
            />
          </FormField>
          <div className="fiscal-filters__actions">
            <Button variant="primary" type="submit" icon="search">
              Pesquisar
            </Button>
          </div>
          {/* Below the row, so the fields keep one baseline. */}
          <p id="reference-query-help" className="ui-help reference-search__help">
            {queryHelp}
          </p>
        </form>
      </Card>
      <ReferenceError
        resetKey={`${consultation}:${cursor ?? ""}:${retry}`}
        retry={() => setRetry(retry + 1)}
      >
        <Results
          {...scope}
          filters={filters}
          cursor={cursor}
          next={setCursor}
          // A cClassTrib starts with its CST: the prefix search lists that CST's classifications.
          classifications={(cst) =>
            consult({ dataset: "cclasstrib", text: cst, exact: false, date })
          }
        />
      </ReferenceError>
    </>
  );
}
function Results({
  filters: { dataset, text, exact, date },
  cursor,
  next,
  classifications,
  ...scope
}: Scope & {
  filters: Filters;
  cursor?: string;
  next: (cursor: string | undefined) => void;
  classifications: (cst: string) => void;
}) {
  const result = useQuery(api.references.search, {
    ...scope,
    dataset,
    date,
    ...(exact ? { code: text } : { q: text, cursor, limit: 20 }),
  });
  if (result === undefined)
    return (
      <Card>
        <SkeletonBlock label="Consultando a tabela…" lines={4} />
      </Card>
    );
  // An expected state, answered as a value: the query follows the table and shows it once a
  // complete version is published, with no retry to press (#647).
  if ("unavailable" in result)
    return (
      <Callout tone="warning" role="status" headingLevel={2} title="Tabela ainda indisponível">
        <p>
          Nenhuma versão completa desta tabela foi publicada. A consulta aparece aqui assim que a
          atualização terminar.
        </p>
      </Callout>
    );
  const rows =
    "page" in result
      ? result.page
      : result.entry
        ? [{ ...result.entry, status: result.status }]
        : [];
  const { manifest } = result;
  const more = "nextCursor" in result && result.nextCursor ? result.nextCursor : null;
  return (
    <div aria-live="polite">
      <Card label="Resultado da consulta" flush>
        <div className="reference-result">
          <div className="reference-result__head">
            <h2 className="ui-card__title">{tables[dataset].title}</h2>
            <dl className="reference-facts">
              <div>
                <dt>Fonte</dt>
                <dd>
                  <a
                    className="ui-link ui-link--action"
                    href={manifest.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {manifest.source}
                  </a>
                </dd>
              </div>
              <div>
                <dt>Versão</dt>
                <dd className="ui-mono">{manifest.version}</dd>
              </div>
              <div>
                <dt>Data consultada</dt>
                <dd className="fiscal-num">{result.date}</dd>
              </div>
              <div>
                <dt>Versão na fonte</dt>
                <dd className="ui-mono">{manifest.sourceVersion}</dd>
              </div>
              <div>
                <dt>Coleta</dt>
                <dd className="fiscal-num">{manifest.retrievedAt}</dd>
              </div>
            </dl>
          </div>
          {manifest.coverage === "snapshot" ? (
            <Callout tone="info">
              Esta fonte retrata {manifest.asOf}. Ela não comprova a vigência em outras datas nem
              contém todo o histórico de códigos.
            </Callout>
          ) : null}
          {!rows.length ? (
            <EmptyState
              icon="search"
              headingLevel={3}
              title={
                "status" in result
                  ? labels[result.status]
                  : "Nenhum resultado para esta pesquisa nesta versão"
              }
              description="Confira o código, a tabela e a data de referência."
            />
          ) : (
            <ul className="reference-rows">
              {rows.map((row) => (
                <li key={row.code}>
                  <span className="ui-mono fiscal-reference-item__code">{row.code}</span>
                  <div className="reference-rows__main">
                    <h3 className="reference-rows__title">{row.description}</h3>
                    <p className="fiscal-meta">
                      {row.state ? <span>UF: {row.state}</span> : null}
                      <span>
                        Início:{" "}
                        <span className="fiscal-num">{row.validFrom ?? "não informado"}</span>
                      </span>
                      <span>
                        Fim: <span className="fiscal-num">{row.validTo ?? "não informado"}</span>
                      </span>
                    </p>
                    {row.details ? (
                      <ReferenceFacts
                        details={row.details}
                        onClassifications={() => classifications(row.code)}
                      />
                    ) : null}
                  </div>
                  <StatusBadge tone={row.status === "out_of_validity" ? "warning" : "neutral"}>
                    {labels[row.status]}
                  </StatusBadge>
                </li>
              ))}
            </ul>
          )}
          {cursor || more ? (
            <nav aria-label="Páginas do resultado" className="ui-pagination">
              {cursor ? (
                <Button size="sm" icon="arrowLeft" onClick={() => next(undefined)}>
                  Voltar ao início
                </Button>
              ) : null}
              {more ? (
                <Button size="sm" onClick={() => next(more)}>
                  Próxima página
                </Button>
              ) : null}
            </nav>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
