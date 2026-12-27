import { PLATFORM_PLANS } from "../../../../../platform/convex/lib/planCatalog";
import { usageNames } from "../../billing/usage-names.ts";
import { destinationEntryHref } from "../../console-task.ts";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "../../lib/support.ts";
import { Arrow } from "./shell.tsx";

// Plans, read from the catalog the server enforces (planCatalog.ts), so the
// page never shows a price or quota the platform does not have. The catalog and
// the annual term are on in production since 09/12/2026 (docs/plataforma/BILLING.md):
// the plan is chosen at the signup and paid in the contracting step right after the organization is created, so the call leads to the
// signup. Support is no row: it does not vary by plan (docs/plataforma/BILLING.md).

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
const reais = (cents: number) => {
  const [whole, centavos] = decimalReais(cents).split(".");
  return `R$ ${integer.format(Number(whole))}${centavos === "00" ? "" : `,${centavos}`}`;
};

// The Sandbox plan (`free`) is no column: it is the free test every account starts in, said in
// the heading; Production starts at the Essencial (#708).
const { essential, intermediate, large } = PLATFORM_PLANS;

type Column = {
  id: string;
  name: string;
  monthlyCents: number;
  annualCents: number;
  volume: string;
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
    // The hosted import runs only in the sandbox (docs/ajuda), so the row names it; in Production
    // the Essencial caps the new notes instead (ADR 0010, decision 10), said below.
    volume: integer.format(essential.limits.imports),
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
    volume: integer.format(intermediate.limits.imports),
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
    volume: integer.format(large.limits.imports),
    companies: large.capacity.companies,
    members: large.capacity.members,
    projects: large.capacity.projects,
    concurrency: large.concurrency,
  },
];

const rows: { label: string; value: (column: Column) => string }[] = [
  { label: "Empresas", value: (c) => integer.format(c.companies) },
  { label: "Membros", value: (c) => integer.format(c.members) },
  { label: "Projetos de integração", value: (c) => integer.format(c.projects) },
  { label: `${usageNames.imports} por mês no sandbox`, value: (c) => c.volume },
  { label: usageNames.concurrency, value: (c) => integer.format(c.concurrency) },
];

export function Pricing() {
  return (
    <section className="pricing" id="planos" aria-labelledby="pricing-title">
      <div className="section-head">
        <h2 id="pricing-title">Preço fechado. Sem taxa de implantação.</h2>
        <p>
          Escolha o plano ao criar a conta e pague no cartão logo depois de criar a organização.
          Depois, quem é proprietário ou administrador muda o plano no painel, em Uso e plano. O
          plano Sandbox, o ambiente de teste, não tem custo nem pede cartão; a captura e a emissão
          da empresa em produção começam no Essencial.
        </p>
        <a className="btn btn-primary" href={destinationEntryHref("plano")}>
          Criar conta e escolher o plano
          <Arrow />
        </a>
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
          <h3>Personalizado</h3>
          <p>
            Mais empresas, membros ou volume. Preço por orçamento, sem piso público, e prazo
            acordado com você.
          </p>
          <p>
            Peça um orçamento por e-mail a{" "}
            <a className="link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>
            .
          </p>
        </div>
        <ul className="price-terms">
          <li>Cartão pelo Stripe</li>
          <li>Anual: 12 meses pelo preço de 10</li>
          <li>Cancelamento sem multa, vale até o fim do período pago</li>
          <li>Rescindir o anual devolve o pago menos os meses usados, a preço mensal</li>
          <li>
            No Essencial, a importação e a captura da empresa em produção contam{" "}
            {integer.format(essential.limits.notes)} notas novas por mês e, no limite, pausam até o
            mês seguinte
          </li>
          <li>Emissão com validade fiscal fora dos planos</li>
        </ul>
      </div>
    </section>
  );
}
