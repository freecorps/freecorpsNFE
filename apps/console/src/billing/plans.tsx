import { messageForError } from "../lib/errors";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { useAction, useMutation } from "convex/react";
import { useNow, useServerClock, useSettled } from "../lib/product-components";
import { plansOverviewArgs, usageAsOf } from "../lib/page-queries";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import { ConvexError } from "convex/values";
import type { Organization } from "../organizations/organizations";
import { useQuery } from "../lib/convex-query";
import { useAsyncAction } from "../lib/async-action";
import { ErrorBoundary } from "../lib/route-errors";
import { formatBRL, formatInteger, formatBrasiliaInstant, formatBytes } from "../lib/format";
import { capacityNames, usageNames } from "./usage-names";
import { Button } from "../ui/button";
import { RadioCard } from "../ui/choice";
import { DataTable } from "../ui/data-table";
import { ConfirmDialog } from "../ui/dialog";
import { Icon } from "../ui/icons";
import { Callout, Card, DescriptionList, StatusBadge } from "../ui/layout";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "../lib/support";

/** The help channel, named and one click away (#760). */
export function SupportLink() {
  return (
    <a className="ui-link" href={SUPPORT_MAILTO}>
      {SUPPORT_EMAIL}
    </a>
  );
}

type Cycle = "monthly" | "annual";
const plansApi = api.plans;
export type PlansOverview = FunctionReturnType<typeof plansApi.overview>;
type Offer = PlansOverview["offers"][number];
type Term = PlansOverview["terms"][number];
type Upgrade = Term["upgrades"][number];
export const tierNames: Record<string, string> = {
  free: "Sandbox",
  essential: "Essencial",
  intermediate: "Intermediário",
  large: "Grande",
  custom: "Personalizado",
};
/** Convert integer cents without calculating currency with floating point. */
export function price(cents: number) {
  const digits = String(cents).padStart(3, "0");
  return formatBRL(`${digits.slice(0, -2)}.${digits.slice(-2)}`);
}
/** The tier a term has in its last month, the one it renews at. */
const lastTier = (term: Term) => term.segments.at(-1)?.tier ?? term.tier;
const monthsLeft = (months: number) =>
  months === 1 ? "pelo último mês" : `pelos ${months} meses restantes`;
type UpgradeOffer = Term["upgrades"][number];
/** The line under the upgrade buttons; the months are said once only when every offer shares them. */
function upgradeHelp(offers: UpgradeOffer[], closed: (item: UpgradeOffer) => boolean) {
  const open = offers.filter((item) => !closed(item));
  if (open.length === 0) return "Pelo cartão, a mudança fecha nas últimas 72 horas do plano anual.";
  const shared = open.every((item) => item.months === open[0]?.months)
    ? open[0]?.months
    : undefined;
  const list = open
    .map(
      (item) =>
        `${tierNames[item.tier]} por ${price(item.amountCents)}${shared === undefined ? ` ${monthsLeft(item.months)}` : ""}`,
    )
    .join(" ou ");
  return `${list}${shared === undefined ? "" : `, ${monthsLeft(shared)}`}, com o mês corrente inteiro. O fim do plano anual não muda.`;
}
/** Beside each contract that waits for the payment under review; Cobrança says the rest (#1333). */
export const paymentHeldHelp =
  "Disponível quando terminar a análise do pagamento já recebido, em Cobrança.";
/**
 * Annual codes (ADR 0010, decision 9), and the payment held for the team, shared with the billing
 * card. `SUBSCRIPTION_RENEWING` names the console's button for "Não renovar".
 */
export const annualMessages: Record<string, string> = {
  ANNUAL_DISABLED: "O plano anual não está à venda no momento. Nada foi registrado.",
  ANNUAL_TERM_ACTIVE:
    "Esta organização tem um plano anual em vigor ou agendado que coincide com esta contratação.",
  ANNUAL_TERM_REQUIRED:
    "Não há plano anual em vigor agora para mudar de plano. Confira a situação atual.",
  ANNUAL_TERM_SCHEDULED:
    "Há um plano anual agendado, ainda não começado ou já pago como renovação. A mudança de plano abre depois que ele começar.",
  ANNUAL_TERM_RESCINDED:
    "O plano anual desta assinatura foi rescindido pelo suporte. A renovação não pode ser retomada.",
  PAYMENT_UNDER_REVIEW:
    "Um pagamento desta organização já foi recebido e está em análise pela equipe. Nada foi cobrado por esta tentativa. A contratação volta quando a análise terminar; para acompanhar, fale com o suporte.",
  SUBSCRIPTION_RENEWING:
    "O cartão ainda renova a assinatura atual. Use “Cancelar renovação” antes de assinar o anual no cartão; ele é cobrado e começa no pagamento, e substitui o período já pago sem desconto.",
};
/**
 * A refused sale waits for the plan in force (ADR 0012, one paid plan at a time): the server
 * sends the instant it becomes available, which the message ends with.
 */
const availableFrom = (availableAt: unknown) =>
  typeof availableAt === "number"
    ? ` Disponível a partir de ${formatBrasiliaInstant(availableAt)}.`
    : "";
/** The code of a refusal and the date it ends with, shared with the billing card. */
export function refusalOf(error: unknown) {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  const code = data && typeof data === "object" && "code" in data ? data.code : null;
  const availableAt =
    data && typeof data === "object" && "availableAt" in data ? data.availableAt : null;
  return { code: typeof code === "string" ? code : null, availability: availableFrom(availableAt) };
}
function failure(error: unknown) {
  const { code, availability } = refusalOf(error);
  return code && Object.hasOwn(planMessages, code)
    ? planMessages[code] + availability
    : messageForError(
        error,
        {},
        "Não foi possível concluir. Confira a situação do plano e tente novamente.",
      );
}
const planMessages: Record<string, string> = {
  ...annualMessages,
  ACCESS_DENIED:
    "Seu acesso mudou. Apenas o proprietário e administradores podem contratar planos.",
  UNAUTHENTICATED: "Sua sessão terminou. Entre novamente para continuar.",
  RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
  PLANS_DISABLED: "A contratação de planos está indisponível no momento.",
  PLAN_UNAVAILABLE: "Este plano está indisponível. Confira as opções atualizadas.",
  FREE_PLAN_UNAVAILABLE:
    "O plano Sandbox não está disponível para esta organização. Confira o plano atual.",
  PLAN_REQUEST_UNAVAILABLE:
    "Esta contratação mudou ou não está mais disponível. Confira a situação atual.",
  ORGANIZATION_CLOSED: "Esta organização foi encerrada. Não é possível contratar um plano.",
  ORGANIZATION_ARCHIVED:
    "Organização em arquivo econômico. Consulte a Freecorps sobre a recuperação dos dados.",
  CAPACITY_INVENTORY_REQUIRED:
    "O inventário de capacidade está pendente. Solicite a conferência à Freecorps.",
  QUOTA_EXCEEDED: "O uso atual não cabe neste plano. Nada foi alterado.",
  // The upgrade of an annual term opens a Stripe Checkout from here.
  BILLING_DISABLED: "O pagamento por cartão está indisponível no momento.",
  BILLING_UNAVAILABLE:
    "O Stripe não respondeu. Nada foi cobrado por esta tentativa; tente novamente em instantes.",
  CHECKOUT_PENDING:
    "Já existe um pagamento por cartão em andamento. Conclua-o no Stripe ou use “Desistir”, em Cobrança, antes de tentar de novo.",
  CHECKOUT_UNCONFIRMED:
    "O link de pagamento anterior não está mais disponível aqui, mas o Stripe ainda não confirmou se ele foi pago. Nada foi cobrado por esta tentativa; tente novamente mais tarde.",
  SUBSCRIPTION_REQUIRED:
    "A assinatura anual por cartão deste plano não está mais ativa. Confira a cobrança.",
  PERIOD_CLOSING:
    "Pelo cartão, a mudança fecha 45 minutos antes do fim de cada mês do plano anual e nas últimas 72 horas do plano anual.",
};

/**
 * The card action of a paid plan row, which Cobrança owns and the Usage page provides (#759);
 * without it, the row points to Cobrança.
 */
export const PlanCardContext = createContext<((tier: string, cycle: Cycle) => ReactNode) | null>(
  null,
);
export function Plans({ org, contextKey }: { org: Organization; contextKey: string }) {
  const scope = `${org.id}:${contextKey}:${org.role}`;
  return (
    <ErrorBoundary
      key={scope}
      fallback={(error, reset) => (
        <Callout
          tone="warning"
          title="Não foi possível carregar os planos"
          actions={<Button onClick={reset}>Tentar novamente</Button>}
        >
          {failure(error)}
        </Callout>
      )}
    >
      <PlansQuery org={org} contextKey={contextKey} />
    </ErrorBoundary>
  );
}
function PlansQuery({ org, contextKey }: { org: Organization; contextKey: string }) {
  // The server's query never reads the clock (#45): the page passes the hour, as the route's
  // loader asks, and then the instant the answer says it changes (#567).
  const [asOf, follow] = useServerClock(usageAsOf);
  const data = useSettled(
    useQuery(plansApi.overview, plansOverviewArgs({ org, contextKey }, asOf)),
    org.id,
  );
  follow(data?.changesAt);
  if (data === undefined)
    return (
      <p className="gestao-help" aria-busy="true">
        Carregando planos…
      </p>
    );
  // The one notice of the section while nothing can be bought (#761): Cobrança says nothing
  // more. Off, the catalog refuses no operation to an organization without any plan row
  // (`requireActivePlan`); a row out of its period is refused, so only the row's absence says so.
  if (!data.enabled)
    return (
      <Callout title="Contratação de planos indisponível">
        {data.subscription
          ? "Por enquanto, não é possível assinar nem mudar de plano por aqui."
          : "Enquanto isso, a organização pode operar no ambiente Sandbox sem plano, com o consumo medido, para integrar e testar."}{" "}
        Volte a esta página mais tarde ou fale com o suporte em <SupportLink />.
      </Callout>
    );
  return <PlanCatalog org={org} data={data} />;
}
function PlanCatalog({ org, data }: { org: Organization; data: PlansOverview }) {
  const cardAction = useContext(PlanCardContext);
  const claimFree = useMutation(plansApi.claimFree);
  const checkout = useAction(api.billing.checkout);
  const action = useAsyncAction(failure);
  const [selection, setSelection] = useState<
    { kind: "free" } | { kind: "upgrade"; tier: Upgrade["tier"] } | null
  >(null);
  const [cycle, setCycle] = useState<Cycle>("monthly");
  const [message, setMessage] = useState("");
  // Keep the same intention after an uncertain response, including closing and reopening.
  const keys = useRef<Record<string, string>>({});
  // An abandoned or finished card Checkout cannot be reopened by its key: the next upgrade is a
  // new intention. Each Checkout that closes starts a new generation, and the keys belong to it.
  const [checkoutState, setCheckoutState] = useState({ open: !!data.checkout, generation: 0 });
  if (checkoutState.open !== !!data.checkout) {
    setCheckoutState({
      open: !!data.checkout,
      generation: checkoutState.generation + (data.checkout ? 0 : 1),
    });
  }
  const canManage = org.role === "owner" || org.role === "admin";
  const activeTier = data.subscription?.tier;
  const archived = data.archive && !["notice", "hot"].includes(data.archive.state);
  const blocked = !canManage || action.busy || !!archived;
  // The annual is shown only while the server sells it; switched off, the monthly comes back.
  const annualView = data.annualEnabled && cycle === "annual";
  const upgradable = data.terms.find((term) => term.upgrades.length > 0);
  // The upgrade chosen, as the server still offers it: gone, the dialog says so.
  const chosen =
    selection?.kind === "upgrade"
      ? upgradable?.upgrades.find((item) => item.tier === selection.tier)
      : undefined;
  // Each upgrade carries its own window and months: nothing assumes they match.
  // The page's clock moves as each window closes, so a window that closes with the page open
  // turns its button off, and the dialog's confirmation with it.
  const now = useNow(data.terms.flatMap((term) => term.upgrades.map((item) => item.closesAt)));
  const closed = (item: { closesAt: number }) => now >= item.closesAt;
  const chosenClosed = !!chosen && closed(chosen);
  async function confirm() {
    if (!canManage) return failure(new ConvexError({ code: "ACCESS_DENIED" }));
    setMessage("");
    if (selection?.kind === "free" && data.availability.canClaimFree) {
      return action.run(() => claimFree({ organizationId: org.id }), {
        quiet: true,
        done: () =>
          setMessage("Plano Sandbox ativado. Para operar em Produção, assine um plano pago."),
      });
    }
    if (upgradable && chosen) {
      const month = new Date().toISOString().slice(0, 7);
      const tier = chosen.tier;
      const key = (keys.current[
        `${checkoutState.generation}:upgrade:${upgradable.id}:${tier}:${month}`
      ] ??= crypto.randomUUID());
      return action.run(
        () => checkout({ organizationId: org.id, tier, key, cycle: "annual", start: "upgrade" }),
        { quiet: true, done: ({ url }) => window.location.assign(url) },
      );
    }
    return "A disponibilidade mudou. Feche esta confirmação e confira os planos atualizados.";
  }
  const annualPrice = (item: Offer) => (annualView ? item.annualCents : undefined);
  return (
    <>
      {data.archive && data.archive.state !== "hot" ? (
        <Callout
          tone="warning"
          title={archived ? "Organização em arquivo econômico" : "Arquivamento programado"}
        >
          {archived ? (
            <>
              O acesso operacional está bloqueado. Para recuperar os dados, escreva para{" "}
              <SupportLink />.
            </>
          ) : (
            <>
              Arquivamento previsto a partir de {formatBrasiliaInstant(data.archive.eligibleAt)}.
              Para manter a operação ativa, escreva para <SupportLink />.
            </>
          )}
        </Callout>
      ) : null}
      {data.stock ? (
        <Card
          title="Estoque e transferências"
          description="O estoque soma Sandbox e Produção. Os limites mensais de transferência renovam a cada mês do plano, com as cotas de uso."
        >
          {!data.stock.ready ? (
            <p>Inventário pendente. Novas entradas aguardam conferência.</p>
          ) : null}
          <DescriptionList
            items={[
              {
                term: "Arquivos guardados",
                value: formatBytes(
                  (data.stock.totals.filesBytes?.committed ?? 0) +
                    (data.stock.totals.filesBytes?.reserved ?? 0),
                ),
              },
              {
                term: "Dados dos documentos",
                value: formatBytes(
                  (data.stock.totals.databaseBytes?.committed ?? 0) +
                    (data.stock.totals.databaseBytes?.reserved ?? 0),
                ),
              },
              {
                term: "Downloads no mês",
                value: formatBytes(data.stock.totals.downloadsBytes?.committed ?? 0),
              },
              {
                term: "Volume exportado no mês",
                value: formatBytes(data.stock.totals.exportsBytes?.committed ?? 0),
              },
            ]}
          />
          <p className="gestao-help">
            Os dados dos documentos medem registros fiscais. Não incluem índices e demais dados
            internos da plataforma. Reservas de operações em andamento estão incluídas no estoque.
          </p>
        </Card>
      ) : null}
      {message ? (
        <Callout role="status" tone="info">
          {message}
        </Callout>
      ) : null}
      {data.terms.map((term) => (
        <AnnualTerm
          key={term.id}
          term={term}
          actions={
            canManage && term.upgrades.length > 0 ? (
              <>
                {term.upgrades.map((item) => (
                  <Button
                    key={item.tier}
                    disabled={blocked || data.paymentHeld || closed(item)}
                    onClick={() => {
                      setMessage("");
                      setSelection({ kind: "upgrade", tier: item.tier });
                    }}
                  >
                    Mudar para {tierNames[item.tier]} anual
                  </Button>
                ))}
                <p className="gestao-help">
                  {data.paymentHeld ? paymentHeldHelp : upgradeHelp(term.upgrades, closed)}
                </p>
              </>
            ) : null
          }
        />
      ))}
      <Card
        title="Escolha seu plano"
        description="Comece sem taxa de configuração. As cotas de uso renovam a cada mês do plano."
        flush
      >
        {!canManage || data.annualEnabled ? (
          <div className="gestao-body">
            {!canManage ? (
              <Callout>
                Apenas o proprietário e administradores podem contratar planos. Você pode consultar
                os planos e limites.
              </Callout>
            ) : null}
            {data.annualEnabled ? (
              <div role="radiogroup" aria-label="Ciclo de pagamento" className="ui-choice-group">
                <RadioCard
                  name="plan-cycle"
                  label="Mensal"
                  help="Pago a cada mês, sem fidelidade."
                  checked={cycle === "monthly"}
                  onChange={() => setCycle("monthly")}
                />
                <RadioCard
                  name="plan-cycle"
                  label="Anual"
                  help="12 meses pelo preço de 10, pagos de uma vez."
                  checked={cycle === "annual"}
                  onChange={() => setCycle("annual")}
                />
              </div>
            ) : null}
          </div>
        ) : null}
        <DataTable<Offer>
          label="Planos e limites"
          rows={data.offers}
          rowKey={(item) => item.tier}
          empty={
            <Callout>
              Nenhum plano disponível para contratação no momento. Escreva para <SupportLink />.
            </Callout>
          }
          columns={[
            {
              key: "name",
              header: "Plano",
              primary: true,
              cell: (item) => (
                <>
                  {item.name}
                  {activeTier === item.tier ? <StatusBadge>Plano atual</StatusBadge> : null}
                </>
              ),
            },
            {
              key: "price",
              header: annualView ? "Preço" : "Mensalidade",
              cell: (item) => {
                const yearly = annualPrice(item);
                if (yearly !== undefined)
                  return (
                    <>
                      {price(yearly)}
                      <p>por 12 meses</p>
                      <p className="gestao-help">
                        Economia de {price(12 * item.monthlyCents - yearly)} sobre 12 mensalidades
                      </p>
                    </>
                  );
                return (
                  <>
                    {price(item.monthlyCents)}
                    {item.tier === "free" ? <p>Só Sandbox, sem vencimento</p> : <p>por mês</p>}
                  </>
                );
              },
            },
            {
              key: "companies",
              header: "Empresas",
              cell: (item) => formatInteger(item.capacity.companies),
            },
            { key: "limits", header: "O que inclui", cell: (item) => <OfferLimits offer={item} /> },
            {
              key: "action",
              header: "Contratação",
              cell: (item) => {
                // The paid tiers are sold by card, in Cobrança, which gives the row its action.
                // Only managers see Cobrança; the others already read who can contract above.
                if (item.tier !== "free")
                  return canManage
                    ? (cardAction?.(item.tier, annualView ? "annual" : "monthly") ?? (
                        <p className="gestao-help">Assine pelo cartão em Cobrança.</p>
                      ))
                    : null;
                // Active, the Sandbox shows its state, not an action that cannot be used (#764).
                if (activeTier === "free") return <StatusBadge tone="success">Ativo</StatusBadge>;
                return (
                  <>
                    <Button
                      variant="primary"
                      disabled={blocked || !data.availability.canClaimFree}
                      onClick={() => {
                        setMessage("");
                        setSelection({ kind: "free" });
                      }}
                    >
                      Ativar Sandbox
                    </Button>
                    {!data.availability.canClaimFree ? (
                      <p className="gestao-help">
                        {data.availability.reason === "OWNER_ONLY" && !archived ? (
                          "O Proprietário ativa o plano Sandbox, se disponível."
                        ) : (
                          <>
                            Sandbox indisponível para esta organização. Consulte o plano atual ou
                            escreva para <SupportLink />.
                          </>
                        )}
                      </p>
                    ) : null}
                  </>
                );
              },
            },
          ]}
        />
      </Card>
      <Card
        title="Personalizado"
        description={
          <>
            Precisa de outras cotas ou de mais empresas? Peça um orçamento por e-mail a{" "}
            <SupportLink />.
          </>
        }
      >
        <p>
          Informe a quantidade de empresas e o volume mensal esperado para receber uma proposta.
        </p>
        <p>
          Consultoria opcional por {formatBRL("180")}/hora, contratada à parte. Você pode configurar
          a organização por conta própria.
        </p>
      </Card>
      <ConfirmDialog
        open={selection !== null}
        onOpenChange={(open) => {
          if (!open) setSelection(null);
        }}
        title={
          selection?.kind === "upgrade"
            ? `Mudar para ${tierNames[selection.tier]} anual?`
            : "Ativar plano Sandbox?"
        }
        description={
          selection?.kind !== "upgrade"
            ? "R$ 0,00, sem vencimento, para 1 empresa, só no Sandbox: a Produção exige um plano pago. As cotas de uso renovam todo mês, às 21:00 do último dia, no horário de Brasília."
            : upgradable && chosen
              ? `${price(chosen.amountCents)} ${monthsLeft(chosen.months)} do plano anual, de ${formatBrasiliaInstant(chosen.from)} a ${formatBrasiliaInstant(upgradable.endsAt)}, com o mês corrente inteiro. ${
                  upgradable.renews
                    ? `A data de renovação continua ${formatBrasiliaInstant(upgradable.endsAt)}, e a renovação passa a ser do ${tierNames[chosen.tier]} anual.`
                    : `O plano anual continua terminando em ${formatBrasiliaInstant(upgradable.endsAt)}, sem renovação.`
                }`
              : "Esta mudança não está mais disponível. Confira o plano anual atualizado."
        }
        confirmLabel={selection?.kind === "upgrade" ? "Ir para o Stripe" : "Confirmar ativação"}
        busyLabel={selection?.kind === "upgrade" ? "Abrindo o Stripe…" : "Ativando…"}
        tone="primary"
        onConfirm={confirm}
        confirmDisabled={
          !canManage ||
          (selection?.kind === "free" && !data.availability.canClaimFree) ||
          (selection?.kind === "upgrade" && (!chosen || chosenClosed))
        }
      >
        {selection?.kind === "upgrade" ? (
          <p>Você será levado ao Stripe. O plano muda quando o Stripe confirmar o pagamento.</p>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
const termTitles: Record<Term["state"], string> = {
  active: "Plano anual em vigor",
  scheduled: "Plano anual agendado",
  rescinded: "Plano anual rescindido",
};
/**
 * One annual term (ADR 0010, decision 9), bought by card: tier and upgrades, payment method, start,
 * end and renewal. Ending it with a refund ("Rescindir") goes through support; there is no button.
 */
function AnnualTerm({ term, actions }: { term: Term; actions: ReactNode }) {
  const rescinded = term.state === "rescinded";
  return (
    <Card
      title={termTitles[term.state]}
      actions={
        term.state === "active" ? (
          <StatusBadge tone="success">Em vigor</StatusBadge>
        ) : term.state === "scheduled" ? (
          <StatusBadge tone={term.blocked ? "warning" : "info"}>
            {term.blocked ? "Início pendente" : "Agendado"}
          </StatusBadge>
        ) : (
          <StatusBadge>Rescindido</StatusBadge>
        )
      }
    >
      <DescriptionList
        items={[
          { term: "Plano", value: `${tierNames[term.tier]} anual` },
          ...(term.segments.length
            ? [
                {
                  term: "Mudança de plano",
                  value: term.segments
                    .map(
                      (segment) =>
                        `${tierNames[segment.tier]} anual a partir de ${formatBrasiliaInstant(segment.fromPeriod)}`,
                    )
                    .join("; "),
                },
              ]
            : []),
          { term: "Forma de pagamento", value: "Cartão, pelo Stripe" },
          { term: "Início", value: formatBrasiliaInstant(term.firstPeriod) },
          rescinded
            ? {
                term: "Acesso até",
                value: formatBrasiliaInstant(term.accessEndsAt ?? term.endsAt),
              }
            : {
                term: term.renews ? "Fim e renovação" : "Fim",
                value: formatBrasiliaInstant(term.endsAt),
              },
        ]}
      />
      {term.state === "scheduled" ? (
        term.blocked ? (
          <Callout tone="warning">
            O pagamento foi recebido, e o início do plano aguarda a equipe da Freecorps. Nada é
            cobrado de novo.
          </Callout>
        ) : (
          <p>O plano atual continua até o início do plano anual.</p>
        )
      ) : null}
      {rescinded ? (
        <p>
          Rescindido pelo suporte. Se houver reembolso, a equipe o devolve pela mesma forma de
          pagamento.
        </p>
      ) : (
        <>
          <p>
            {term.renews
              ? `No cartão, os próximos 12 meses, pelo ${tierNames[lastTier(term)]} anual, são cobrados nessa data. “Cancelar renovação”, em Cobrança, mantém os meses pagos, sem reembolso.`
              : "No cartão, este plano anual não renova: termina nessa data, e os meses pagos continuam até lá."}
          </p>
          <p className="gestao-help">
            Rescindir, com reembolso, é pelo suporte da Freecorps, em <SupportLink />: até 7 dias da
            cobrança, o reembolso é integral; depois, é o total pago menos os meses usados, pelo
            preço mensal cheio.
          </p>
        </>
      )}
      {actions ? <div>{actions}</div> : null}
    </Card>
  );
}
function OfferLimits({ offer }: { offer: Offer }) {
  const { limits, capacity } = offer;
  return (
    <details className="gestao-details gestao-details--plain">
      <summary>
        Ver cotas e capacidade <Icon name="chevronDown" />
      </summary>
      <DescriptionList
        items={[
          // The Sandbox plan keeps Production out (#708); the Essencial limits it by new notes, and
          // imports and captures are their Sandbox quota.
          ...(limits.notes === 0
            ? [
                { term: "Produção", value: "Não inclui" },
                {
                  term: `${usageNames.imports} por mês no Sandbox`,
                  value: formatInteger(limits.imports),
                },
                {
                  term: `${usageNames.captures} por mês no Sandbox`,
                  value: formatInteger(limits.captures),
                },
              ]
            : limits.notes !== undefined
              ? [
                  {
                    term: `${usageNames.notes} em Produção por mês`,
                    value: `${formatInteger(limits.notes)}, somando importação e captura`,
                  },
                  {
                    term: `${usageNames.imports} por mês no Sandbox`,
                    value: formatInteger(limits.imports),
                  },
                  {
                    term: `${usageNames.captures} por mês no Sandbox`,
                    value: formatInteger(limits.captures),
                  },
                ]
              : [
                  { term: `${usageNames.imports} por mês`, value: formatInteger(limits.imports) },
                  { term: `${usageNames.captures} por mês`, value: formatInteger(limits.captures) },
                ]),
          { term: `${usageNames.registry} por mês`, value: formatInteger(limits.registry) },
          { term: `${usageNames.bytes} por mês`, value: formatBytes(limits.bytes) },
          { term: `${usageNames.deliveries} por mês`, value: formatInteger(limits.deliveries) },
          { term: usageNames.concurrency, value: formatInteger(offer.concurrency) },
          { term: capacityNames.filesBytes, value: formatBytes(capacity.filesBytes) },
          { term: capacityNames.databaseBytes, value: formatBytes(capacity.databaseBytes) },
          { term: "Membros", value: formatInteger(capacity.members) },
          { term: "Projetos", value: formatInteger(capacity.projects) },
          {
            term: `${capacityNames.downloadsBytes} por mês`,
            value: formatBytes(capacity.downloadsBytes),
          },
          { term: "Exportações por mês", value: formatInteger(capacity.exportsCount) },
          { term: "Volume exportado por mês", value: formatBytes(capacity.exportsBytes) },
          { term: `${capacityNames.restReads} por mês`, value: formatInteger(capacity.restReads) },
        ]}
      />
    </details>
  );
}
