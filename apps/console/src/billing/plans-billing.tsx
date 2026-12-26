import { messageForError } from "../lib/errors";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useAction } from "convex/react";
import { ActionFailure, useServerClock, useSettled } from "../lib/product-components";
import { billingOverviewArgs, usageAsOf } from "../lib/page-queries";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "../../../../platform/convex/_generated/api";
import { PLATFORM_PLANS } from "../../../../platform/convex/lib/planCatalog";
import type { Organization } from "../organizations/organizations";
import { useQuery } from "../lib/convex-query";
import { useAsyncAction } from "../lib/async-action";
import { ErrorBoundary } from "../lib/route-errors";
import { formatBrasiliaInstant } from "../lib/format";
import { SupportLink, annualMessages, paymentHeldHelp, price, refusalOf, tierNames } from "./plans";
import { Button, buttonClass } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { Callout, Card, DescriptionList, StatusBadge } from "../ui/layout";

export type PaidTier = "essential" | "intermediate" | "large";
export type BillingOverview = FunctionReturnType<typeof api.billing.overview>;
const tiers: PaidTier[] = ["essential", "intermediate", "large"];
// The catalog the server prices with; the server still charges what it computes.
export const monthly: Record<PaidTier, number> = {
  essential: PLATFORM_PLANS.essential.monthlyCents,
  intermediate: PLATFORM_PLANS.intermediate.monthlyCents,
  large: PLATFORM_PLANS.large.monthlyCents,
};
export const annual: Record<PaidTier, number> = {
  essential: PLATFORM_PLANS.essential.annualCents,
  intermediate: PLATFORM_PLANS.intermediate.annualCents,
  large: PLATFORM_PLANS.large.annualCents,
};
const reviewNames: Record<string, string> = {
  REFUND_FULL: "Reembolso total registrado no Stripe",
  REFUND_PARTIAL: "Reembolso parcial registrado no Stripe",
  DISPUTE_OPENED: "Contestação aberta pelo banco do cartão",
  DISPUTE_WON: "Contestação encerrada a favor da Freecorps",
  DISPUTE_LOST: "Contestação encerrada a favor do titular do cartão",
  DISPUTE_CLOSED: "Contestação encerrada",
  DUPLICATE_PAYMENT: "Pagamento de um mês ou de uma mudança de plano que já estavam pagos",
  LATE_PAYMENT: "Pagamento recebido depois do fim do mês cobrado",
  QUOTA_EXCEEDED: "O plano pago não comporta o uso atual da organização",
  PLAN_UNAVAILABLE: "Pagamento recebido com a contratação indisponível",
  ANNUAL_TERM_ACTIVE: "Pagamento recebido com um plano anual em vigor ou agendado",
  ANNUAL_TERM_REQUIRED: "Mudança de plano anual paga sem o plano anual em vigor",
  ANNUAL_TERM_SCHEDULED: "Mudança de plano anual paga com um plano anual agendado",
  ANNUAL_TERM_RESCINDED: "Cobrança de uma assinatura anual já rescindida",
  RENEWAL_BELOW_UPGRADE: "Renovação cobrada abaixo do plano da mudança paga",
  SUBSCRIPTION_STOP_FAILED: "Cancelamento da assinatura anual rescindida pendente no Stripe",
  CHECKOUT_EXPIRY_FAILED: "Link de pagamento encerrado aqui, com o cancelamento pendente no Stripe",
  SUBSCRIPTION_REQUIRED: "Mudança de plano anual paga sem a assinatura anual do plano",
  AMOUNT_MISMATCH: "Pagamento com valor diferente do cobrado",
  PRICE_UNKNOWN: "Pagamento por um preço que não confere com o catálogo",
  INVOICE_UNEXPECTED: "Pagamento por um período que não confere com a assinatura",
};
/** The stop of the subscription of a blocked first annual charge (`source: "grant"`). */
const grantStops: Record<string, string> = {
  SUBSCRIPTION_STOP_PENDING:
    "Cancelamento em andamento no Stripe da assinatura anual cuja cobrança não virou plano",
  SUBSCRIPTION_STOP_FAILED:
    "Cancelamento pendente no Stripe da assinatura anual cuja cobrança não virou plano",
};
const reviewName = (item: { source: string; code: string }) =>
  (item.source === "grant" ? grantStops[item.code] : undefined) ??
  reviewNames[item.code] ??
  "Pagamento em análise";
/** What giving up a Checkout did: only an expired session proves that nothing was charged (#1232). */
const abandonOutcomes: Record<
  FunctionReturnType<typeof api.billing.abandonCheckout>["outcome"],
  string
> = {
  expired: "Pagamento por cartão abandonado. Nada foi cobrado por ele.",
  unopened:
    "Pagamento por cartão abandonado antes de o link ficar pronto. Ele não pode mais ser usado.",
  paid: "Não foi possível desistir: o pagamento já tinha sido concluído no Stripe. Confira abaixo a situação da cobrança.",
  processing:
    "Não foi possível desistir: o pagamento já estava em processamento no Stripe. O plano só muda quando a cobrança for confirmada. Use “Conferir pagamento” para ver a situação.",
  closed:
    "Este pagamento foi encerrado sem a cobrança ser confirmada. Confira a situação em “Cartão e faturas”.",
};
/**
 * Back by the cancel link of the Checkout. The address proves nothing: the session may be paid in
 * another tab, or still open (#1300).
 */
export const leftCheckout =
  "Você voltou da página de pagamento do Stripe. Isso não confirma se houve cobrança.";
const billingPurpose = "Como a organização paga pelo plano.";
/**
 * The return from Stripe leaves the address once it was answered (#1403), and the rest stays: the
 * router follows `replaceState`, and the state keeps its entry.
 */
function consumeReturn() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("cobranca")) return;
  url.searchParams.delete("cobranca");
  window.history.replaceState(window.history.state, "", url);
}
const ended = ["canceled", "incomplete_expired"];
/** Kept as the message; what follows from it is read from the billing on screen (#1251). */
const renewalCancelled = "Renovação cancelada.";

/**
 * The one notice that the card is off while the catalog is on (#761): what it stops and what the
 * organization can do. The catalog off has its own notice in "Escolha seu plano", and the
 * Sandbox, when this organization can claim it, has its own button there.
 */
const cardUnavailable = (
  <Callout title="Pagamento por cartão indisponível">
    Por enquanto, não é possível assinar nem mudar de plano pago pelo cartão. Volte a esta página
    mais tarde ou fale com o suporte em <SupportLink />.
  </Callout>
);

/**
 * The plan in force and its end, the UTC instant it was bought until: a monthly plan ends on an
 * anniversary of its signing (ADR 0012).
 */
const planUntil = (plan: { tier: string; endsAt: number | null }) =>
  `${tierNames[plan.tier] ?? plan.tier}${plan.endsAt ? `, até ${formatBrasiliaInstant(plan.endsAt)}` : ", sem vencimento"}`;

export function failure(error: unknown) {
  // A sale that waits for the plan in force ends with the date it becomes available (ADR 0012).
  const { code, availability } = refusalOf(error);
  const messages: Record<string, string> = {
    ...annualMessages,
    ACCESS_DENIED: "Apenas o proprietário e administradores podem gerenciar a cobrança.",
    UNAUTHENTICATED: "Sua sessão terminou. Entre novamente para continuar.",
    BILLING_DISABLED: "O pagamento por cartão está indisponível no momento.",
    BILLING_UNAVAILABLE:
      "O Stripe não respondeu. Nada foi cobrado por esta tentativa; tente novamente em instantes.",
    PLANS_DISABLED: "A contratação de planos está indisponível no momento.",
    PLAN_UNAVAILABLE: "Esta mudança de plano está indisponível. Confira a situação atual.",
    CHECKOUT_PENDING:
      "Já existe um pagamento por cartão em andamento. Conclua-o no Stripe ou use “Desistir”, em Cobrança, antes de tentar de novo.",
    CHECKOUT_UNCONFIRMED:
      "O link de pagamento anterior não está mais disponível aqui, mas o Stripe ainda não confirmou se ele foi pago. Nada foi cobrado por esta tentativa; tente novamente mais tarde.",
    CHECKOUT_ABANDON_UNCONFIRMED:
      "O Stripe não confirmou a desistência. O link ainda pode valer, ou o pagamento já pode ter sido feito. Tente desistir de novo em instantes.",
    // The upgrade closes 45 minutes before the month of the plan turns, with the date it
    // reopens, and the annual one also in the last 72 hours of the annual plan.
    PERIOD_CLOSING:
      "Pelo cartão, a mudança de plano fecha 45 minutos antes da renovação ou do fim do mês do plano anual, e nas últimas 72 horas do plano anual.",
    SUBSCRIPTION_REQUIRED: "Não há assinatura por cartão nesta organização.",
    SUBSCRIPTION_CANCELLING:
      "A renovação está cancelada. Retome a renovação antes de mudar o plano.",
    RENEWAL_RESUMING:
      "A retomada da renovação da assinatura atual ainda não foi confirmada pelo Stripe. Nada foi cobrado por esta tentativa.",
    SUBSCRIPTION_REPLACED:
      "Esta assinatura mensal foi substituída por um plano anual. A renovação dela não pode ser retomada.",
    QUOTA_EXCEEDED: "O uso atual não cabe neste plano. Nada foi alterado.",
    RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
    ORGANIZATION_CLOSED: "Esta organização foi encerrada.",
  };
  return code && Object.hasOwn(messages, code)
    ? messages[code] + availability
    : messageForError(
        error,
        {},
        "Não foi possível concluir. Confira a situação da cobrança e tente novamente.",
      );
}

/**
 * Card subscription, the only way to buy a paid plan: method, period, next charge, pending
 * items. Only owners and admins read billing (`billing.overview` refuses the other roles), so the
 * card is not shown to them at all.
 */
export function PlanBilling({
  org,
  contextKey,
  request,
}: {
  org: Organization;
  contextKey: string;
  request?: CardRequest | null;
}) {
  if (org.role !== "owner" && org.role !== "admin") return null;
  return (
    <ErrorBoundary
      key={`${org.id}:${contextKey}:${org.role}`}
      fallback={(error, reset) => (
        <Callout
          tone="warning"
          title="Não foi possível carregar a cobrança"
          actions={<Button onClick={reset}>Tentar novamente</Button>}
        >
          {failure(error)}
        </Callout>
      )}
    >
      <BillingQuery org={org} request={request} />
    </ErrorBoundary>
  );
}
function BillingQuery({ org, request }: { org: Organization; request?: CardRequest | null }) {
  // The server's query never reads the clock (#45): the page passes the hour, as the route's
  // loader asks, and then the instant the answer says it changes (`changesAt`, #567): the start of
  // a plan just granted, so "Plano e período" follows the grant as the Usage page does (#528), an
  // end or the expiry of a Checkout.
  const [asOf, follow] = useServerClock(usageAsOf);
  const data = useSettled(
    useQuery(api.billing.overview, billingOverviewArgs({ org }, asOf)),
    org.id,
  );
  follow(data?.changesAt);
  if (data === undefined)
    return (
      <p className="gestao-help" aria-busy="true">
        Carregando cobrança…
      </p>
    );
  return <Billing org={org} data={data} request={request} />;
}

type Pending =
  | { kind: "checkout"; tier: PaidTier; cycle: "monthly" | "annual" }
  | { kind: "renewal"; change: PaidTier | "cancel" | "resume" }
  | { kind: "abandon"; checkoutId: NonNullable<BillingOverview["checkout"]>["id"] };
/** A plan row's request to subscribe by card: a new object per click. */
export type CardRequest = { tier: PaidTier; cycle: "monthly" | "annual" };

/** The card subscription as billing reads it: what renews and the paid tier in force. */
export function cardState(data: BillingOverview) {
  const sub = data.account?.subscription ?? null;
  // A paid, cancelled monthly that pays for no plan in force: an annual replaced its month (ADR
  // 0012), and the rescission of that annual ended the plan or left the access of its month
  // (#528). A monthly never pays a term's plan. Its periodEnd is no longer the end of a plan, and
  // nothing is left to resume. An unpaid one stays: its open invoice still brings the plan back.
  // So does one whose new period Stripe has not charged yet (#1415).
  // So does one while a payment received waits for the team: a monthly whose grant is held also
  // has no plan. A refund, a dispute or a link to cancel says nothing of it (#1203, #1333).
  // Once the team settled its payment without a plan, nothing is left either: an annual too, and
  // with the Sandbox in force.
  const replaced =
    !!sub &&
    sub.status === "active" &&
    sub.cancelAtPeriodEnd &&
    (data.settledWithoutPlan ||
      (!sub.annual &&
        !data.account?.openInvoice &&
        !data.account?.pendingRenewal?.current &&
        !data.paymentHeld &&
        (!data.plan || !!data.plan.annual) &&
        // A plan granted after `asOf` is not in force yet, only until the card asks at its start.
        data.planStartsAt === null));
  const live = sub && !ended.includes(sub.status) && !replaced ? sub : null;
  const renewing = !!live && !live.cancelAtPeriodEnd;
  // The refused renewal of this subscription, which Stripe keeps trying even after "Cancelar
  // renovação" (#1251). Only while `past_due`: then `periodEnd` closes the period not paid yet.
  // In another status it is usually an earlier subscription's: the account does not say which
  // one, nor whether Stripe still tries it, so only "Pagamento recusado" tells it.
  const owed = live?.status === "past_due" ? (data.account?.openInvoice ?? null) : null;
  // The renewal of the period that began, still to be charged for the first time (#1415). As above,
  // `periodEnd` closes a period not paid yet.
  const untried = data.account?.pendingRenewal ?? null;
  const due = live && !owed && untried?.current ? untried : null;
  const current = data.plan && data.plan.tier in monthly ? (data.plan.tier as PaidTier) : null;
  const renewal = data.account?.renewalTier ?? live?.tier ?? null;
  /** What Stripe still charges at the renewal while it has not confirmed the change (#1250). */
  const unconfirmed = renewing && live?.tier && live.tier !== renewal ? live.tier : null;
  /** The renewal goes back up to the tier of the card monthly in force, with no charge now. */
  const restores = (tier: PaidTier) =>
    !!current &&
    !data.plan?.annual &&
    !!renewal &&
    monthly[renewal] < monthly[tier] &&
    monthly[tier] <= monthly[current];
  return { live, renewing, owed, due, current, renewal, unconfirmed, restores };
}

/** A renewal Stripe refused, by the cycle of its subscription, or null for any other invoice. */
const refusedRenewal = (invoice: NonNullable<BillingOverview["account"]>["openInvoice"]) =>
  invoice?.monthly ? "mensalidade recusada" : invoice?.annual ? "cobrança anual recusada" : null;

/**
 * What happens to a renewal not paid yet when a subscription of `cycle` is signed, refused (#1414,
 * #1437) or still to be charged (#1415), or null when there is none. Stripe voids it only after the
 * new one is paid, and may charge it until then, unless it gave up and ended the
 * subscription.
 */
export function unpaidRenewalHelp(data: BillingOverview, cycle: "monthly" | "annual") {
  if (data.annualBlocked) return null;
  const { live, owed, due } = cardState(data);
  const replaced = "um anual do mesmo plano ou de um maior o substitui sem desconto";
  if (due && !live?.annual && cycle === "annual")
    return `O Stripe ainda vai cobrar a mensalidade de ${price(due.amountDueCents)} do mês que acabou de começar. Cobrada antes do pagamento do anual, ela paga esse mês, e ${replaced}: para aproveitar o mês pago, assine o anual perto do fim dele. Se o anual for pago antes, pedimos ao Stripe que cancele essa cobrança; se ele a fizer mesmo assim, o pagamento fica em análise pela equipe.`;
  const refused = data.account?.openInvoice;
  const name = refusedRenewal(refused ?? null);
  if (!refused || !name || refused.replaced) return null;
  const [signing, paid] =
    cycle === "annual"
      ? ["assinar o anual", "do anual"]
      : ["assinar de novo", "da nova assinatura"];
  return `Se você ${signing}, não precisa pagar a ${name} de ${price(refused.amountDueCents)}: confirmado o pagamento ${paid}, pedimos ao Stripe que anule essa fatura.${
    owed && refused.monthly && cycle === "annual"
      ? ` Até a anulação, ele ainda pode cobrá-la. Cobrada antes do pagamento do anual, ela paga o mês atual, e ${replaced}; cobrada depois, o pagamento fica em análise pela equipe.`
      : ""
  }`;
}

/**
 * The card action billing offers for one tier and cycle, shared by the Cobrança card and the plan
 * rows (#759), or null when there is none. `held` says why it waits.
 */
export function cardAction(data: BillingOverview, tier: PaidTier, cycle: "monthly" | "annual") {
  // The catalog off refuses every change of tier (`PLANS_DISABLED`), and its notice says so once
  // (#761): no button leads to that refusal.
  if (!data.catalog) return null;
  const { live, renewing, current, renewal, unconfirmed, restores } = cardState(data);
  const name = tierNames[tier];
  // The server refuses every Checkout meanwhile (`PAYMENT_UNDER_REVIEW`, #1333); a change of the
  // renewal charges nothing now and goes on.
  const review = data.paymentHeld ? paymentHeldHelp : null;
  const paying = data.checkout ? "Há um pagamento por cartão em andamento, em Cobrança." : null;
  const open = review ?? paying;
  const offer = (pending: Pending, label: string, held: string | null = open) => ({
    pending,
    label,
    held,
  });
  if (cycle === "annual")
    return data.annualEnabled && !live?.annual
      ? offer(
          { kind: "checkout", tier, cycle },
          `Assinar ${name} anual no cartão`,
          open ??
            (renewing
              ? "Para assinar o anual, use antes “Cancelar renovação” em Cobrança."
              : data.annualBlocked
                ? "Há um plano anual em vigor ou agendado."
                : null),
        )
      : null;
  if (!live) return offer({ kind: "checkout", tier, cycle }, `Assinar ${name} no cartão`);
  // The annual upgrade is offered on the term itself; its downgrade is not sold yet.
  if (live.annual) return null;
  if (current && monthly[tier] > monthly[current] && renewing)
    return offer({ kind: "checkout", tier, cycle }, `Mudar para ${name}`);
  // Below the renewal, or back up to the monthly plan in force, already paid: that undoes a
  // downgrade scheduled for the renewal. The renewal itself only while Stripe has not confirmed it.
  if (
    renewal &&
    renewing &&
    (tier === renewal ? unconfirmed : monthly[tier] < monthly[renewal] || restores(tier))
  )
    return offer({ kind: "renewal", change: tier }, `Renovar como ${name}`, paying);
  return null;
}

/**
 * The card action of one paid plan row, the same one the Cobrança card offers; a click opens its
 * confirmation there (#759). Only owners and admins read billing, so the others see nothing.
 */
export function PlanCardAction({
  org,
  tier,
  cycle,
  onRequest,
}: {
  org: Organization;
  tier: string;
  cycle: "monthly" | "annual";
  onRequest: (request: CardRequest) => void;
}) {
  if ((org.role !== "owner" && org.role !== "admin") || !Object.hasOwn(monthly, tier)) return null;
  // Cobrança says why it did not load; the row only leaves the action out.
  return (
    <ErrorBoundary key={`${org.id}:${org.role}`} fallback={() => null}>
      <PlanCardQuery org={org} tier={tier as PaidTier} cycle={cycle} onRequest={onRequest} />
    </ErrorBoundary>
  );
}
function PlanCardQuery({
  org,
  tier,
  cycle,
  onRequest,
}: {
  org: Organization;
  tier: PaidTier;
  cycle: "monthly" | "annual";
  onRequest: (request: CardRequest) => void;
}) {
  // The same arguments as the Cobrança card: the client keeps one subscription for both.
  const [asOf, follow] = useServerClock(usageAsOf);
  const data = useSettled(
    useQuery(api.billing.overview, billingOverviewArgs({ org }, asOf)),
    org.id,
  );
  follow(data?.changesAt);
  if (data === undefined) return null;
  // Cobrança says it once, with what to do (#761); the row only leaves the action out.
  if (!data.card) return null;
  const offer = cardAction(data, tier, cycle);
  if (!offer) return null;
  if (offer.held) return <p className="gestao-help">{offer.held}</p>;
  return <Button onClick={() => onRequest({ tier, cycle })}>{offer.label}</Button>;
}

export function Billing({
  org,
  data,
  request = null,
}: {
  org: Organization;
  data: BillingOverview;
  request?: CardRequest | null;
}) {
  const checkout = useAction(api.billing.checkout);
  const changeRenewal = useAction(api.billing.changeRenewal);
  const portal = useAction(api.billing.portal);
  const refresh = useAction(api.billing.refresh);
  const abandon = useAction(api.billing.abandonCheckout);
  const action = useAsyncAction(failure);
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState("");
  const keys = useRef<Record<string, string>>({});
  // An abandoned or finished Checkout cannot be reopened by its key: the next one is new. Each
  // Checkout that closes starts a new generation, and the keys belong to it.
  const [checkoutState, setCheckoutState] = useState({ open: !!data.checkout, generation: 0 });
  if (checkoutState.open !== !!data.checkout) {
    setCheckoutState({
      open: !!data.checkout,
      generation: checkoutState.generation + (data.checkout ? 0 : 1),
    });
  }
  const canManage = org.role === "owner" || org.role === "admin";
  const refreshCard = useEffectEvent(async (organizationId: typeof org.id) => {
    setMessage("Conferindo o pagamento com o Stripe…");
    await action.run(
      async (current) => {
        try {
          await refresh({ organizationId });
          if (current()) {
            consumeReturn();
            setMessage("");
          }
        } catch {
          if (current())
            setMessage(
              "Não foi possível conferir o pagamento. Use Conferir pagamento para tentar novamente.",
            );
        }
      },
      { name: "refresh" },
    );
  });
  const returned = useRef(false);
  // The return from Stripe proves nothing: it only asks the server to read Stripe again. It stays in
  // the address until Stripe answers, so a reload or a new connection meanwhile asks again.
  useEffect(() => {
    const back = new URLSearchParams(window.location.search).get("cobranca");
    // Only the two addresses the server gives Stripe; anything else is not a return.
    if ((back !== "retorno" && back !== "cancelado") || returned.current || !data.card) return;
    returned.current = true;
    if (back === "cancelado") {
      consumeReturn();
      return setMessage(
        `${leftCheckout} A situação registrada está abaixo; use “Conferir pagamento” para consultar o Stripe.`,
      );
    }
    if (canManage) void refreshCard(org.id);
  }, [data.card, canManage, org.id]);

  const { live, renewing, owed, due, current, renewal, unconfirmed, restores } = cardState(data);
  // What Stripe charges, which is the plan asked for only once Stripe shows its price.
  const charged = unconfirmed ?? renewal;
  // A plan row of "Escolha seu plano" asked for its action: it opens here, if still offered.
  const [asked, setAsked] = useState(request);
  if (asked !== request) {
    setAsked(request);
    const offer = request && cardAction(data, request.tier, request.cycle);
    // The row read billing on its own: what changed since, or a request still running here, is
    // said instead of opening nothing.
    if (offer && !offer.held && canManage && !action.busy) setPending(offer.pending);
    else if (request)
      setMessage("Esta contratação não pode ser aberta agora. Confira as opções em Cobrança.");
  }
  const method = live ? "Cartão, pelo Stripe" : current ? "Sem cobrança recorrente" : "Nenhum";
  const blocked = !canManage || action.busy || !!data.checkout;
  // Resumed beside the Checkout of another subscription, both would charge once it is paid
  // (#1249): the server refuses it (`CHECKOUT_PENDING`) until the Checkout is paid or given up.
  const resumeHeld = !!live && !renewing && data.checkout?.kind === "start";
  // An annual subscription that bought no term: its charge is still being read, or it was
  // blocked for the team. No paid months come from it.
  const termless = !!live?.annual && !due && !data.subscriptionTerm && !data.settledWithoutPlan;
  // The plan in force is of this subscription's cycle: the Sandbox, a custom plan or an annual beside
  // a monthly say nothing of the period it charged, which may be held for the team.
  const paidPeriod = !!current && !!data.plan?.annual === !!live?.annual;
  // An annual charge only becomes a term when paid in the first month of its year.
  const owedText = owed
    ? `${price(owed.amountDueCents)} continua em aberto, e o Stripe ainda pode tentar de novo.${
        live?.periodEnd
          ? live.annual
            ? ` Se for paga no primeiro mês do período cobrado, o plano anual vale até ${formatBrasiliaInstant(live.periodEnd)}, salvo se o pagamento ficar em análise.`
            : ` Se for paga antes de ${formatBrasiliaInstant(live.periodEnd)}, o plano vale até essa data, salvo se o pagamento ficar em análise.`
          : ""
      }`
    : null;
  const dueText = due
    ? `${price(due.amountDueCents)} pelo período que acabou de começar: o Stripe ainda vai fazê-la.${
        live?.periodEnd
          ? ` Paga, o plano vale até ${formatBrasiliaInstant(live.periodEnd)}, salvo se o pagamento ficar em análise.`
          : ""
      }`
    : null;
  /** The period Stripe is about to charge for the subscription before the one shown (#1415). */
  const pendingMonth =
    data.account?.pendingRenewal && !data.account.pendingRenewal.current
      ? data.account.pendingRenewal
      : null;
  const openInvoice = data.account?.openInvoice ?? null;
  const refusedName = refusedRenewal(openInvoice);
  // Paying it would buy nothing, so no link to pay is given (#1414).
  const replacedInvoice = openInvoice?.replaced ? openInvoice : null;
  const voidedCents = data.account?.voidedRenewalCents ?? null;
  const help = (cycle: "monthly" | "annual") =>
    data.catalog && (cycle === "monthly" ? !live : data.annualEnabled && !live?.annual)
      ? unpaidRenewalHelp(data, cycle)
      : null;
  const signingHelp = help("monthly") ?? help("annual");
  /** What Stripe may still charge for the subscription before the one shown. */
  const earlierCharge = pendingMonth
    ? `${price(pendingMonth.amountDueCents)} do período que tinha começado na assinatura anterior`
    : openInvoice && refusedName && !owed && (replacedInvoice || termless)
      ? `${price(openInvoice.amountDueCents)} da ${refusedName} da assinatura anterior`
      : null;
  const nextCharge = owed
    ? `${price(owed.amountDueCents)} em aberto: a cobrança foi recusada, e o Stripe ainda pode tentar de novo.${renewing ? "" : " Depois dela, nenhuma: a renovação está cancelada."}`
    : due
      ? `${price(due.amountDueCents)} pelo período que acabou de começar: o Stripe ainda vai cobrar.${renewing ? "" : " Depois dela, nenhuma: a renovação está cancelada."}`
      : termless
        ? "Nenhuma enquanto a cobrança anual está em confirmação ou em análise pela equipe: ela não concedeu um plano anual."
        : renewing && live?.periodEnd && charged
          ? live.annual
            ? `${price(annual[charged])} em ${formatBrasiliaInstant(live.periodEnd)} (${tierNames[charged]} anual, 12 meses)`
            : `${price(monthly[charged])} em ${formatBrasiliaInstant(live.periodEnd)} (${tierNames[charged]})`
          : live?.cancelAtPeriodEnd && live.periodEnd && paidPeriod
            ? `Nenhuma. O plano termina em ${formatBrasiliaInstant(live.periodEnd)}`
            : "Nenhuma";
  /** What the subscription does, as the badge and "Próxima cobrança" say it (#1403). */
  const description = !live
    ? billingPurpose
    : termless && !owed && renewing
      ? "Cartão com a cobrança anual em confirmação ou em análise pela equipe."
      : `Cartão ${
          renewing
            ? `com renovação automática todo ${live.annual ? "ano" : "mês"}, no dia e horário da contratação`
            : "sem renovação automática: a renovação está cancelada"
        }.${live.status === "active" ? "" : " Há um pagamento pendente."}`;
  const shown =
    message !== renewalCancelled
      ? message
      : owedText
        ? `${message} A cobrança recusada de ${owedText}`
        : dueText
          ? `${message} Isso não evita a cobrança de ${dueText}`
          : !live
            ? // Stripe ended it meanwhile, by giving up the charge or at the end of the period.
              message
            : termless
              ? `${message} A assinatura anual não cobra de novo.`
              : paidPeriod
                ? `${message} O período pago continua até o fim.`
                : // Paid and held for the team: no period came from it.
                  message;
  /**
   * The monthly in force that a card annual of `tier` replaces at once, without discount: a
   * catalog monthly, not a term's, of the same tier or below (ADR 0012, one paid plan at a time).
   */
  const replaces = (tier: PaidTier) =>
    !!current && !data.plan?.annual && monthly[current] <= monthly[tier];
  const restoring =
    pending?.kind === "renewal" &&
    pending.change !== "cancel" &&
    pending.change !== "resume" &&
    restores(pending.change)
      ? pending.change
      : null;

  /** An action straight from its button: what an earlier one answered leaves with the new wait. */
  function start<T>(name: "portal" | "refresh", work: () => Promise<T>, done: (result: T) => void) {
    setMessage("");
    void action.run(work, { name, done });
  }
  async function confirm() {
    if (!pending) return "";
    if (pending.kind === "abandon") {
      const { checkoutId } = pending;
      return action.run(() => abandon({ organizationId: org.id, checkoutId }), {
        quiet: true,
        done: ({ outcome }) => setMessage(abandonOutcomes[outcome]),
      });
    }
    if (pending.kind === "renewal") {
      const change = pending.change;
      return action.run(() => changeRenewal({ organizationId: org.id, change }), {
        quiet: true,
        done: () =>
          setMessage(
            change === "cancel"
              ? renewalCancelled
              : change === "resume"
                ? "Renovação retomada."
                : `Mudança da renovação para ${tierNames[change]} registrada. O mês pago não muda.`,
          ),
      });
    }
    const { tier, cycle } = pending;
    // Same key after an uncertain answer, so the server returns the same Checkout.
    const key = (keys.current[`${checkoutState.generation}:${tier}:${cycle}`] ??=
      crypto.randomUUID());
    if (cycle === "annual" && !data.annualEnabled)
      return failure(new ConvexError({ code: "ANNUAL_DISABLED" }));
    const intention = { organizationId: org.id, tier, key };
    return action.run(() => checkout(cycle === "annual" ? { ...intention, cycle } : intention), {
      quiet: true,
      done: ({ url }) => window.location.assign(url),
    });
  }

  if (!data.card)
    return (
      <Card title="Cobrança" description={billingPurpose}>
        {/* Without the card configured, nothing tells whether a subscription still charges. */}
        <DescriptionList
          items={[
            {
              term: "Plano e período",
              value: data.plan ? planUntil(data.plan) : "Sem plano em vigor",
            },
          ]}
        />
        {/* With the catalog off, its own notice says that nothing can be bought (#761). */}
        {data.catalog ? cardUnavailable : null}
      </Card>
    );
  return (
    <Card
      title="Cobrança"
      description={description}
      actions={
        live ? (
          <StatusBadge tone={live.status === "active" ? "success" : "warning"}>
            {live.status === "active"
              ? live.cancelAtPeriodEnd
                ? "Renovação cancelada"
                : "Assinatura ativa"
              : "Pagamento pendente"}
          </StatusBadge>
        ) : null
      }
    >
      {shown ? (
        <Callout role="status" tone="info">
          {shown}
        </Callout>
      ) : null}
      <DescriptionList
        items={[
          { term: "Forma de pagamento", value: method },
          {
            term: "Plano e período",
            value: data.plan ? planUntil(data.plan) : "Sem plano em vigor",
          },
          {
            term: "Próxima cobrança",
            value: earlierCharge
              ? `${earlierCharge}: o Stripe ainda pode cobrar. Depois dela: ${nextCharge.replace(/^Nenhuma/, "nenhuma")}`
              : nextCharge,
          },
          ...(voidedCents !== null
            ? [
                {
                  term: "Cobrança anulada",
                  value: `${price(voidedCents)} da assinatura anterior. O Stripe confirmou a anulação, e ela não será cobrada.`,
                },
              ]
            : []),
          {
            term: "Última conferência com o Stripe",
            value: data.account?.syncedAt
              ? formatBrasiliaInstant(data.account.syncedAt)
              : "Ainda não conferido",
          },
        ]}
      />
      {replacedInvoice ? (
        <Callout tone="warning" title="Cobrança recusada em anulação">
          A assinatura atual substituiu a {refusedName} de {price(replacedInvoice.amountDueCents)}.
          O Stripe ainda não confirmou a anulação dessa fatura: não a pague. Se ele a cobrar antes
          disso, o pagamento fica em análise pela equipe. Use “Conferir pagamento” para ver a
          situação.
        </Callout>
      ) : openInvoice ? (
        <Callout
          tone="warning"
          title="Pagamento recusado"
          actions={
            openInvoice.url ? (
              <a className="ui-link" href={openInvoice.url} target="_blank" rel="noreferrer">
                Pagar fatura no Stripe
              </a>
            ) : null
          }
        >
          A cobrança de {price(openInvoice.amountDueCents)} não foi aprovada. Sem carência: o plano
          vence no fim do mês pago. Um pagamento feito depois do fim do período cobrado, ou do
          primeiro mês dele no plano anual, fica em análise e não reativa o plano: nesse caso, antes
          de pagar, fale com o suporte em <SupportLink />.
          {data.paymentHeld
            ? " Já há outro pagamento em análise: fale com o suporte antes de pagar esta fatura."
            : null}
          {signingHelp && !data.paymentHeld ? <p>{signingHelp}</p> : null}
        </Callout>
      ) : null}
      {pendingMonth ? (
        <Callout
          tone="warning"
          title={pendingMonth.replaced ? "Cobrança em cancelamento" : "Cobrança ainda por fazer"}
        >
          {pendingMonth.replaced
            ? `A assinatura atual substituiu a cobrança de ${price(pendingMonth.amountDueCents)} do período que tinha começado na assinatura anterior. O Stripe ainda não confirmou o cancelamento: se ele a cobrar antes disso, o pagamento fica em análise pela equipe. Use “Conferir pagamento” para ver a situação.`
            : `O Stripe ainda pode cobrar ${price(pendingMonth.amountDueCents)} do período que tinha começado na assinatura anterior.`}
        </Callout>
      ) : null}
      {unconfirmed && renewal && !action.busy ? (
        <Callout tone="warning" title="Mudança da renovação sem confirmação">
          O Stripe ainda não confirmou a mudança para {tierNames[renewal]}, por{" "}
          {price((live?.annual ? annual : monthly)[renewal])}. Até lá, a renovação continua como{" "}
          {tierNames[unconfirmed]}. Use “Conferir pagamento” para conferir de novo.
        </Callout>
      ) : null}
      {data.account?.syncError ? (
        <Callout tone="warning">
          Há mais de uma assinatura ativa no Stripe, e cada uma cobra na própria renovação. Fale com
          o suporte em <SupportLink /> para encerrar a que sobra.
        </Callout>
      ) : null}
      {data.reviews.length ? (
        <Callout tone="info" title="Em análise pela equipe">
          <ul>
            {data.reviews.map((item) => (
              <li key={`${item.source}:${item.createdAt}:${item.code}`}>
                {reviewName(item)}
                {item.amountCents !== null ? `, ${price(item.amountCents)}` : ""}
              </li>
            ))}
          </ul>
          O plano não muda por conta própria. Reembolsos são decididos pela equipe.
          {data.paymentHeld ? (
            <>
              {" "}
              Já recebemos um pagamento que ainda não virou plano. Até a análise dele terminar, não
              é possível assinar nem mudar para um plano maior pelo cartão, para você não pagar duas
              vezes. A contratação volta a esta página assim que a equipe concluir. Para acompanhar,
              fale com o suporte em <SupportLink />.
            </>
          ) : null}
        </Callout>
      ) : null}
      {data.checkout ? (
        <Callout
          tone="info"
          title="Pagamento por cartão em andamento"
          actions={
            canManage ? (
              <>
                {data.checkout.url && !data.paymentHeld ? (
                  <a className={buttonClass({ variant: "primary" })} href={data.checkout.url}>
                    Continuar no Stripe
                  </a>
                ) : null}
                <Button
                  disabled={action.busy}
                  onClick={() => setPending({ kind: "abandon", checkoutId: data.checkout!.id })}
                >
                  Desistir
                </Button>
              </>
            ) : null
          }
        >
          {data.checkout.cycle === "annual" && data.checkout.kind === "upgrade"
            ? `${price(data.checkout.grantCents)} agora, pela mudança para o ${tierNames[data.checkout.tier]} anual até o fim do plano anual`
            : data.checkout.cycle === "annual"
              ? `${tierNames[data.checkout.tier]} anual: ${price(data.checkout.grantCents)} agora, por 12 meses a partir do pagamento, com renovação anual no mesmo dia e horário`
              : `${tierNames[data.checkout.tier]}: ${price(data.checkout.grantCents)} agora${
                  data.checkout.kind === "start"
                    ? `, depois ${price(monthly[data.checkout.tier])} por mês, no dia e horário do pagamento`
                    : " pela diferença do mês do plano"
                }`}
          . O link vale até {formatBrasiliaInstant(data.checkout.expiresAt)}.
        </Callout>
      ) : null}
      {canManage && renewing && data.settledWithoutPlan ? (
        <p className="gestao-help">
          A assinatura atual ainda renova, mas não há plano em vigor por ela. Para contratar de
          novo, use antes “Cancelar renovação”.
        </p>
      ) : canManage && data.annualEnabled && renewing && !live?.annual ? (
        <p className="gestao-help">
          Para assinar o anual no cartão, use “Cancelar renovação” antes. O anual do mesmo plano ou
          de um maior é cobrado e começa no pagamento, e substitui o mês pago sem desconto dos dias
          restantes. Um anual menor que o plano mensal em vigor espera o fim dele.
        </p>
      ) : null}
      {canManage && data.annualEnabled && !live?.annual && data.annualBlocked ? (
        <p className="gestao-help">
          Há um plano anual em vigor ou agendado. Um novo anual no cartão só pode ser assinado
          depois que ele terminar.
        </p>
      ) : null}
      {canManage && resumeHeld ? (
        <p className="gestao-help">
          Para retomar a renovação da assinatura atual, use antes “Desistir” no pagamento por cartão
          em andamento.
        </p>
      ) : null}
      {!canManage ? null : (
        <div className="ui-stack">
          <div className="ui-actions">
            {(["monthly", "annual"] as const).flatMap((cycle) =>
              tiers.map((tier) => {
                const offer = cardAction(data, tier, cycle);
                if (!offer) return null;
                const { pending: intention } = offer;
                return (
                  <Button
                    key={`${tier}-${cycle}`}
                    variant={
                      !live && cycle === "monthly" && tier === "intermediate"
                        ? "primary"
                        : "secondary"
                    }
                    disabled={blocked || !!offer.held}
                    onClick={() => setPending(intention)}
                  >
                    {offer.label}
                  </Button>
                );
              }),
            )}
            {live ? (
              <Button
                disabled={action.busy || resumeHeld}
                onClick={() =>
                  setPending({ kind: "renewal", change: renewing ? "cancel" : "resume" })
                }
              >
                {renewing ? "Cancelar renovação" : "Retomar renovação"}
              </Button>
            ) : null}
            {data.account ? (
              <Button
                disabled={action.busy}
                loading={action.running === "portal"}
                loadingLabel="Abrindo o Stripe…"
                onClick={() =>
                  start(
                    "portal",
                    () => portal({ organizationId: org.id }),
                    ({ url }) => window.location.assign(url),
                  )
                }
              >
                Cartão e faturas
              </Button>
            ) : null}
            {data.account ? (
              <Button
                disabled={action.busy}
                loading={action.running === "refresh"}
                loadingLabel="Conferindo…"
                onClick={() =>
                  start(
                    "refresh",
                    () => refresh({ organizationId: org.id }),
                    () => {
                      consumeReturn();
                      setMessage("Situação conferida com o Stripe.");
                    },
                  )
                }
              >
                Conferir pagamento
              </Button>
            ) : null}
          </div>
          <ActionFailure failure={action.error}>
            <Callout tone="warning">{action.error}</Callout>
          </ActionFailure>
        </div>
      )}
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={
          pending?.kind === "checkout" && pending.cycle === "annual"
            ? `Assinar ${tierNames[pending.tier]} anual no cartão?`
            : pending?.kind === "checkout"
              ? live
                ? `Mudar para ${tierNames[pending.tier]}?`
                : `Assinar ${tierNames[pending.tier]} no cartão?`
              : pending?.kind === "abandon"
                ? "Desistir do pagamento por cartão?"
                : pending?.kind === "renewal" && pending.change === "cancel"
                  ? "Cancelar a renovação?"
                  : pending?.kind === "renewal" && pending.change === "resume"
                    ? "Retomar a renovação?"
                    : `Renovar como ${pending?.kind === "renewal" ? tierNames[pending.change] : ""}?`
        }
        description={
          pending?.kind === "checkout" && pending.cycle === "annual"
            ? `Você será levado ao Stripe. ${price(annual[pending.tier])} são cobrados no pagamento, e os 12 meses vão até o mesmo dia e horário do ano seguinte.${replaces(pending.tier) ? ` O ${tierNames[current!]} mensal em vigor é substituído na hora, sem desconto dos dias restantes.` : ""} Depois, a renovação é anual, nesse dia e horário.${help("annual") ? ` ${help("annual")}` : ""}`
            : pending?.kind === "checkout"
              ? live
                ? `Você será levado ao Stripe para pagar a diferença integral do mês do plano${data.plan?.endsAt ? `, que termina em ${formatBrasiliaInstant(data.plan.endsAt)}` : ""}. O plano muda quando o Stripe confirmar o pagamento, até essa mesma data, e a renovação passa a ser pelo novo plano.`
                : `Você será levado ao Stripe. ${price(monthly[pending.tier])} são cobrados no pagamento, integrais e sem pró-rata, e o mês vai até o mesmo dia e horário do mês seguinte. Depois, ${price(monthly[pending.tier])} por mês, cobrados nesse dia e horário.${help("monthly") ? ` ${help("monthly")}` : ""}`
              : pending?.kind === "abandon"
                ? "O link de pagamento deixa de valer. Se o pagamento já tiver sido feito, ele continua valendo."
                : pending?.kind === "renewal" && pending.change === "cancel"
                  ? owedText
                    ? `Sem multa, mas cancelar não anula a cobrança recusada: ${owedText}${live?.annual ? "" : " Não há reembolso proporcional."}`
                    : dueText
                      ? `Sem multa, mas cancelar agora não evita a cobrança de ${dueText}${live?.annual ? "" : " Não há reembolso proporcional."}`
                      : live?.annual && !data.settledWithoutPlan
                        ? termless
                          ? "Sem multa. Esta assinatura anual não concedeu um plano anual: a cobrança está em confirmação ou em análise pela equipe, que decide o reembolso. A assinatura deixa de renovar. Os documentos continuam guardados."
                          : "Sem multa. Os meses pagos do plano anual continuam até o fim, sem reembolso. Para rescindir com reembolso, fale com o suporte. Os documentos continuam guardados."
                        : `Sem multa. ${paidPeriod ? "O período pago continua até o fim, sem reembolso proporcional." : "A assinatura deixa de renovar."} Os documentos continuam guardados.`
                  : pending?.kind === "renewal" && pending.change === "resume"
                    ? `${
                        live?.annual
                          ? "A assinatura volta a renovar pelo anual no fim do período."
                          : "A assinatura volta a renovar todo mês, no dia e horário da contratação."
                      }${owedText ? ` A cobrança recusada de ${owedText}` : ""}`
                    : restoring
                      ? `Desfaz a troca agendada: a próxima renovação volta a ser como ${tierNames[restoring]}, por ${price(monthly[restoring])}. Nada é cobrado agora, e o mês pago não muda.`
                      : "Vale a partir da próxima renovação, se o uso atual couber no plano. O mês pago não muda."
        }
        confirmLabel={pending?.kind === "checkout" ? "Ir para o Stripe" : "Confirmar"}
        busyLabel={
          pending?.kind === "checkout"
            ? "Abrindo o Stripe…"
            : pending?.kind === "abandon"
              ? "Desistindo…"
              : pending?.kind === "renewal" && pending.change === "cancel"
                ? "Cancelando a renovação…"
                : pending?.kind === "renewal" && pending.change === "resume"
                  ? "Retomando a renovação…"
                  : "Agendando a renovação…"
        }
        tone={
          pending?.kind === "abandon" ||
          (pending?.kind === "renewal" && pending.change === "cancel")
            ? "danger"
            : "primary"
        }
        onConfirm={confirm}
        confirmDisabled={!canManage}
      />
    </Card>
  );
}
