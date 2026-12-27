import { Fragment, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { organizationCapabilities } from "@freecorps/contracts/organizations";
import { useMutation } from "convex/react";
import { usePaginatedQuery } from "../lib/convex-query";
import { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "../organizations/organizations";
import { nfseCodeText } from "../issuance/nfse-codes";
import { Rejections } from "../issuance/rejections";
import { Feedback } from "../projects/project-sections";
import { useAsyncAction } from "../lib/async-action";
import { countryLabel, formatDateTime, formatDecimal, formatMoney } from "../lib/format";
import { More } from "../lib/load-more";
import { useOpenForm } from "../lib/open-form";
import { scopeSearch } from "../lib/page-queries";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { FormField, Select } from "../ui/form";
import { Callout, Card, EmptyState, SkeletonBlock, StatusBadge, type Tone } from "../ui/layout";
import {
  errorMessages,
  releaseRefusals,
  stripeError,
  type Connection,
  type EventState,
  type StripeEvent,
} from "./stripe-shared";
import { TakerForm } from "./stripe-taker";
import { UsageGuidance, isUsageCode } from "../billing/usage-errors";

// Events received by a connection, with the release of a held charge and the correction or retry
// of a rejected issuance.

const eventTypeLabels: Record<string, string> = {
  "invoice.paid": "Fatura paga",
  "checkout.session.completed": "Checkout concluído",
  "checkout.session.async_payment_succeeded": "Pagamento do checkout confirmado",
  "charge.refunded": "Cobrança reembolsada",
  "charge.dispute.closed": "Disputa encerrada",
  "invoice_payment.paid": "Pagamento da fatura",
};
const eventStates: Record<EventState, [Tone, string]> = {
  queued: ["info", "Na fila"],
  issued: ["info", "Emissão solicitada"],
  pending_data: ["warning", "Pendente de dados"],
  ignored: ["neutral", "Ignorado"],
  failed: ["danger", "Falha"],
  refund: ["info", "Reembolso"],
};
const stateFilters: Array<[EventState | "", string]> = [
  ["", "Todos"],
  ["issued", "Com pedido de emissão"],
  ["pending_data", "Pendentes de dados"],
  ["failed", "Falhas"],
  ["ignored", "Ignorados"],
  ["refund", "Reembolsos"],
];
const issuanceStates: Record<NonNullable<StripeEvent["issuance"]>["state"], [Tone, string]> = {
  processing: ["info", "Em processamento"],
  authorized: ["success", "Autorizada"],
  rejected: ["danger", "Rejeitada"],
  cancelled: ["neutral", "Cancelada"],
};
const refundActions: Record<NonNullable<StripeEvent["refundAction"]>, [Tone, string]> = {
  suggested: ["warning", "Cancelamento sugerido"],
  waiting: ["info", "Cancelamento aguardando a nota"],
  requested: ["info", "Cancelamento pedido"],
  failed: ["danger", "Cancelamento falhou"],
};
type Cancellation = NonNullable<StripeEvent["cancellation"]>;
/** The outcome of the cancellation, read from the NFS-e: it replaces what the row recorded (#1351). */
function cancellationBadge({ state, sent, operation }: Cancellation): [Tone, string] {
  if (state === "registered") return ["success", "Cancelamento confirmado"];
  if (state === "rejected")
    return ["danger", sent ? "Cancelamento rejeitado" : "Cancelamento não enviado"];
  if (stopped(operation))
    return ["warning", sent ? "Cancelamento sem desfecho" : "Cancelamento parado"];
  return sent && operation?.uncertain
    ? ["warning", "Cancelamento em reconciliação"]
    : ["info", "Cancelamento pedido"];
}
/**
 * Nothing moves it until someone does: not a failure either. Only `sent` tells whether the NFS-e
 * may be cancelled: `uncertain` is also set with nothing sent, and cleared by an answer that was
 * not recorded yet.
 */
const stopped = (operation: Cancellation["operation"]) =>
  operation?.state === "paused" || operation?.state === "failed";
/** A value from a newer platform shows as itself instead of breaking the list. */
function badgeOf<K extends string>(map: Record<K, [Tone, string]>, value: string): [Tone, string] {
  return (map as Record<string, [Tone, string]>)[value] ?? ["neutral", value];
}
const eventCodes: Record<string, string> = {
  COMPANY_ARCHIVED:
    "A cobrança chegou com a empresa arquivada. Com a empresa reativada e a conexão confirmada, “Tentar novamente” pede a nota.",
  ZERO_AMOUNT:
    "Nada foi pago nesta cobrança, por ser de valor zero ou toda coberta pelo saldo de crédito do cliente: não há nota.",
  NOT_PAID: "A sessão de checkout ainda não estava paga. A nota sai com o pagamento confirmado.",
  CHECKOUT_NOT_PAYMENT:
    "Checkout de assinatura ou configuração: a nota sai do invoice.paid da fatura.",
  CHECKOUT_INVOICED: "Este checkout também gera fatura: a nota sai do invoice.paid dela.",
  OUT_OF_MARKET: "O país do cliente está fora do mercado configurado na conexão.",
  OUT_OF_SCOPE:
    "As linhas desta fatura são de produtos fora da lista da conexão: a cobrança é de outra aplicação.",
  STRIPE_SCOPE_MIXED:
    "A fatura tem linhas de produtos da conexão e de outros produtos: a emissão automática parou. Se a cobrança inteira é desta aplicação, “Tentar novamente” pede a nota.",
  STRIPE_SCOPE_UNKNOWN:
    "O evento não diz o produto de todas as linhas (checkout avulso, linha sem produto ou fatura com muitas linhas): a emissão automática parou. Se a cobrança é desta aplicação, “Tentar novamente” pede a nota.",
  LIVEMODE_MISMATCH: "Evento de teste numa conexão de Produção: só eventos reais emitem.",
  TRIGGER_DISABLED: "A modalidade escolhida não inclui este tipo de cobrança.",
  SUBSCRIPTION_REQUIRED:
    "A conexão só emite para assinaturas e a cobrança não identifica uma assinatura.",
  BEFORE_START: "O pagamento é anterior ao início da emissão nesta conexão.",
  DUPLICATE_CHARGE:
    "Esta cobrança já chegou em outro evento ou em outra conexão; a nota é a do primeiro.",
  IDEMPOTENCY_CONFLICT:
    "Outro pedido, da sua API ou de outra conexão do projeto, já usou a chave desta cobrança com dados diferentes. Confira a nota dele em Emissões: tentar de novo aqui só funciona se ela for desta empresa e ambiente e tiver sido rejeitada.",
  CONNECTION_DISABLED: "A conexão estava desativada quando o evento chegou.",
  STRIPE_SECRET_CHANGED:
    "O evento veio assinado com o segredo anterior, logo depois da troca, e não emitiu nem cancelou nada. Confira o pagamento no Stripe; se a cobrança é desta conexão, “Tentar novamente” pede a nota.",
  EVENT_MALFORMED: "O evento veio sem os campos esperados e não pôde ser lido.",
  NOT_FOUND:
    "A conexão perdeu a autorização: a concessão do projeto para a empresa foi revogada ou alterada, ou o projeto foi desativado, depois que ela foi salva. Um proprietário ou administrador restabelece a concessão ou reativa o projeto e salva a conexão de novo; numa cobrança, “Tentar novamente” pede a nota em seguida.",
  STRIPE_ACTIVITY_MISSING: "A conexão não tem atividade para o mercado deste cliente.",
  STRIPE_CURRENCY_UNSUPPORTED:
    "Moeda não suportada para o mercado: nacional em BRL; exterior em USD, CAD, EUR ou GBP.",
  PARTIAL_REFUND: "Reembolso parcial: fica registrado, a nota não é cancelada.",
  DISPUTE_NOT_LOST: "Disputa encerrada sem perda: a nota segue válida.",
  DISPUTE_PARTIAL:
    "Disputa perdida com valor menor que o da cobrança: fica registrada, a nota não é cancelada. Se a perda foi da cobrança inteira, cancele a nota pela emissão.",
  NO_ISSUANCE: "Nenhuma nota desta conexão corresponde a esta cobrança.",
  ISSUANCE_STOPPED: "A cobrança ainda não tinha virado nota: ela não será emitida.",
  PAYMENT_LINKED: "Liga o pagamento à fatura, para um reembolso achar a nota dela.",
  PAYMENT_NOT_LINKED: "Fatura paga fora do Stripe: um reembolso não acha a nota sozinho.",
  CHARGE_REVERSED: "Reembolso total ou disputa perdida antes da emissão: não há nota.",
  CANCEL_SUGGESTED: "Reembolso total ou disputa perdida: o cancelamento da nota foi sugerido.",
  CANCEL_UNCONFIRMED:
    "Reembolso ou disputa de um pagamento, sem confirmação de que a cobrança inteira foi devolvida. Confira no Stripe antes de cancelar a nota.",
  CANCEL_QUEUED: "O cancelamento da nota está sendo pedido.",
  CANCEL_REQUESTED: "O cancelamento da nota foi pedido ao fisco.",
  CANCEL_WAITING:
    "A nota ainda está em processamento: o cancelamento é pedido assim que ela for autorizada.",
  ISSUANCE_REJECTED: "A nota desta cobrança foi rejeitada: não há nota a cancelar.",
  ALREADY_CANCELLED: "A nota desta cobrança já estava cancelada.",
  ISSUANCE_ISSUER_CNPJ_UNSUPPORTED:
    "A NFS-e deste ambiente ainda só aceita CNPJ numérico, e o da empresa tem letras: a nota não foi pedida.",
  ISSUANCE_TAKER_CNPJ_UNSUPPORTED:
    "A NFS-e deste ambiente ainda só aceita CNPJ numérico, e o do cliente tem letras: a nota não foi pedida.",
};
const missingLabels: Record<string, string> = {
  name: "nome",
  document: "CPF ou CNPJ",
  municipality: "município (cidade e UF)",
  street: "endereço (linha 1)",
  complement: "complemento (a linha 2 passa de 156 caracteres)",
  postalCode: "CEP ou postal code",
  country: "país",
  city: "cidade",
  nif: "NIF (tax ID)",
};
/** Two-place amounts as money; JPY, KWD and the like as recorded, without rounding (#397). */
function chargeAmount(amount: string, currency: string) {
  return /^\d+\.\d{2}$/.test(amount)
    ? formatMoney(amount, currency)
    : `${currency} ${formatDecimal(amount)}`;
}
export function eventCodeText(code: string) {
  return eventCodes[code] ?? errorMessages[code] ?? `A plataforma recusou o pedido (${code}).`;
}

/** Why the NFS-e or its cancellation was rejected, with the labels of Emissões. */
function RejectionReason({
  code,
  items,
}: {
  code: string | null;
  items: Parameters<typeof Rejections>[0]["items"];
}) {
  // The callout's title already says who rejected it.
  const reason = code && code !== "ADN_REJECTED" ? nfseCodeText(code) : undefined;
  return (
    <>
      {code ? (
        <p>
          {reason ? `${reason}. ` : ""}
          <code>{code}</code>
        </p>
      ) : null}
      <Rejections items={items} />
    </>
  );
}

function CancellationOutcome({
  org,
  outcome,
  sandbox,
}: {
  org: Organization;
  outcome: Cancellation;
  sandbox: boolean;
}) {
  const { state, sent, code, operation } = outcome;
  const { operateDocuments, manageOrganization } = organizationCapabilities(org.role);
  if (state === "registered")
    return <Callout tone="success">O cancelamento da nota foi registrado.</Callout>;
  if (state === "rejected") {
    return (
      <Callout
        tone="danger"
        title={
          sent
            ? `${sandbox ? "O simulador" : "O fisco"} rejeitou o cancelamento.`
            : "O pedido de cancelamento foi encerrado sem ir ao fisco."
        }
      >
        <RejectionReason code={code} items={outcome.rejections} />
        <p>
          A nota segue válida. Resolvido o motivo,{" "}
          {operateDocuments ? CANCEL_BY_HAND : ASK_TO_CANCEL}
        </p>
      </Callout>
    );
  }
  if (operation && stopped(operation))
    return (
      <Callout
        tone="warning"
        title={
          sent
            ? "As tentativas pararam sem confirmar o cancelamento: a nota pode estar cancelada ou não."
            : "O pedido de cancelamento parou antes de ser registrado: a nota segue válida."
        }
      >
        <p>
          {operation.state === "failed" ? null : operation.byIntegration ? (
            <>
              Quem cuida da integração retoma pela API, com uma chave deste projeto que possa
              cancelar: <code>POST /v1/operations/{operation.id}/retry</code>, com o{" "}
              <code>expectedGeneration</code> lido da operação.{" "}
            </>
          ) : manageOrganization ? (
            <>
              <Link
                className="ui-link ui-link--action"
                to="/app/$organizationSlug/operations"
                params={{ organizationSlug: org.slug }}
                search={{ ref: operation.id }}
              >
                Retomar em Operação e suporte
              </Link>
              .{" "}
            </>
          ) : (
            "Um Administrador ou Proprietário retoma em Operação e suporte. "
          )}
          {operation.state === "failed" ? "Procure" : "Se a retomada for recusada, procure"} o
          suporte com a operação <code>{operation.id}</code>.
        </p>
      </Callout>
    );
  const unanswered = sent && operation?.uncertain;
  return (
    <Callout tone={unanswered ? "warning" : "info"}>
      {unanswered
        ? "A resposta ao pedido de cancelamento não chegou. A plataforma confere sozinha; não peça outro."
        : "O cancelamento da nota foi pedido e ainda não teve resposta."}
    </Callout>
  );
}
const CANCEL_BY_HAND = "abra a DPS acima e cancele por ela.";
const ASK_TO_CANCEL =
  "um Operador, Administrador ou Proprietário com acesso à empresa pode cancelar pela DPS.";

/** The form is of the event as it stands: released and rejected again, it does not reopen alone. */
const formOf = (e: StripeEvent) => `${e.id}:${e.state}:${e.issuance?.id ?? ""}`;

const rejectedOf = (e: StripeEvent) =>
  e.state === "issued" && e.issuance?.state === "rejected" && !e.reversed;
// Held by the connection's product scope: only an explicit retry vouches for the charge (#745).
const scopeHeldOf = (e: StripeEvent) =>
  e.state === "failed" && Boolean(e.code?.startsWith("STRIPE_SCOPE_"));
/** Whether the event takes the taker's data: the button and the form show only then. */
const completable = (e: StripeEvent) =>
  Boolean(e.charge) &&
  !scopeHeldOf(e) &&
  (e.state === "pending_data" || e.state === "failed" || rejectedOf(e));

export function EventList({
  org,
  connection,
  archived = false,
}: {
  org: Organization;
  connection: Connection;
  /** Archived company, or reactivated and not confirmed (#1040): a held charge is not released. */
  archived?: boolean;
}) {
  const [state, setState] = useState<EventState | "">("");
  const [open, setOpen] = useState<string>();
  // The server refuses any release while the connection is stopped (#1352).
  const stoppedBy = archived ? undefined : releaseRefusals[connection.state];
  const { operateDocuments, readDocuments } = organizationCapabilities(org.role);
  const held = !operateDocuments || archived || Boolean(stoppedBy);
  const { results, status, loadMore } = usePaginatedQuery(
    api.stripe.listEvents,
    { connectionId: connection.id, ...(state ? { state } : {}) },
    { initialNumItems: 20 },
  );
  // Completed, the event loses its button and, with a filter, the whole row.
  const listed = held ? undefined : results.find((e) => formOf(e) === open && completable(e))?.id;
  // Gone from a loaded list, or held, it does not open again by itself when it can.
  if (open && !listed && status !== "LoadingFirstPage") setOpen(undefined);
  useOpenForm(
    listed,
    `stripe-taker-${listed}-abroad`,
    () =>
      document.getElementById(`stripe-event-${listed}`) ??
      document.getElementById(`stripe-events-${connection.id}`),
  );
  return (
    <Card
      title="Eventos recebidos"
      description="Cada evento do Stripe aparece uma vez; reenviar pelo Stripe não gera outra nota."
      flush
    >
      <div className="gestao-body">
        <FormField id={`stripe-events-${connection.id}`} label="Situação">
          <Select
            id={`stripe-events-${connection.id}`}
            value={state}
            onChange={(e) => {
              // The form left with its list: it does not open again, taking the focus, by itself.
              setOpen(undefined);
              setState(e.target.value as EventState | "");
            }}
          >
            {stateFilters.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </FormField>
        {stoppedBy ? <Callout tone="warning">{stoppedBy}</Callout> : null}
        {operateDocuments ? null : (
          <Callout tone="info">
            Você vê os eventos em modo leitura. Completar ou corrigir dados e tentar novamente cabem
            a um Operador, Administrador ou Proprietário com acesso à empresa.
            {readDocuments
              ? ""
              : " A DPS e a mensagem do fisco aparecem para eles e para o papel de Leitura."}
          </Callout>
        )}
      </div>
      {status === "LoadingFirstPage" ? (
        <div className="gestao-body">
          <SkeletonBlock label="Carregando eventos…" />
        </div>
      ) : results.length ? (
        <ul className="gestao-list">
          {results.map((e) => (
            <EventRow
              key={e.id}
              org={org}
              connection={connection}
              held={held}
              event={e}
              completing={open === formOf(e)}
              setCompleting={(on) => setOpen(on ? formOf(e) : undefined)}
            />
          ))}
        </ul>
      ) : (
        <EmptyState
          icon="inbox"
          headingLevel={3}
          title="Nenhum evento"
          description={
            state
              ? "Nenhum evento com essa situação."
              : connection.environment === "sandbox"
                ? "Faça uma cobrança de teste pelo Stripe para conferir a conexão."
                : "As cobranças reais recebidas pelo webhook aparecerão aqui."
          }
        />
      )}
      <div className="gestao-footer">
        <More key={state} list="eventos" status={status} results={results} loadMore={loadMore} />
      </div>
    </Card>
  );
}

function DpsLink({
  org,
  connection,
  dps,
}: {
  org: Organization;
  connection: Connection;
  dps: Pick<NonNullable<StripeEvent["issuance"]>, "id" | "series" | "number"> & {
    nfseNumber?: string | null;
  };
}) {
  const name = `DPS ${dps.series}-${dps.number}${dps.nfseNumber ? ` · NFS-e ${dps.nfseNumber}` : ""}`;
  // The server refuses the issuance to a developer.
  if (!organizationCapabilities(org.role).readDocuments) return name;
  return (
    <Link
      className="ui-link ui-link--action"
      to="/app/$organizationSlug/issuances"
      params={{ organizationSlug: org.slug }}
      search={scopeSearch(connection, { issuance: dps.id })}
    >
      {name}
    </Link>
  );
}

function EventRow({
  org,
  connection,
  held,
  event: e,
  completing,
  setCompleting,
}: {
  org: Organization;
  connection: Connection;
  /** Read-only role, archived company or stopped connection: nothing is released. */
  held: boolean;
  event: StripeEvent;
  completing: boolean;
  setCompleting: (on: boolean) => void;
}) {
  const retry = useMutation(api.stripe.retryEvent);
  const { busy, error, run } = useAsyncAction(stripeError);
  const [confirm, setConfirm] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const [tone, label] = badgeOf(eventStates, e.state);
  const customer = e.charge?.customer;
  const refused = e.state === "issued" && e.issuance?.state === "rejected" ? e.issuance : null;
  const rejected = rejectedOf(e);
  // Absent from a platform of before #1351: the row then shows what it recorded.
  const outcome = e.cancellation ?? null;
  // Absent from a platform of before #1352.
  const previous = e.previous ?? [];
  const cancelFailed = e.state === "refund" && e.refundAction === "failed" && !outcome;
  // The refund's row tells it all; the charge's, only what waits for a person.
  const tells =
    e.state === "refund" || outcome?.state === "rejected" || stopped(outcome?.operation ?? null);
  const mark = outcome
    ? cancellationBadge(outcome)
    : e.refundAction
      ? badgeOf(refundActions, e.refundAction)
      : null;
  const scopeHeld = scopeHeldOf(e);
  const canComplete = !held && completable(e);
  const canRetry = !held && Boolean(e.charge) && !e.reversed && (e.state === "failed" || rejected);
  const about = `${eventTypeLabels[e.type] ?? e.type}, ${e.charge?.reference ?? e.charge?.id ?? e.id}, ${formatDateTime(e.receivedAt)}`;
  function runRetry() {
    return run(() => retry({ eventId: e.id }));
  }
  return (
    <li ref={row} id={`stripe-event-${e.id}`} tabIndex={-1}>
      <div className="gestao-row">
        <p className="gestao-row__title">
          <span>{eventTypeLabels[e.type] ?? e.type}</span>
          <StatusBadge tone={tone}>{label}</StatusBadge>
          {mark ? <StatusBadge tone={mark[0]}>{mark[1]}</StatusBadge> : null}
          {e.livemode ? null : <StatusBadge tone="neutral">Modo de teste</StatusBadge>}
        </p>
        <div className="ui-actions">
          {canComplete ? (
            <Button size="sm" aria-expanded={completing} onClick={() => setCompleting(!completing)}>
              {rejected ? "Corrigir dados " : "Completar dados "}
              <span className="ui-visually-hidden">de {about}</span>
            </Button>
          ) : null}
          {canRetry ? (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => (rejected || scopeHeld ? setConfirm(true) : void runRetry())}
            >
              {"Tentar novamente "}
              <span className="ui-visually-hidden">{about}</span>
            </Button>
          ) : null}
        </div>
      </div>
      <p className="gestao-meta">
        {formatDateTime(e.receivedAt)}
        {e.charge ? ` · ${chargeAmount(e.charge.amount, e.charge.currency)}` : ""}
        {customer?.name ? ` · ${customer.name}` : ""}
        {customer?.country ? ` · ${countryLabel(customer.country)}` : ""}
        {e.charge ? ` · ${e.charge.reference ?? e.charge.id}` : ""}
        {e.reversal ? ` · ${e.reversal.id}` : ""}
      </p>
      {e.issuance ? (
        <p className="gestao-meta">
          <DpsLink org={org} connection={connection} dps={e.issuance} />{" "}
          <StatusBadge tone={badgeOf(issuanceStates, e.issuance.state)[0]}>
            {connection.environment === "sandbox" && e.issuance.state === "authorized"
              ? "Simulação autorizada"
              : badgeOf(issuanceStates, e.issuance.state)[1]}
          </StatusBadge>
          {connection.environment === "sandbox" ? " · Sem validade fiscal" : null}
          {/* "Rejeitada" already says it, and in the Sandbox it was not the tax authority. */}
          {e.issuance.code && !refused && e.issuance.code !== "ADN_REJECTED" ? (
            <> · {nfseCodeText(e.issuance.code) ?? eventCodeText(e.issuance.code)}</>
          ) : null}
        </p>
      ) : null}
      {previous.length ? (
        <p className="gestao-meta">
          {"Rejeitadas antes: "}
          {previous.map((dps, i) => (
            <Fragment key={dps.id}>
              {i ? ", " : ""}
              <DpsLink org={org} connection={connection} dps={dps} />
            </Fragment>
          ))}
        </p>
      ) : null}
      {e.state === "pending_data" && e.missing.length ? (
        <Callout tone="warning">
          Faltou do Stripe: {e.missing.map((m) => missingLabels[m] ?? m).join(", ")}. Nenhum número
          de DPS foi gasto.
        </Callout>
      ) : null}
      {outcome && tells ? (
        <CancellationOutcome
          org={org}
          outcome={outcome}
          sandbox={connection.environment === "sandbox"}
        />
      ) : e.code ? (
        <Callout tone={e.state === "failed" || cancelFailed ? "danger" : "info"}>
          {isUsageCode(e.code) ? <UsageGuidance code={e.code} org={org} /> : eventCodeText(e.code)}{" "}
          <code>{e.code}</code>
          {cancelFailed ? (
            <>
              {" A nota segue válida: "}
              {organizationCapabilities(org.role).operateDocuments ? CANCEL_BY_HAND : ASK_TO_CANCEL}
            </>
          ) : null}
        </Callout>
      ) : null}
      {refused ? (
        <Callout
          tone="danger"
          title={
            // The only code of an answer from the tax authority: any other stopped the request here.
            refused.code && refused.code !== "ADN_REJECTED"
              ? "A nota foi recusada antes de ir ao fisco."
              : `${connection.environment === "sandbox" ? "O simulador" : "O fisco"} rejeitou a nota.`
          }
        >
          <RejectionReason code={refused.code} items={refused.rejections ?? []} />
          {held || e.reversed ? null : (
            <p>
              Se o motivo está nos dados do tomador, use “Corrigir dados”. Senão, resolva o motivo e
              use “Tentar novamente”. Nos dois casos sai um novo pedido, com outro número de DPS.
            </p>
          )}
        </Callout>
      ) : null}
      <Feedback error={error} />
      {completing && canComplete ? (
        <TakerForm org={org} connection={connection} event={e} close={() => setCompleting(false)} />
      ) : null}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        tone="primary"
        title={scopeHeld ? "Esta cobrança é desta aplicação?" : "Emitir de novo esta cobrança?"}
        description={
          scopeHeld
            ? "A nota sai pelo valor inteiro da cobrança, com todas as linhas. Confirme só se nenhuma delas é de outra aplicação na mesma conta Stripe."
            : "A nota anterior foi rejeitada e o número dela fica consumido. O novo pedido usa outro número de DPS."
        }
        confirmLabel={scopeHeld ? "Emitir por esta conexão" : "Emitir de novo"}
        busyLabel="Enviando…"
        onConfirm={runRetry}
        returnFocusTo={() => row.current}
      />
    </li>
  );
}
