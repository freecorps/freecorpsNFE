import { PLATFORM_PLANS } from "../../../../../platform/convex/lib/planCatalog";
import { usageNames } from "../../billing/usage-names.ts";
import { planEntryHref, type EntryPlan } from "../../console-task.ts";
import { SUPPORT_MAILTO } from "../../lib/support.ts";

// Plans, read from the catalog the server enforces (planCatalog.ts), so the
// page never shows a price or quota the platform does not have. The catalog and
// the annual term are on in production since 09/12/2026 (docs/plataforma/BILLING.md): each plan's
// call opens the signup with that plan chosen, paid right after the organization is created. Support is no row: it does not vary by plan (docs/plataforma/BILLING.md).

const integer = new Intl.NumberFormat("pt-BR");
/** Integer cents as an exact decimal text ("149.00"), never floating point (AGENTS.md, §3). */
export const decimalReais = (cents: number) =>
  String(cents)
    .padStart(3, "0")
    .replace(/(\d{2})$/, ".$1");
/**
 * The same cents as the table shows them. Centavos are kept; only a whole price drops its ",00". Not `formatBRL`: format.ts
 * re-exports @freecorps/contracts, which vite.config.ts cannot load when it renders the page.
 */
export const reais = (cents: number) => {
  const [whole, centavos] = decimalReais(cents).split(".");
  return `R$ ${integer.format(Number(whole))}${centavos === "00" ? "" : `,${centavos}`}`;
};

/** The names Uso e plano gives them (plans.tsx). Not shared: that chunk loads with the login. */
const capacityNames = {
  filesBytes: "Arquivos armazenados",
  databaseBytes: "Dados dos documentos armazenados",
  downloadsBytes: "Downloads",
  restReads: "Leituras pela API",
};

/** The unit and base of `formatBytes`, which the panel shows; the plans' sizes are whole. */
const bytesText = (bytes: number) =>
  bytes < 2 ** 30
    ? `${integer.format(bytes / 2 ** 20)} MB`
    : `${integer.format(bytes / 2 ** 30)} GB`;

// The Sandbox plan (`free`) is no column: it is the free test every account starts in, said in
// the heading; Production starts at the Essencial (#708).
const { essential, intermediate, large } = PLATFORM_PLANS;

type Column = {
  id: EntryPlan;
  name: string;
  monthlyCents: number;
  annualCents: number;
  /** What the capture of the companies may use a month in Production, in the unit that plan counts. */
  capture: string;
  bytes: string;
  deliveries: number;
  restReads: number;
  downloads: string;
  files: string;
  database: string;
  exports: number;
  exported: string;
  registry: number;
  companies: number;
  members: number;
  projects: number;
  concurrency: number;
};

// Also the offers of the landing's schema.org data (structuredData in site-plugin.ts): a plan
// announced there is always a column here, at the same price.
export const planColumns: Column[] = [
  {
    id: "essencial",
    name: essential.name,
    monthlyCents: essential.monthlyCents,
    annualCents: essential.annualCents,
    // In Production the Essencial counts new notes (ADR 0010, decision 10); the others, queries.
    capture: `${integer.format(essential.limits.notes)} notas novas`,
    bytes: bytesText(essential.limits.bytes),
    deliveries: essential.limits.deliveries,
    restReads: essential.capacity.restReads,
    downloads: bytesText(essential.capacity.downloadsBytes),
    files: bytesText(essential.capacity.filesBytes),
    database: bytesText(essential.capacity.databaseBytes),
    exports: essential.capacity.exportsCount,
    exported: bytesText(essential.capacity.exportsBytes),
    registry: essential.limits.registry,
    companies: essential.capacity.companies,
    members: essential.capacity.members,
    projects: essential.capacity.projects,
    concurrency: essential.concurrency,
  },
  {
    id: "intermediario",
    name: intermediate.name,
    monthlyCents: intermediate.monthlyCents,
    annualCents: intermediate.annualCents,
    capture: `${integer.format(intermediate.limits.captures)} consultas`,
    bytes: bytesText(intermediate.limits.bytes),
    deliveries: intermediate.limits.deliveries,
    restReads: intermediate.capacity.restReads,
    downloads: bytesText(intermediate.capacity.downloadsBytes),
    files: bytesText(intermediate.capacity.filesBytes),
    database: bytesText(intermediate.capacity.databaseBytes),
    exports: intermediate.capacity.exportsCount,
    exported: bytesText(intermediate.capacity.exportsBytes),
    registry: intermediate.limits.registry,
    companies: intermediate.capacity.companies,
    members: intermediate.capacity.members,
    projects: intermediate.capacity.projects,
    concurrency: intermediate.concurrency,
  },
  {
    id: "grande",
    name: large.name,
    monthlyCents: large.monthlyCents,
    annualCents: large.annualCents,
    capture: `${integer.format(large.limits.captures)} consultas`,
    bytes: bytesText(large.limits.bytes),
    deliveries: large.limits.deliveries,
    restReads: large.capacity.restReads,
    downloads: bytesText(large.capacity.downloadsBytes),
    files: bytesText(large.capacity.filesBytes),
    database: bytesText(large.capacity.databaseBytes),
    exports: large.capacity.exportsCount,
    exported: bytesText(large.capacity.exportsBytes),
    registry: large.limits.registry,
    companies: large.capacity.companies,
    members: large.capacity.members,
    projects: large.capacity.projects,
    concurrency: large.concurrency,
  },
];

type Row = { label: string; value: (column: Column) => string };

const companies: Row = { label: "Empresas", value: (c) => integer.format(c.companies) };
const capture: Row = { label: "Captura das empresas por mês", value: (c) => c.capture };
const reads: Row = {
  label: `${capacityNames.restReads} por mês`,
  value: (c) => integer.format(c.restReads),
};
const files: Row = { label: capacityNames.filesBytes, value: (c) => c.files };

/** What tells the plans apart at a glance; every limit is in the table below the plans. */
const highlights = [companies, capture, reads, files];

const groups: { title: string; rows: Row[] }[] = [
  {
    title: "Por mês",
    rows: [
      { label: "Captura das empresas", value: capture.value },
      { label: usageNames.bytes, value: (c) => c.bytes },
      { label: usageNames.deliveries, value: (c) => integer.format(c.deliveries) },
      { label: capacityNames.restReads, value: reads.value },
      { label: capacityNames.downloadsBytes, value: (c) => c.downloads },
      { label: "Exportações em lote", value: (c) => integer.format(c.exports) },
      { label: "Volume exportado", value: (c) => c.exported },
      { label: usageNames.registry, value: (c) => integer.format(c.registry) },
    ],
  },
  {
    title: "Armazenamento, que não renova",
    rows: [files, { label: capacityNames.databaseBytes, value: (c) => c.database }],
  },
  {
    title: "Conta",
    rows: [
      companies,
      { label: "Projetos", value: (c) => integer.format(c.projects) },
      { label: "Membros", value: (c) => integer.format(c.members) },
      { label: usageNames.concurrency, value: (c) => integer.format(c.concurrency) },
    ],
  },
];

export function Pricing() {
  return (
    <section className="pricing" id="planos" aria-labelledby="pricing-title">
      <div className="section-head">
        <h2 id="pricing-title">Preço por mês, sem taxa de implantação.</h2>
        <p>
          Os três planos incluem a captura de NF-e e a emissão de NFS-e em produção para as suas
          empresas. As NFS-e emitidas não têm cota por mês, mas ocupam o armazenamento do plano.
        </p>
      </div>
      <div className="price-board">
        {planColumns.map((column) => (
          <article
            key={column.id}
            className={`price-plan price-${column.id}`}
            aria-labelledby={`plano-${column.id}`}
          >
            <header className="price-top">
              <h3 id={`plano-${column.id}`}>{column.name}</h3>
              <p className="price-amount">
                <span className="price-value">{reais(column.monthlyCents)}</span>
                <span className="price-cadence">por mês</span>
              </p>
              <p className="price-annual">{`ou ${reais(column.annualCents)} por ano`}</p>
              <a className="btn btn-ghost" href={planEntryHref(column.id)}>
                {`Contratar ${column.name}`}
              </a>
            </header>
            <dl className="price-specs">
              {highlights.map((row) => (
                <div key={row.label}>
                  <dt>{row.label}</dt>
                  <dd>{row.value(column)}</dd>
                </div>
              ))}
            </dl>
          </article>
        ))}
        {/* Opens without JavaScript, as the phone menu does. */}
        <details className="price-all">
          <summary>
            <span className="btn btn-ghost btn-sm">
              <span className="when-closed">Ver todos os limites</span>
              <span className="when-open">Ocultar os limites</span>
            </span>
          </summary>
          <table aria-label="Limites de cada plano">
            <thead>
              <tr>
                <td />
                {planColumns.map((column) => (
                  <th key={column.id} scope="col">
                    {column.name}
                  </th>
                ))}
              </tr>
            </thead>
            {groups.map((group) => (
              <tbody key={group.title}>
                <tr>
                  <th scope="rowgroup" colSpan={4}>
                    {group.title}
                  </th>
                </tr>
                {group.rows.map((row) => (
                  <tr key={row.label}>
                    <th scope="row">{row.label}</th>
                    {planColumns.map((column) => (
                      <td key={column.id}>{row.value(column)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </details>
      </div>
      <div className="price-foot">
        <div className="price-custom">
          <h3>O que gasta a cota por mês?</h3>
          {/* 5 companies × 24 hours × 30 days, and one query every 6 hours: the arithmetic of the
              schedule, without the extra queries of a queue still being read. */}
          <p>
            No Essencial, cada nota nova conta uma vez. Nos outros, conta cada consulta ao fisco,
            que pode trazer nenhuma ou várias notas: 5 empresas a cada 6 horas gastam cerca de 600
            por mês; a cada hora, cerca de 3.600, mais do que o Intermediário inclui. O volume soma
            os arquivos originais e os lotes que o fisco envia, e uma consulta só começa com 18 MB
            livres nele; depois, desconta só o que chegou.
          </p>
          <p>
            Precisa de mais de 10 empresas ou de mais volume?{" "}
            <a className="link" href={SUPPORT_MAILTO}>
              Peça um orçamento
            </a>
          </p>
        </div>
        <ul className="price-terms">
          <li>Cartão pelo Stripe</li>
          <li>Anual: 12 meses pelo preço de 10</li>
          <li>Sem multa para cancelar; o plano vale até o fim do período pago</li>
          <li>
            Rescindir o anual nos 7 dias após o pagamento dá reembolso integral; depois, volta o
            pago menos os meses usados, contando o atual, a preço mensal. Veja os{" "}
            <a href="/termos">termos</a>
          </li>
        </ul>
      </div>
    </section>
  );
}
