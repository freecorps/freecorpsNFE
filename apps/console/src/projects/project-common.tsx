import type { FunctionReturnType } from "convex/server";
import type { IntegrationEnvironment } from "@freecorps/contracts/projects";
import { api } from "../../../../platform/convex/_generated/api";
import { messageForError } from "../lib/errors";
import type { Organization } from "../organizations/organizations";
import { SkeletonBlock } from "../ui/layout";
import { RECENT_LOGIN_MESSAGE, RECENT_LOGIN_REQUIRED } from "../session/recent-login";

// Types, messages and form helpers shared by the project pages, grants and keys.

export type Props = { org: Organization; contextKey: string };
export type Project = NonNullable<FunctionReturnType<typeof api.projects.get>>;
export type Grant = FunctionReturnType<typeof api.projects.companies>["page"][number];
const projectMessages: Record<string, string> = {
  PROJECT_CONFLICT:
    "Esta referência já está em uso. Confira o projeto ou escolha outra referência.",
  PROJECT_CHANGED: "O projeto mudou. Confira os dados antes de tentar novamente.",
  GRANT_CHANGED: "A concessão mudou. Atualize a seleção e tente novamente.",
  SCOPE_DENIED: "Você não pode conceder estes escopos.",
  GRANT_DENIED: "Confira as empresas, os escopos e o ambiente concedidos ao projeto.",
  ENVIRONMENT_DENIED: "Este ambiente não está disponível para a empresa.",
  INVALID_EXPIRATION: "Informe uma data de expiração futura.",
  INVALID_KEY_COMPANIES: "Selecione entre uma e 50 empresas concedidas ao projeto.",
  PROJECT_DISABLED: "Reative o projeto antes de criar novas concessões ou chaves.",
  PROJECT_COMPANY_LIMIT: "O projeto atingiu o limite de 50 empresas ativas.",
  KEY_UNAVAILABLE: "Esta chave expirou, foi revogada ou já foi rotacionada.",
  ROTATION_ESCALATION: "A rotação deve preservar ou reduzir o acesso e a validade originais.",
  INVALID_OVERLAP: "A coexistência deve ficar entre zero e 24 horas.",
  RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
  [RECENT_LOGIN_REQUIRED]: RECENT_LOGIN_MESSAGE,
};
export const errorText = (error: unknown) =>
  messageForError(
    error,
    projectMessages,
    "Não foi possível concluir. Confira seu acesso e tente novamente.",
  );
export function Loading({ label = "Confirmando o acesso ao projeto…" }: { label?: string }) {
  return <SkeletonBlock label={label} />;
}
export function text(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}
export const environmentLabel: Record<IntegrationEnvironment, string> = {
  sandbox: "Sandbox",
  production: "Produção",
};
/** Why a new grant or key may not name Produção on the site: the company's releases, not the platform. */
export const productionOpensWith = "só entra com uma captura ou a emissão real ativa";
/** What a key of Produção reaches on the site, by what each company activated. */
export const productionReach =
  "documentos e webhooks das empresas com uma captura (NF-e ou NFS-e) ou a emissão real ativada; controle só da captura que a empresa ativou; emissão e cancelamento de NFS-e com a emissão real ativada.";
