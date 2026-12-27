import { messageForError } from "../lib/errors";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import { scopeLabels } from "../projects/integration-controls";
import { formatDateTime } from "../lib/format";
import type { Tone } from "../ui/layout";

// What the parts of the Stripe connection share: the types read from the server, the error
// messages and the live state of the endpoint.

export type Connection = FunctionReturnType<typeof api.stripe.listConnections>["page"][number];
export type Config = Connection["config"];
export type StripeEvent = FunctionReturnType<typeof api.stripe.listEvents>["page"][number];
export type EventState = StripeEvent["state"];

// Quota and plan never come from these mutations: the event fails with the code, and the event
// row explains it by role (`UsageGuidance`).
export const errorMessages: Record<string, string> = {
  STRIPE_DOMESTIC_ACTIVITY_INVALID:
    "Escolha uma atividade do perfil NFS-e para as vendas nacionais.",
  STRIPE_EXPORT_ACTIVITY_INVALID:
    "Escolha uma atividade do perfil NFS-e para as vendas ao exterior.",
  STRIPE_ISS_RATE_INVALID:
    "A alíquota do ISS vai de 0 a 5%, com até 4 casas decimais, e só vale para vendas nacionais.",
  STRIPE_DESCRIPTION_INVALID:
    "Informe a descrição do serviço com até 2.000 caracteres, sem caracteres de controle.",
  STRIPE_TRIGGER_REQUIRED: "Escolha uma modalidade de cobrança válida.",
  STRIPE_INVALID_START: "Informe uma data de início válida ou deixe em branco para começar agora.",
  STRIPE_NIF_EXCEPTIONS_INVALID:
    "Confira as dispensas de NIF. Use até 50 linhas distintas no formato cus_ABC real ou cus_ABC teste acct_XYZ. Em produção, use apenas real.",
  STRIPE_PRODUCTS_INVALID:
    "Informe até 50 produtos do Stripe pelo id (prod_…), um por linha, sem espaços.",
  STRIPE_CANCEL_SCOPE_REQUIRED: `Para cancelar a nota sozinha, a concessão da empresa neste projeto precisa de ${scopeLabels["documents:cancel"]} (documents:cancel) no ambiente da conexão.`,
  STRIPE_ISSUER_EMAIL_REQUIRED:
    "Cadastre o e-mail do prestador no perfil NFS-e da empresa: a conexão usa sempre o e-mail do perfil.",
  STRIPE_SECRET_INVALID:
    "Cole o Signing secret do endpoint no Stripe: ele começa com whsec_ e não tem espaços.",
  STRIPE_CONNECTION_LIMIT:
    "Esta empresa já tem 5 conexões Stripe neste projeto e ambiente. Reaproveite uma delas.",
  STRIPE_CONNECTION_CHANGED:
    "A conexão mudou enquanto você editava. Confira os dados e salve de novo.",
  NFSE_PROFILE_REQUIRED:
    "Configure o perfil de emissão NFS-e da empresa antes de conectar o Stripe.",
  STRIPE_EVENT_NOT_RELEASABLE:
    "Este evento não pode mais ser liberado: ele já mudou de situação. Confira a lista.",
  STRIPE_CONNECTION_UNCONFIRMED:
    "A conexão precisa de confirmação: a cobrança espera um proprietário ou administrador salvar a conexão ativa. Depois disso, libere a cobrança na lista de eventos.",
  STRIPE_CONNECTION_DISABLED:
    "A conexão está desativada e não emite. Um proprietário ou administrador precisa ativá-la na configuração antes de liberar uma cobrança.",
  STRIPE_CONNECTION_REVOKED:
    "A conexão está sem acesso à empresa. Um proprietário ou administrador precisa restabelecer a concessão ou reativar o projeto, e salvar a conexão, antes de liberar uma cobrança.",
  STRIPE_CHARGE_REVERSED:
    "Esta cobrança foi reembolsada ou perdeu a disputa no Stripe: ela não vira nota.",
  SCOPE_DENIED:
    "Seu papel ou a concessão do projeto não permite esta ação. Conexões Stripe são criadas e configuradas por proprietários e administradores; completar e reenviar eventos exige papel de Operador, Administrador ou Proprietário.",
  ISSUANCE_DEMONSTRATION_DENIED: "A empresa de demonstração não emite NFS-e.",
  ISSUANCE_PRODUCTION_DISABLED:
    "A emissão real não está liberada para esta empresa. Sem ela, a conexão de Produção não emite nem pode ser criada ou reativada. Veja a situação em Emissão NFS-e, em Produção.",
  GRANT_DENIED: `A concessão da empresa neste projeto precisa de ${scopeLabels["documents:issue"]} (documents:issue) no ambiente da conexão.`,
  ENVIRONMENT_DENIED: "Este ambiente não está concedido à empresa neste projeto.",
  PROJECT_DISABLED: "Reative o projeto antes de configurar a conexão.",
  INVALID_REQUEST: "Informe um nome de até 100 caracteres e confira os campos.",
  RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
  NOT_FOUND: "Conexão ou evento indisponível para o seu acesso.",
};
export function stripeError(error: unknown) {
  return messageForError(
    error,
    errorMessages,
    "Não foi possível concluir. Confira sua conexão e tente novamente.",
    "Não foi possível concluir. Confira seu acesso e tente novamente.",
  );
}

/** What the last signature failure means for the person configuring the endpoint. */
const signatureHints: Record<string, string> = {
  // No longer recorded (#395); kept for connections that stored it before.
  SIGNATURE_MISSING:
    "a chamada chegou sem o cabeçalho Stripe-Signature. Só o Stripe deve chamar esta URL.",
  SIGNATURE_INVALID:
    "o segredo colado não é o deste endpoint. Copie de novo o Signing secret do endpoint que usa esta URL, no mesmo modo (teste ou real), e cole no passo 4.",
  SIGNATURE_EXPIRED:
    "a assinatura tinha mais de 5 minutos. Reenvie o evento pelo painel do Stripe.",
  SECRET_MISSING:
    "o Stripe já está chamando esta URL, mas o segredo ainda não foi colado. Cole o Signing secret no passo 4 e reenvie o evento.",
  EVENT_INVALID:
    "o corpo do evento não pôde ser lido. Reenvie o evento pelo painel do Stripe; se repetir, fale com o suporte.",
};

/** Why a connection in `needs_confirmation` stopped. */
export const stopReason = (c: Pick<Connection, "reactivated" | "releasedAgain" | "environment">) =>
  c.reactivated || c.releasedAgain
    ? `A conexão espera confirmação desde que a ${c.reactivated ? "empresa foi reativada" : "emissão real foi ativada de novo"}. Pagamentos ficam registrados em espera, e reembolsos continuam valendo. Depois de confirmar, os que ficaram parados não saem sozinhos: alguém libera cada um em Eventos recebidos.${c.environment === "production" ? " Só a nota já enviada e sem resposta segue sozinha: vai de novo se o fisco não a encontrar. Se a operação dela pausou, a nota em Emissões diz como retomar." : ""}`
    : "O acesso do projeto a esta empresa foi revogado e concedido de novo, ou o projeto foi desativado e reativado.";

/** The refusal of the server when a charge is released on a connection in this state. */
export const releaseRefusals: Partial<Record<Connection["state"], string>> = {
  disabled: errorMessages.STRIPE_CONNECTION_DISABLED,
  access_revoked: errorMessages.STRIPE_CONNECTION_REVOKED,
  needs_confirmation: errorMessages.STRIPE_CONNECTION_UNCONFIRMED,
};

/** Live state of the endpoint, from the connection's last event and last signature failure. */
export function connectionStatus(
  c: Pick<
    Connection,
    | "state"
    | "environment"
    | "reactivated"
    | "releasedAgain"
    | "cancelRefused"
    | "secretSet"
    | "secretSetAt"
    | "secretRevision"
    | "lastEventAt"
    | "lastFailureAt"
    | "lastFailureCode"
  >,
): {
  tone: Tone;
  label: string;
  detail: string;
} {
  // The state the server issues by (#1008): a connection left on through a revoked and
  // granted-again access, or a disabled and enabled project, issues nothing until saved again.
  if (c.state === "disabled")
    return {
      tone: "neutral",
      label: "Conexão desativada",
      detail: "Eventos novos ficam registrados como ignorados, sem emitir nota.",
    };
  if (c.state === "access_revoked")
    return {
      tone: "warning",
      label: "Sem acesso à empresa",
      detail:
        "Nenhuma nota sai: a concessão desta empresa ao projeto foi retirada, ou a organização está arquivada ou encerrada. Confira o acesso em Empresas e acesso.",
    };
  if (c.state === "needs_confirmation")
    return {
      tone: "warning",
      label: "Precisa confirmar",
      detail: `${stopReason(c)} Nenhuma nota nova sai até um proprietário ou administrador salvar a configuração de novo, com a empresa ativa.`,
    };
  if (!c.secretSet)
    return {
      tone: "warning",
      label: "Falta o segredo de assinatura",
      detail: "Sem o Signing secret, a plataforma recusa as chamadas do Stripe (404).",
    };
  if (
    c.lastFailureCode &&
    (c.lastFailureAt ?? 0) > (c.lastEventAt ?? 0) &&
    (c.lastFailureAt ?? 0) >= (c.secretSetAt ?? 0)
  )
    return {
      tone: "danger",
      label: `Última chamada recusada (${c.lastFailureCode})`,
      detail: `Em ${formatDateTime(c.lastFailureAt ?? 0)}: ${signatureHints[c.lastFailureCode] ?? "confira o segredo e reenvie o evento."}`,
    };
  if (c.cancelRefused)
    return {
      tone: "warning",
      label: "Falta permissão para cancelar",
      detail:
        "As notas saem, mas o reembolso não as cancela: a concessão desta empresa não tem mais documents:cancel. Veja o que fazer em Configuração.",
    };
  if (c.lastEventAt && c.lastEventAt >= (c.secretSetAt ?? 0))
    return {
      tone: "success",
      label: "Recebendo eventos",
      detail: `Último em ${formatDateTime(c.lastEventAt)}. Confira o resultado da emissão em Eventos recebidos.`,
    };
  return {
    tone: "info",
    label: "Aguardando evento",
    detail:
      "Confira a entrega com o segredo atual no Stripe e em Eventos recebidos. O horário do último evento tem precisão de um minuto.",
  };
}

export const modes = [
  [
    "all",
    "Faturas e Checkout avulso",
    "Inclui assinaturas, faturas avulsas e compras pelo Checkout.",
  ],
  [
    "subscriptions",
    "Só assinaturas",
    "Faturas pagas com identificação da assinatura, inclusive renovações.",
  ],
  [
    "invoices",
    "Todas as faturas",
    "Inclui assinaturas e faturas avulsas, mesmo as geradas pelo Checkout.",
  ],
  ["checkouts", "Só Checkout avulso", "Compras pagas no Checkout, sem assinaturas."],
] as const;

export function modeOf(c?: Config): (typeof modes)[number][0] {
  if (!c || (c.invoices && c.checkouts)) return "all";
  if (c.subscriptionsOnly) return "subscriptions";
  return c.invoices ? "invoices" : "checkouts";
}

export function modeLabel(config: Config) {
  const mode = modeOf(config);
  return modes.find(([value]) => value === mode)?.[1];
}

export const marketLabels: Record<Config["market"], string> = {
  domestic: "Nacional",
  export: "Exterior",
  both: "Os dois",
};
export const environmentLabels = { sandbox: "Sandbox", production: "Produção" } as const;
