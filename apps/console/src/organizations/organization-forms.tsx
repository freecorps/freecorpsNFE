import { ConvexError } from "convex/values";
import {
  canManageRole,
  membershipRoleLabels,
  membershipRoles,
  type MembershipRole,
} from "@freecorps/contracts/organizations";
import { Callout, PageSkeleton } from "../ui/layout";
export const labels = membershipRoleLabels;
export function textField(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}
export function failure(error: unknown) {
  const messages: Record<string, string> = {
    SLUG_UNAVAILABLE: "Este endereço já está em uso. Escolha outro.",
    INVALID_SLUG: "Use de 3 a 48 letras minúsculas, números ou hífens no endereço.",
    INVALID_NAME: "Informe um nome entre 2 e 80 caracteres.",
    INVALID_EMAIL: "Confira o e-mail informado.",
    LAST_OWNER: "A organização precisa manter pelo menos um proprietário.",
    MEMBERSHIP_CHANGED:
      "Este membro foi alterado. Confira os dados atualizados antes de tentar novamente.",
    INVITATION_PENDING:
      "Já existe um convite pendente para este e-mail. Revogue-o antes de enviar outro.",
    INVITATION_UNAVAILABLE:
      "Convite indisponível. Ele pode ter expirado, ter sido revogado ou pertencer a outro e-mail.",
    SELF_INVITATION: "Você já participa desta organização. Convide outra pessoa.",
    INVALID_INVITATION_COMPANIES:
      "Confira as empresas: proprietários e administradores já acessam todas, e um convite leva até 20 empresas.",
    COMPANY_UNAVAILABLE:
      "Uma das empresas marcadas não está mais disponível nesta organização. Confira a lista e tente novamente.",
    ALREADY_MEMBER:
      "Sua conta já participa desta organização. Um convite não altera seu papel atual.",
    RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
    CONFIRMATION_MISMATCH: "Digite o endereço da organização exatamente como aparece acima.",
    ANNUAL_TERM_ACTIVE:
      "A organização tem um plano anual em vigor ou agendado. Para encerrar, fale com o suporte para rescindir o plano anual.",
    ORGANIZATION_CLOSED:
      "Esta organização foi encerrada. Só a exportação dos dados continua disponível.",
    TERMS_OF_USE_OUTDATED:
      "Os termos de uso mudaram enquanto a página estava aberta. Recarregue a página e leia a versão atual.",
    ACCESS_DENIED: "Sua conta não tem permissão para esta ação. Confira seu acesso atual.",
    EMAIL_UNVERIFIED: "Verifique seu e-mail antes de continuar.",
    UNAUTHENTICATED: "Sua sessão terminou. Entre novamente para continuar.",
  };
  const data: unknown = error instanceof ConvexError ? error.data : null;
  return data && typeof data === "object" && "code" in data && typeof data.code === "string"
    ? (messages[data.code] ?? "Não foi possível concluir. Confira sua conexão e tente novamente.")
    : "Não foi possível concluir. Confira sua conexão e tente novamente.";
}
export function Pending({ label = "Confirmando o acesso à organização…" }: { label?: string }) {
  return <PageSkeleton label={label} />;
}
export function Feedback({ error, message = "" }: { error: string; message?: string }) {
  return (
    <>
      {error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}
      {message && (
        <Callout tone="success" role="status">
          {message}
        </Callout>
      )}
    </>
  );
}
export function RoleOptions({ actor }: { actor: MembershipRole }) {
  return membershipRoles
    .filter((role) => canManageRole(actor, role))
    .map((role) => (
      <option key={role} value={role}>
        {labels[role]}
      </option>
    ));
}
