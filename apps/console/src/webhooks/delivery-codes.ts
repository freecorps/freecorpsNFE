/**
 * O que o código de uma tentativa de entrega quer dizer, em Webhooks, na "Situação" da operação e
 * na auditoria. O servidor grava `HTTP_<status>` em toda resposta, inclusive 2xx; numa entrega
 * aceita o código é só um dado. Os demais viram a causa e o que fazer (#1013).
 */
export const deliveryCodes: Readonly<Record<string, [attempt: string, cause: string]>> = {
  NETWORK_ERROR: [
    "Sem resposta do destino",
    "O destino não respondeu: falha de conexão, DNS, TLS ou tempo esgotado. Confira se o seu sistema está no ar.",
  ],
  DESTINATION_DENIED: [
    "Destino não permitido",
    "A URL aponta para um endereço que não aceitamos, como rede privada, porta diferente de 443 ou parâmetros na URL. Altere o destino.",
  ],
  SIGNING_UNAVAILABLE: [
    "Assinatura indisponível",
    "A entrega não foi assinada e não saiu. Reenvie; se repetir, fale com o suporte citando a referência.",
  ],
  DELIVERY_UNCERTAIN: [
    "Resultado incerto",
    "Não há confirmação de que o destino recebeu a entrega. Seu sistema deve ignorar o evento repetido pelo id do evento.",
  ],
  NOT_SENT: [
    "Não saiu",
    "O envio foi interrompido antes de sair, então o destino não recebeu esta tentativa.",
  ],
  ATTEMPTS_EXHAUSTED: [
    "Tentativas esgotadas",
    "As tentativas automáticas acabaram. Confira o destino e reenvie a entrega.",
  ],
  ACCESS_REVOKED: [
    "Acesso retirado",
    "Destino ou concessão desativados. Confira o acesso antes de reenviar.",
  ],
};
export function httpStatusOf(code: string | null) {
  const match = /^HTTP_(\d{3})$/.exec(code ?? "");
  return match ? Number(match[1]) : null;
}
/** O resultado da tentativa, ou `undefined` quando o código não é de uma entrega. */
export function attemptText(code: string): string | undefined {
  const status = httpStatusOf(code);
  if (status === null)
    return Object.hasOwn(deliveryCodes, code) ? deliveryCodes[code]![0] : undefined;
  return status >= 200 && status < 300 ? `Aceita (HTTP ${status})` : `Falhou (HTTP ${status})`;
}
