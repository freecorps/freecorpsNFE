import { useState, type ReactNode, type FormEvent } from "react";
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
import { CompanyContext, rememberedCompany } from "../companies/company-context";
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
  controlProps,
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
  // No company in this route's URL: the choice stays in the screen and in the remembered context.
  // The choice belongs to one organization: another organization starts from its own memory,
  // even if this screen is not remounted.
  const [choice, setChoice] = useState(() => ({
    organizationId: org.id,
    companyId: rememberedCompany(org.id),
  }));
  const companyId = choice.organizationId === org.id ? choice.companyId : rememberedCompany(org.id);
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
function Search(scope: Scope) {
  const [dataset, setDataset] = useState<ReferenceDataset>("municipalities");
  const [search, setSearch] = useState({
    // The tables' validity is a civil date of Brasília: after 21:00 there, UTC is already tomorrow.
    date: todayInBrasilia(),
    text: "",
    exact: false,
  });
  const [cursor, setCursor] = useState<string | undefined>();
  const [retry, setRetry] = useState(0);
  const fields = useFieldErrors();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const missing = { "reference-date": "Informe a data de referência." };
    if (fields.refuse(invalidFields(event.currentTarget, missing))) return;
    const form = new FormData(event.currentTarget);
    const date = form.get("date"),
      text = form.get("q");
    setSearch({
      date: typeof date === "string" ? date : "",
      text: typeof text === "string" ? text.trim() : "",
      exact: form.get("mode") === "exact",
    });
    setCursor(undefined);
  }
  const queryHelp = `Busca por início da descrição, sem distinguir maiúsculas ou acentos. Código exato usa ${tables[dataset].digits} dígitos, sem pontuação.`;
  return (
    <>
      <Card label="Consulta">
        <form
          className="fiscal-filters reference-search"
          onSubmit={submit}
          key={dataset}
          {...fields.props}
        >
          <FormField id="reference-dataset" label="Tabela">
            <Select
              id="reference-dataset"
              value={dataset}
              onChange={(e) => {
                setDataset(e.target.value as ReferenceDataset);
                setSearch({ ...search, text: "", exact: false });
                setCursor(undefined);
                // The form is drawn again, with the last date searched.
                fields.forget("reference-date");
              }}
            >
              {Object.entries(tables).map(([value, table]) => (
                <option key={value} value={value}>
                  {table.option}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField id="reference-mode" label="Tipo de pesquisa">
            <Select id="reference-mode" name="mode">
              <option value="prefix">Início do código ou da descrição</option>
              <option value="exact">Código exato</option>
            </Select>
          </FormField>
          <div className="reference-search__query">
            <FormField id="reference-query" label="Código ou descrição">
              <Input
                {...controlProps("reference-query", undefined, queryHelp)}
                name="q"
                maxLength={100}
                defaultValue={search.text}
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
              defaultValue={search.date}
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
        resetKey={`${dataset}:${JSON.stringify(search)}:${cursor ?? ""}:${retry}`}
        retry={() => setRetry(retry + 1)}
      >
        <Results
          {...scope}
          dataset={dataset}
          search={search}
          cursor={cursor}
          next={setCursor}
          classifications={(cst) => {
            // A cClassTrib starts with its CST: the prefix search lists that CST's classifications.
            setDataset("cclasstrib");
            setSearch({ ...search, text: cst, exact: false });
            setCursor(undefined);
          }}
        />
      </ReferenceError>
    </>
  );
}
function Results({
  dataset,
  search,
  cursor,
  next,
  classifications,
  ...scope
}: Scope & {
  dataset: ReferenceDataset;
  search: { date: string; text: string; exact: boolean };
  cursor?: string;
  next: (cursor: string | undefined) => void;
  classifications: (cst: string) => void;
}) {
  const result = useQuery(api.references.search, {
    ...scope,
    dataset,
    date: search.date,
    ...(search.exact ? { code: search.text } : { q: search.text, cursor, limit: 20 }),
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
                  <a className="ui-link" href={manifest.sourceUrl} target="_blank" rel="noreferrer">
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
