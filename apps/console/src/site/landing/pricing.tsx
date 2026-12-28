import { PLATFORM_PLANS } from "../../../../../platform/convex/lib/planCatalog";
import { capacityNames, usageNames } from "../../billing/usage-names.ts";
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
    companies: large.capacity.companies,
    members: large.capacity.members,
    projects: large.capacity.projects,
    concurrency: large.concurrency,
  },
];

const rows: { label: string; value: (column: Column) => string }[] = [
  { label: "Empresas", value: (c) => integer.format(c.companies) },
  { label: "Captura das empresas por mês", value: (c) => c.capture },
  { label: `${usageNames.bytes} por mês`, value: (c) => c.bytes },
  { label: `${usageNames.deliveries} por mês`, value: (c) => integer.format(c.deliveries) },
  { label: `${capacityNames.restReads} por mês`, value: (c) => integer.format(c.restReads) },
  { label: `${capacityNames.downloadsBytes} por mês`, value: (c) => c.downloads },
  { label: capacityNames.filesBytes, value: (c) => c.files },
  { label: capacityNames.databaseBytes, value: (c) => c.database },
  { label: "Projetos", value: (c) => integer.format(c.projects) },
  { label: "Membros", value: (c) => integer.format(c.members) },
  { label: usageNames.concurrency, value: (c) => integer.format(c.concurrency) },
];

const paid = [essential, intermediate, large];
const inOrder = (values: string[]) => `${values.slice(0, -1).join(", ")} e ${values.at(-1)}`;
/** The quotas of work outside the two services sold here, in one sentence instead of three rows. */
const otherQuotas = `Os planos incluem ainda, na ordem da tabela, ${inOrder(paid.map((p) => integer.format(p.capacity.exportsCount)))} exportações em lote por mês, com ${inOrder(paid.map((p) => bytesText(p.capacity.exportsBytes)))} no total, e ${inOrder(paid.map((p) => integer.format(p.limits.registry)))} consultas de CNPJ no cadastro.`;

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
              {rows.map((row) => (
                <div key={row.label}>
                  <dt>{row.label}</dt>
                  <dd>{row.value(column)}</dd>
                </div>
              ))}
            </dl>
          </article>
        ))}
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
          <p>{otherQuotas}</p>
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
