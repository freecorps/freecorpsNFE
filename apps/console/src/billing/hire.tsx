import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useAction } from "convex/react";
import { api } from "../../../../platform/convex/_generated/api";
import { PLATFORM_PLANS } from "../../../../platform/convex/lib/planCatalog";
import { entryCycles, entryPlans, planSearch } from "../console-task";
import { useQuery } from "../lib/convex-query";
import { useAsyncAction } from "../lib/async-action";
import { formatBrasiliaInstant, formatInteger } from "../lib/format";
import { billingOverviewArgs, usageAsOf } from "../lib/page-queries";
import { ActionFailure, useServerClock, useSettled } from "../lib/product-components";
import { ErrorBoundary } from "../lib/route-errors";
import type { Organization } from "../organizations/organizations";
import { Button, buttonClass } from "../ui/button";
import { Callout, Card, DescriptionList, Page, PageHeader } from "../ui/layout";
import {
  annual,
  cardAction,
  cardState,
  failure,
  leftCheckout,
  monthly,
  unpaidRenewalHelp,
  type BillingOverview,
  type PaidTier,
} from "./plans-billing";
import { SupportLink, price } from "./plans";
import { usageNames } from "./usage-names";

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
  const params = useMemo(() => ({ organizationSlug: org.slug }), [org.slug]);
  // Without a known plan there is nothing to contract here: Uso e plano offers every plan.
  useEffect(() => {
    if (!plano)
      void navigate({ to: "/app/$organizationSlug/usage", params, search: {}, replace: true });
  }, [plano, navigate, params]);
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
  const keys = useRef<Record<number, string>>({});
  // As in Cobrança: a Checkout that closed cannot be reopened by its key, so the next one is new.
  const [checkoutState, setCheckoutState] = useState({ open: !!data.checkout, generation: 0 });
  if (checkoutState.open !== !!data.checkout) {
    setCheckoutState({
      open: !!data.checkout,
      generation: checkoutState.generation + (data.checkout ? 0 : 1),
    });
  }
  // The server records the Checkout before it asks Stripe, and keeps it after an uncertain answer.
  // Neither takes this step away: the button shows the wait, and then the refusal and the retry.
  const paying = action.busy || (!!action.error && !data.checkout?.url);
  const params = useMemo(() => ({ organizationSlug: org.slug }), [org.slug]);
  const { live, renewing, current } = cardState(data);
  const name = planName(tier, cycle);
  // The team settled, with this step open, the payment it was waiting for (#1333): no confirmation
  // is coming, and the step sells again.
  const [reviewed, setReviewed] = useState(data.paymentHeld);
  if (data.paymentHeld && !reviewed) setReviewed(true);
  const waiting = back === "retorno" && (data.paymentHeld || !reviewed);

  // The return proves nothing: it only asks the server to read Stripe again, once per visit.
  const refreshCard = useEffectEvent((organizationId: typeof org.id) =>
    refresh({ organizationId }).catch(() => undefined),
  );
  const asked = useRef(false);
  useEffect(() => {
    if (!waiting || asked.current || !data.card) return;
    asked.current = true;
    // In the background, outside `action`: the button stays free, and a failure only leaves the
    // page waiting for the subscription, as before the request.
    void refreshCard(org.id);
  }, [waiting, data.card, org.id]);
  // The paid plan confirmed by Stripe: Uso e plano shows it, with the subscription in Cobrança.
  const confirmed = waiting && !!current;
  useEffect(() => {
    if (confirmed)
      void navigate({ to: "/app/$organizationSlug/usage", params, search: {}, replace: true });
  }, [confirmed, navigate, params]);

  const usage = (
    <Link
      className={buttonClass({ variant: "secondary" })}
      to="/app/$organizationSlug/usage"
      params={params}
    >
      Ir para Uso e plano
    </Link>
  );
  // The first organization starts in the Sandbox when there is room for it; the others have no plan.
  const inSandbox = data.plan?.tier === "free";
  const sandbox = (
    <Link
      className={buttonClass({ variant: "secondary" })}
      to="/app/$organizationSlug"
      params={params}
    >
      {inSandbox ? "Continuar no Sandbox por enquanto" : "Ir para o Início"}
    </Link>
  );
  const refusal = (
    <ActionFailure failure={action.error}>
      <Callout tone="warning">{action.error}</Callout>
    </ActionFailure>
  );
  const underReview = (
    <Callout tone="info" title="Pagamento em análise pela equipe" actions={usage}>
      Já recebemos um pagamento desta organização, e a equipe da Freecorps está conferindo. Até a
      análise terminar, não é possível contratar pelo cartão, para você não pagar duas vezes. A
      contratação volta em Uso e plano assim que a equipe concluir; os detalhes ficam lá, em
      Cobrança. Para acompanhar, fale com o suporte em <SupportLink />.
    </Callout>
  );
  // Back by the cancel link, the payment may have been made: only what is recorded is said (#1300).
  const left = back === "cancelado";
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
  // The server refuses any Checkout meanwhile (#1333): nothing is offered beside the review.
  if (data.paymentHeld)
    return (
      <Page>
        <div className="hire">
          {header(
            `Contratação do ${name}`,
            "A situação da cobrança e os planos disponíveis ficam em Uso e plano.",
          )}
          {underReview}
        </div>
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
          <Card className="hire__card">
            <p className="hire__waiting" role="status" aria-busy="true">
              <span className="ui-spinner" aria-hidden="true" />
              Esperando a confirmação do Stripe…
            </p>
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
            {refusal}
          </Card>
        </div>
      </Page>
    );
  if (renewing && data.settledWithoutPlan)
    return (
      <Page>
        <div className="hire">
          {header(
            "A assinatura anterior ainda renova",
            "Não há plano em vigor por ela. Para contratar de novo, use antes “Cancelar renovação” em Cobrança, em Uso e plano.",
          )}
          <div className="ui-actions">{usage}</div>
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
  if (data.checkout && !paying)
    return (
      <Page>
        <div className="hire">
          {header(
            "Pagamento por cartão em andamento",
            `O link de pagamento do ${planName(data.checkout.tier, data.checkout.cycle === "annual" ? "annual" : "monthly")} vale até ${formatBrasiliaInstant(data.checkout.expiresAt)}.`,
          )}
          {left ? (
            <Callout role="status" tone="info">
              {leftCheckout} Se você já pagou, confira em Uso e plano.
            </Callout>
          ) : null}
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

  const offer = data.card
    ? cardAction(paying ? { ...data, checkout: null } : data, tier, cycle)
    : null;
  const available = !!offer && !offer.held && offer.pending.kind === "checkout";
  if (!available)
    return (
      <Page>
        <div className="hire">
          {header(
            `O ${name} não pode ser contratado agora`,
            left
              ? "A situação da cobrança e os planos disponíveis ficam em Uso e plano."
              : `A organização está pronta${inSandbox ? " e segue no Sandbox, sem cobrança" : ", ainda sem plano"}. Os planos disponíveis ficam em Uso e plano.`,
          )}
          <div className="ui-actions">
            {usage}
            {sandbox}
          </div>
        </div>
      </Page>
    );

  const plan = PLATFORM_PLANS[tier];
  // In Production the Essencial limits new notes; its `imports` are the Sandbox's (ADR 0010).
  const volume =
    "notes" in plan.limits
      ? `${count(plan.limits.notes, "nota nova", "notas novas")} em Produção por mês, somando importação e captura`
      : `${formatInteger(plan.limits.imports)} ${usageNames.imports.toLowerCase()} por mês`;
  const today = cycle === "annual" ? annual[tier] : monthly[tier];
  const unpaidRenewal = unpaidRenewalHelp(data, cycle);
  async function pay() {
    // The same key after an uncertain answer, so the server returns the same Checkout.
    const key = (keys.current[checkoutState.generation] ??= crypto.randomUUID());
    const intention = {
      organizationId: org.id,
      tier,
      key,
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
          left ? `Contratação do ${name}` : `Falta o pagamento do ${name}`,
          left
            ? "O plano pago começa quando o Stripe confirmar o pagamento."
            : `A organização foi criada${inSandbox ? " e está no Sandbox, sem cobrança" : ", ainda sem plano"}. O plano pago começa quando o Stripe confirmar o pagamento.`,
        )}
        {left ? (
          <Callout role="status" tone="info" actions={usage}>
            {leftCheckout} Se você já pagou, confira em Uso e plano antes de tentar de novo.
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
                value: `Produção fiscal, ${count(plan.capacity.companies, "empresa", "empresas")}, ${count(plan.capacity.members, "membro", "membros")} e ${volume}`,
              },
            ]}
          />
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
            {/* Refused with a Checkout still recorded, maybe another tab's: it is given up there. */}
            {data.checkout && !action.busy ? usage : null}
          </div>
          {refusal}
          {unpaidRenewal ? <p className="gestao-help">{unpaidRenewal}</p> : null}
          <p className="gestao-help">
            Você digita o cartão na página do Stripe; ele não passa pela Freecorps. Sem multa para
            cancelar a renovação depois.
          </p>
        </Card>
      </div>
    </Page>
  );
}
