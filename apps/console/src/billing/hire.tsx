import { useEffect, useRef } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useAction } from "convex/react";
import { api } from "../../../../platform/convex/_generated/api";
import { PLATFORM_PLANS } from "../../../../platform/convex/lib/planCatalog";
import { entryCycles, entryPlans, planSearch } from "../console-task";
import { useQuery } from "../lib/convex-query";
import { useAsyncAction } from "../lib/async-action";
import { formatInteger } from "../lib/format";
import { billingOverviewArgs, usageAsOf } from "../lib/page-queries";
import { useServerClock, useSettled } from "../lib/product-components";
import { ErrorBoundary } from "../lib/route-errors";
import type { Organization } from "../organizations/organizations";
import { Button, buttonClass } from "../ui/button";
import { Callout, Card, DescriptionList, Page, PageHeader } from "../ui/layout";
import {
  annual,
  cardAction,
  cardState,
  failure,
  monthly,
  type BillingOverview,
  type PaidTier,
} from "./plans-billing";
import { price } from "./plans";

type Cycle = "monthly" | "annual";
type Back = "retorno" | "cancelado" | undefined;

/**
 * The contracting step after the organization is created with a paid plan chosen in the signup:
 * the plan, what it costs today and after, and the way to the Stripe Checkout or on in the Sandbox.
 * Nothing here grants a plan: the server prices and admits the Checkout (`billing.checkout`), and
 * the plan comes with the paid invoice Stripe confirms. Back from Stripe, the step waits for that
 * confirmation, reactively, and then opens Uso e plano.
 */
export function HirePage({ org, contextKey }: { org: Organization; contextKey: string }) {
  const search = useSearch({ strict: false }) as {
    plano?: unknown;
    ciclo?: unknown;
    cobranca?: unknown;
  };
  const { plano, ciclo } = planSearch(search);
  const navigate = useNavigate();
  const params = { organizationSlug: org.slug };
  // Without a known plan there is nothing to contract here: Uso e plano offers every plan.
  useEffect(() => {
    if (!plano)
      void navigate({ to: "/app/$organizationSlug/usage", params, search: {}, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `params` is rebuilt from the slug on every render.
  }, [plano, navigate, org.slug]);
  if (!plano) return null;
  const back: Back =
    search.cobranca === "retorno" || search.cobranca === "cancelado" ? search.cobranca : undefined;
  return (
    <ErrorBoundary
      key={`${org.id}:${contextKey}:${org.role}`}
      fallback={(error, reset) => (
        <Page>
          <Callout
            tone="warning"
            title="Não foi possível carregar a contratação"
            actions={<Button onClick={reset}>Tentar novamente</Button>}
          >
            {failure(error)}
          </Callout>
        </Page>
      )}
    >
      <HireQuery
        org={org}
        tier={entryPlans[plano]}
        cycle={entryCycles[ciclo ?? "mensal"]}
        back={back}
      />
    </ErrorBoundary>
  );
}

function HireQuery(props: { org: Organization; tier: PaidTier; cycle: Cycle; back: Back }) {
  // The same subscription as Cobrança: the hour the route asks and then each `changesAt`.
  const [asOf, follow] = useServerClock(usageAsOf);
  const data = useSettled(
    useQuery(api.billing.overview, billingOverviewArgs({ org: props.org }, asOf)),
    props.org.id,
  );
  follow(data?.changesAt);
  if (data === undefined)
    return (
      <Page>
        <p className="gestao-help" aria-busy="true">
          Carregando a contratação…
        </p>
      </Page>
    );
  return <Hire {...props} data={data} />;
}

/** "Intermediário mensal" or "Grande anual". */
const planName = (tier: PaidTier, cycle: Cycle) =>
  `${PLATFORM_PLANS[tier].name} ${cycle === "annual" ? "anual" : "mensal"}`;
const count = (value: number, one: string, many: string) =>
  `${formatInteger(value)} ${value === 1 ? one : many}`;

export function Hire({
  org,
  data,
  tier,
  cycle,
  back,
}: {
  org: Organization;
  data: BillingOverview;
  tier: PaidTier;
  cycle: Cycle;
  back: Back;
}) {
  const checkout = useAction(api.billing.checkout);
  const refresh = useAction(api.billing.refresh);
  const action = useAsyncAction(failure);
  const navigate = useNavigate();
  const key = useRef<string | null>(null);
  const params = { organizationSlug: org.slug };
  const { live, current } = cardState(data);
  const name = planName(tier, cycle);
  const waiting = back === "retorno";

  // The return proves nothing: it only asks the server to read Stripe again, once per visit.
  const asked = useRef(false);
  useEffect(() => {
    if (!waiting || asked.current || !data.card) return;
    asked.current = true;
    // In the background, outside `action`: the button stays free, and a failure only leaves the
    // page waiting for the subscription, as before the request.
    refresh({ organizationId: org.id }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Once per visit: `refresh` changes identity on every render.
  }, [waiting, data.card, org.id]);
  // The paid plan confirmed by Stripe: Uso e plano shows it, with the subscription in Cobrança.
  const confirmed = waiting && !!current;
  useEffect(() => {
    if (confirmed)
      void navigate({ to: "/app/$organizationSlug/usage", params, search: {}, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `params` is rebuilt from the slug on every render.
  }, [confirmed, navigate, org.slug]);

  const usage = (
    <Link
      className={buttonClass({ variant: "secondary" })}
      to="/app/$organizationSlug/usage"
      params={params}
    >
      Ir para Uso e plano
    </Link>
  );
  const sandbox = (
    <Link
      className={buttonClass({ variant: "secondary" })}
      to="/app/$organizationSlug"
      params={params}
    >
      Continuar no Sandbox por enquanto
    </Link>
  );
  const header = (title: string, description: string) => (
    <PageHeader eyebrow={org.name} title={title} description={description} />
  );

  if (confirmed)
    return (
      <Page>
        <p className="gestao-help" role="status">
          {name} confirmado. Abrindo Uso e plano…
        </p>
      </Page>
    );
  if (waiting)
    return (
      <Page>
        <div className="hire">
          {header(
            `Confirmando o pagamento do ${name}`,
            "O plano começa quando o Stripe confirmar a fatura paga. Esta página continua sozinha.",
          )}
          {data.reviews.length ? (
            <Callout tone="info" title="Pagamento em análise pela equipe" actions={usage}>
              O plano não muda por conta própria enquanto a equipe da Freecorps confere o pagamento.
              Os detalhes ficam em Cobrança, em Uso e plano.
            </Callout>
          ) : (
            <Card className="hire__card">
              <p className="hire__waiting" role="status" aria-busy="true">
                <span className="ui-spinner" aria-hidden="true" />
                Esperando a confirmação do Stripe…
              </p>
              {action.error ? <Callout tone="warning">{action.error}</Callout> : null}
              <div className="ui-actions">
                <Button
                  disabled={action.busy}
                  loading={action.busy}
                  loadingLabel="Conferindo…"
                  onClick={() => action.run(() => refresh({ organizationId: org.id }))}
                >
                  Conferir pagamento
                </Button>
                {usage}
              </div>
            </Card>
          )}
        </div>
      </Page>
    );
  if (current || live)
    return (
      <Page>
        <div className="hire">
          {header(
            "Esta organização já tem plano pago",
            "Para mudar de plano ou de ciclo, use Cobrança, em Uso e plano.",
          )}
          <div className="ui-actions">{usage}</div>
        </div>
      </Page>
    );
  if (data.checkout)
    return (
      <Page>
        <div className="hire">
          {header(
            "Pagamento por cartão em andamento",
            `O link de pagamento do ${planName(data.checkout.tier, data.checkout.cycle === "annual" ? "annual" : "monthly")} continua aberto no Stripe.`,
          )}
          <div className="ui-actions">
            {data.checkout.url ? (
              <a className={buttonClass({ variant: "primary" })} href={data.checkout.url}>
                Continuar no Stripe
              </a>
            ) : null}
            {usage}
          </div>
        </div>
      </Page>
    );

  const offer = data.card ? cardAction(data, tier, cycle) : null;
  const available = !!offer && !offer.held && offer.pending.kind === "checkout";
  if (!available)
    return (
      <Page>
        <div className="hire">
          {header(
            `O ${name} não pode ser contratado agora`,
            "A organização está pronta e segue no Sandbox, sem cobrança. Os planos disponíveis ficam em Uso e plano.",
          )}
          <div className="ui-actions">
            {usage}
            {sandbox}
          </div>
        </div>
      </Page>
    );

  const plan = PLATFORM_PLANS[tier];
  const today = cycle === "annual" ? annual[tier] : monthly[tier];
  async function pay() {
    // One key per visit: a retry after an uncertain answer gets the same Checkout back.
    key.current ??= crypto.randomUUID();
    const intention = {
      organizationId: org.id,
      tier,
      key: key.current,
      back: "contratar" as const,
    };
    return action.run(() => checkout(cycle === "annual" ? { ...intention, cycle } : intention), {
      done: ({ url }) => window.location.assign(url),
    });
  }
  return (
    <Page>
      <div className="hire">
        {header(
          `Falta o pagamento do ${name}`,
          "A organização foi criada e está no Sandbox, sem cobrança. O plano pago começa quando o Stripe confirmar o pagamento.",
        )}
        {back === "cancelado" ? (
          <Callout role="status" tone="info">
            Pagamento não concluído. Nada foi cobrado.
          </Callout>
        ) : null}
        <Card title={name}>
          <DescriptionList
            items={[
              { term: "Hoje", value: `${price(today)}, no pagamento` },
              {
                term: "Depois",
                value:
                  cycle === "annual"
                    ? `${price(today)} por ano, renovado no mesmo dia e horário`
                    : `${price(today)} por mês, renovado no mesmo dia e horário`,
              },
              {
                term: "Inclui",
                value: `Produção fiscal, ${count(plan.capacity.companies, "empresa", "empresas")}, ${count(plan.capacity.members, "membro", "membros")} e ${count(plan.limits.imports, "importação", "importações")} por mês`,
              },
            ]}
          />
          {action.error ? (
            <Callout role="alert" tone="warning">
              {action.error}
            </Callout>
          ) : null}
          <div className="ui-actions">
            <Button
              variant="primary"
              disabled={action.busy}
              loading={action.busy}
              loadingLabel="Abrindo o Stripe…"
              onClick={() => void pay()}
            >
              Pagar com cartão no Stripe
            </Button>
            {sandbox}
          </div>
          <p className="gestao-help">
            Você digita o cartão na página do Stripe; ele não passa pela Freecorps. Sem multa para
            cancelar a renovação depois.
          </p>
        </Card>
      </div>
    </Page>
  );
}
