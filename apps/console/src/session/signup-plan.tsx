import { PLATFORM_PLANS } from "../../../../platform/convex/lib/planCatalog";
import { entryPlans, entrySearch, type EntryCycle, type EntryPlan } from "../console-task";
import { formatBRL, formatInteger } from "../lib/format";

/**
 * Integer cents as BRL through their decimal digits, never floating point (AGENTS.md, §3). A whole
 * price drops its ",00", as the pricing section does.
 */
function price(cents: number) {
  const digits = String(cents).padStart(3, "0");
  const reais = digits.slice(0, -2);
  const centavos = digits.slice(-2);
  return centavos === "00"
    ? `R$\u00a0${formatInteger(Number(reais))}`
    : formatBRL(`${reais}.${centavos}`);
}
const companies = (count: number) =>
  `${formatInteger(count)} ${count === 1 ? "empresa" : "empresas"}`;

type Option = {
  value: EntryPlan | undefined;
  name: string;
  detail: string;
  price: string;
  per?: string;
};

/**
 * The plan chosen while creating the account. Nothing is charged here: a paid plan opens its
 * confirmation in Cobrança once the organization exists, and the server prices it then. The prices
 * come from the catalog the server enforces (planCatalog.ts). The cycle is a switch above the list,
 * since it changes every price below it.
 */
export function SignupPlan({
  plan,
  cycle,
  disabled,
  onChange,
}: {
  plan: EntryPlan | undefined;
  cycle: EntryCycle;
  disabled: boolean;
  onChange: (plan: EntryPlan | undefined, cycle: EntryCycle) => void;
}) {
  const annual = cycle === "anual";
  const options: Option[] = [
    {
      value: undefined,
      name: PLATFORM_PLANS.free.name,
      detail: `Teste, sem cartão · ${companies(PLATFORM_PLANS.free.capacity.companies)}`,
      price: "Grátis",
    },
    ...(Object.keys(entryPlans) as EntryPlan[]).map((value) => {
      const catalog = PLATFORM_PLANS[entryPlans[value]];
      return {
        value,
        name: catalog.name,
        detail: `Produção fiscal · ${companies(catalog.capacity.companies)}`,
        price: price(annual ? catalog.annualCents : catalog.monthlyCents),
        per: annual ? "por ano" : "por mês",
      };
    }),
  ];
  return (
    <div
      role="group"
      aria-labelledby="signup-plan-title"
      aria-describedby="signup-plan-note"
      className="signup-plan"
    >
      <div className="signup-plan__head">
        <span id="signup-plan-title" className="ui-label">
          Plano
        </span>
        <div role="radiogroup" aria-label="Ciclo de pagamento" className="signup-cycle">
          {(["mensal", "anual"] as const).map((value) => (
            <label key={value} className="signup-cycle__option">
              <input
                type="radio"
                name="signup-cycle"
                className="ui-visually-hidden"
                checked={cycle === value}
                disabled={disabled}
                onChange={() => onChange(plan, value)}
              />
              {value === "mensal" ? (
                "Mensal"
              ) : (
                <>
                  Anual <span className="signup-cycle__gain">2 meses grátis</span>
                </>
              )}
            </label>
          ))}
        </div>
      </div>
      <div role="radiogroup" aria-label="Plano" className="signup-plan__list">
        {options.map((option) => (
          <label key={option.value ?? "sandbox"} className="signup-plan__option">
            <input
              type="radio"
              name="signup-plan"
              checked={plan === option.value}
              disabled={disabled}
              onChange={() => onChange(option.value, cycle)}
            />
            <span className="signup-plan__text">
              <span className="signup-plan__name">{option.name}</span>{" "}
              <span className="signup-plan__detail">{option.detail}</span>
            </span>{" "}
            {/* The spaces separate the parts in the radio's name; a grid drops them on screen. */}
            <span className="signup-plan__price">
              {option.price}
              {option.per ? (
                <>
                  {" "}
                  <span className="signup-plan__per">{option.per}</span>
                </>
              ) : null}
            </span>
          </label>
        ))}
      </div>
      <p id="signup-plan-note" className="signup-plan__note">
        O plano pago é contratado no cartão, pelo Stripe, depois que você criar a organização. Nada
        é cobrado antes disso.
      </p>
    </div>
  );
}

/**
 * The signup's redirect with the plan chosen on its form: only a redirect to the console home
 * (none, or `/console` with the entry's query) carries a plan, since an invitation joins an
 * organization that already pays. The Sandbox removes the plan; the task and destination stay.
 */
export function redirectWithPlan(
  redirect: string | undefined,
  plano: EntryPlan | undefined,
  ciclo: EntryCycle,
): string | undefined {
  if (!plansAtSignup(redirect)) return redirect;
  const query = new URLSearchParams(redirect?.split("?")[1] ?? "");
  const kept = entrySearch(Object.fromEntries(query));
  const next = new URLSearchParams();
  if (kept.tarefa) next.set("tarefa", kept.tarefa);
  if (kept.destino) next.set("destino", kept.destino);
  if (plano) {
    next.set("plano", plano);
    next.set("ciclo", ciclo);
  }
  const text = next.toString();
  if (text) return `/console?${text}`;
  return redirect === undefined ? undefined : "/console";
}
/** Whether the signup offers the plans: not on the way to an invitation or another address. */
export function plansAtSignup(redirect: string | undefined) {
  return redirect === undefined || redirect === "/console" || redirect.startsWith("/console?");
}
