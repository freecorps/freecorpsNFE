import { ConvexError } from "convex/values";
import {
  publicErrorReasons,
  publicErrorStatus,
  publicField,
  retryablePublicErrors,
  type PublicErrorReason,
} from "@freecorps/contracts/errors";

/**
 * The public error vocabulary of the REST API. The code and status are the contract; the message
 * is guidance, and `reason` (#660) says which check refused the request. Domain errors arrive as
 * `ConvexError({ code, reason?, field?, missing?, nextAllowedAt? })`; anything else, and any code
 * outside the contract, becomes `UNAVAILABLE` without copying text from the error.
 */
export type PublicError = {
  status: number;
  error: {
    code: string;
    message: string;
    retryable: boolean;
    reason?: PublicErrorReason;
    field?: string;
    missing?: string[];
    nextAllowedAt?: number;
  };
};

const fallback = "Não foi possível concluir a solicitação.";

const messages: Record<string, string> = {
  INVALID_API_KEY: "Chave ausente, inválida ou expirada.",
  // One sentence for every refusal without a `reason` (#1324): another environment's key or
  // resource, or an operation the environment does not offer. It never says which one.
  ENVIRONMENT_DENIED:
    "O pedido não é aceito neste ambiente. Confira se o X-Environment é o da chave, se o recurso é deste ambiente e se a operação está disponível nele para a empresa.",
  SCOPE_DENIED: "A chave não tem permissão para esta operação.",
  INVALID_QUERY: "Parâmetros de consulta inválidos.",
  INVALID_PAGINATION: "Paginação inválida.",
  INVALID_CURSOR: "O cursor não pertence a esta consulta.",
  IDEMPOTENCY_CONFLICT: "A chave de idempotência já foi usada com outro pedido.",
  DANFE_UNAVAILABLE:
    "Não há DANFE para este documento: ele existe só para a NF-e modelo 55 com o XML completo preservado, aceito pelo gerador.",
  RATE_LIMITED: "Limite de requisições atingido. Tente novamente após o prazo indicado.",
  SOURCE_COOLDOWN:
    "A Receita só aceita a próxima consulta depois de um intervalo. Retome a partir de nextAllowedAt.",
  // ADR 0009, §3: its own code since 8.0.0, no longer SCOPE_DENIED.
  ORGANIZATION_ARCHIVED:
    "Organização em arquivo econômico: dados fiscais e novas operações ficam indisponíveis até a reativação. Um proprietário ou administrador pede a reativação ou a exportação assistida à Freecorps.",
  // #1040: the company, not the organization (ADR 0009).
  COMPANY_ARCHIVED:
    "A empresa está arquivada e não recebe operações novas. Consultas, downloads, exportações, cancelamentos e inutilizações continuam disponíveis.",
  // NFS-e issuance (docs/plataforma/ISSUANCE.md).
  ISSUANCE_PRODUCTION_DISABLED: "A emissão em produção não está liberada para esta empresa.",
  ISSUANCE_DEMONSTRATION_DENIED: "Empresa de demonstração não emite NFS-e.",
  NFSE_PROFILE_REQUIRED: "Cadastre o perfil NFS-e da empresa antes de emitir.",
  NFSE_ACTIVITY_NOT_FOUND: "A atividade informada não está no perfil NFS-e vigente.",
  NFSE_ROUTE_UNSUPPORTED:
    "Não há canal de emissão suportado para o município, regime e data, ou o canal não tem emissão em produção.",
  NFSE_ROUTE_PROFILE_INCOMPLETE:
    "A emissão exige dados que o perfil NFS-e ainda não tem, pelo canal do município ou pela obrigatoriedade do IBS/CBS.",
  ISSUANCE_FIELD_INVALID: "Campo do pedido inválido.",
  ISSUANCE_TAKER_DOCUMENT_INVALID: "CPF ou CNPJ do tomador inválido.",
  ISSUANCE_TAKER_NIF_INVALID: "Informe o NIF do tomador estrangeiro ou o motivo da ausência.",
  ISSUANCE_TAKER_INVALID: "Mercado interno exige tomador nacional.",
  ISSUANCE_EXPORT_TAKER_REQUIRED: "Exportação exige tomador estrangeiro.",
  ISSUANCE_EXPORT_CURRENCY_REQUIRED: "Exportação exige moeda estrangeira.",
  ISSUANCE_CURRENCY_INVALID: "Mercado interno exige valor em BRL.",
  ISSUANCE_CURRENCY_UNSUPPORTED: "Moeda não suportada.",
  ISSUANCE_AMOUNT_INVALID: "Valor do serviço inválido.",
  ISSUANCE_ISS_RATE_INVALID: "Alíquota de ISS inválida.",
  ISSUANCE_ISS_RATE_REQUIRED: "Informe a alíquota de ISS.",
  ISSUANCE_ISS_RATE_NOT_ALLOWED:
    "Não informe alíquota de ISS no Simples sem retenção ou em regime especial na Sefin Nacional.",
  ISSUANCE_ISS_NOT_LEVIED: "Exportação de serviço não tem ISS.",
  ISSUANCE_WITHHOLDING_INVALID: "Retenção de ISS não permitida para este pedido.",
  ISSUANCE_COMPETENCE_INVALID: "Competência inválida; use AAAA-MM.",
  ISSUANCE_COMPETENCE_FUTURE: "A competência não pode ser posterior ao mês da emissão.",
  ISSUANCE_DATE_INVALID: "Data de emissão ou da fatura inválida; use AAAA-MM-DD.",
  ISSUANCE_DATE_FUTURE: "A data de emissão ou da fatura não pode ser futura.",
  ISSUANCE_INVOICE_DATE_REQUIRED:
    "Informe a data da fatura: a regra de câmbio do perfil NFS-e converte pela PTAX dessa data.",
  ISSUANCE_INVOICE_DATE_NOT_ALLOWED:
    "A data da fatura só vai na exportação cuja regra de câmbio do perfil NFS-e usa essa data.",
  ISSUANCE_ISSUER_EMAIL_REQUIRED:
    "Informe o e-mail do prestador ou cadastre-o no perfil NFS-e da empresa.",
  DPS_NUMBER_EXHAUSTED: "A numeração da série DPS se esgotou.",
  CANCEL_REASON_INVALID:
    "Motivo do cancelamento inválido: use de 15 a 255 caracteres e, em produção, nenhum marcador do simulador ([simular:...]).",
  ISSUANCE_NOT_CANCELLABLE: "Só uma NFS-e autorizada pode ser cancelada.",
  ISSUANCE_TRANSPORT_CHANGED:
    "O cancelamento precisa sair pelo mesmo transporte que autorizou a nota.",
  NFE_ISSUANCE_PRODUCTION_UNAVAILABLE:
    "A emissão de NF-e só existe no sandbox, com autorizador simulado e sem validade fiscal.",
  NFE_PROFILE_REQUIRED: "Cadastre o perfil NF-e da empresa antes de emitir.",
  NFE_PROFILE_INVALID: "O perfil NF-e da empresa não confere com o cadastro; revise-o.",
  NFE_AUTHORIZER_UF_UNSUPPORTED:
    "A UF da empresa ainda não tem autorizador NF-e na homologação da plataforma.",
  NFE_NUMBER_EXHAUSTED: "A numeração da série NF-e se esgotou.",
  NFE_ISSUE_FIELD_INVALID: "Campo do pedido de NF-e inválido.",
  NFE_ISSUE_TEXT_INVALID: "Texto do pedido de NF-e com caractere ou tamanho não aceito.",
  NFE_ISSUE_VALUE_INVALID: "Valor decimal do pedido de NF-e inválido.",
  NFE_ISSUE_CNPJ_INVALID: "CNPJ inválido no pedido de NF-e.",
  NFE_ISSUE_STATE_INVALID: "UF inválida no pedido de NF-e.",
  NFE_ISSUE_CITY_STATE_MISMATCH: "O município não pertence à UF informada.",
  NFE_ISSUE_GTIN_INVALID: "GTIN inválido.",
  NFE_ISSUE_OPERATION_UNSUPPORTED: "Operação de NF-e fora do recorte aceito nesta versão.",
  NFE_ISSUE_GROUP_UNSUPPORTED: "Grupo tributário fora do recorte aceito nesta versão.",
  NFE_ISSUE_ITEM_TOTAL_MISMATCH:
    "O valor bruto do item não confere com quantidade × valor unitário.",
  NFE_ISSUE_TAX_AMOUNT_MISMATCH: "O valor do tributo não confere com base × alíquota.",
  NFE_ISSUE_TOTAL_MISMATCH: "Os totais não conferem com a soma dos itens.",
  NFE_ISSUE_PAYMENT_UNSUPPORTED: "Forma de pagamento fora do recorte aceito nesta versão.",
  NFE_ISSUE_PAYMENT_MISMATCH: "Os pagamentos não somam o valor da nota.",
  NFE_JUSTIFICATION_INVALID:
    "Justificativa inválida: use de 15 a 255 caracteres do leiaute, sem caracteres de controle.",
  NFE_ISSUANCE_NOT_CANCELLABLE: "Só uma NF-e autorizada pode ser cancelada.",
  NFE_CANCEL_DEADLINE_EXPIRED:
    "O prazo de cancelamento da NF-e, de 24 horas desde a autorização, terminou.",
  NFE_EVENT_TRANSPORT_UNAVAILABLE:
    "O autorizador que decidiu esta emissão não atende mais a empresa.",
  NFE_VOIDING_INVALID: "Série fora de 0 a 889 ou faixa de números inválida.",
  NFE_VOIDING_RANGE_TOO_LARGE: "A faixa passa do limite de números por inutilização.",
  NFE_VOIDING_NUMBER_UNKNOWN: "A faixa tem número que a plataforma não reservou para esta empresa.",
  NFE_VOIDING_NUMBER_NOT_VOIDABLE:
    "Só o número de uma emissão rejeitada pode ser inutilizado; denegada, autorizada ou em processamento, não.",
  NFE_VOIDING_NUMBER_PENDING: "O número já está numa inutilização pendente ou homologada.",
  NFE_VOIDING_RANGE_MIXED: "A faixa mistura emitentes ou autorizadores diferentes.",
  METHOD_NOT_ALLOWED: "Método HTTP não suportado pela API.",
};

/**
 * The message of each cause (#660). `field` passed `publicField`: a dotted path the server chose
 * or, for an unknown or repeated name, the caller's name within the same narrow pattern.
 */
const reasonMessages: Record<PublicErrorReason, (field: string | undefined) => string> = {
  MALFORMED_JSON: () => "O corpo não é JSON válido em UTF-8.",
  UNSUPPORTED_MEDIA_TYPE: () => "Envie o corpo como JSON, com Content-Type: application/json.",
  BODY_REQUIRED: () => "O corpo do pedido é obrigatório nesta rota.",
  BODY_TOO_LARGE: () =>
    "O corpo JSON passa do limite da rota: 16 KiB, ou 256 KiB na emissão de NF-e.",
  URL_TOO_LONG: () => "O endereço do pedido passa do limite de 8.192 caracteres.",
  IDEMPOTENCY_KEY_REQUIRED: () => "Informe o cabeçalho Idempotency-Key nesta escrita.",
  IDEMPOTENCY_KEY_INVALID: () =>
    "Idempotency-Key fora do formato da rota: até 128 caracteres ASCII visíveis; nos webhooks, de 8 a 128 letras, dígitos, _ ou -.",
  DUPLICATE_PARAMETER: (field) => named("Parâmetro de consulta repetido", field),
  UNKNOWN_PARAMETER: (field) => named("Parâmetro de consulta desconhecido", field),
  UNKNOWN_FIELD: (field) => named("Campo desconhecido no corpo", field),
  REQUIRED: (field) => named("Campo obrigatório ausente", field),
  INVALID_TYPE: (field) => named("Tipo de valor inválido", field),
  INVALID_FORMAT: (field) => named("Valor fora do formato", field),
  INVALID_VALUE: (field) => named("Valor não aceito", field),
  BELOW_MINIMUM: (field) => named("Valor abaixo do mínimo", field),
  ABOVE_MAXIMUM: (field) => named("Valor acima do máximo", field),
  ENVIRONMENT_REQUIRED: () => "Informe o cabeçalho X-Environment: sandbox ou production.",
  ENVIRONMENT_UNKNOWN: () => "X-Environment aceita só sandbox ou production.",
  UNKNOWN_ROUTE: () => "Rota não encontrada.",
  SCOPE_NOT_GRANTED: () =>
    "A concessão da empresa ao projeto não tem o escopo desta operação. Confira o acesso no painel, em Empresas e acesso; se a chave também não tiver o escopo, gere outra.",
};
const named = (text: string, field: string | undefined) =>
  field ? `${text}: ${field}.` : `${text}.`;
const reasonSet: ReadonlySet<string> = new Set(publicErrorReasons);

/** Internal codes that reach the public vocabulary under another code and their own message. */
/** `field` and `missing` are fixed by the alias, never copied from the domain error. */
const aliases: Record<
  string,
  {
    code: string;
    status: number;
    message: string;
    /** Only for a refusal that ends by itself; the others stay `false`. */
    retryable?: boolean;
    field?: string;
    missing?: string[];
  }
> = {
  // #402: past the limits of one rendering (100 event versions, 20 distinct cancellations).
  DANFE_EVIDENCE_LIMIT: {
    code: "DANFE_UNAVAILABLE",
    status: 409,
    message:
      "O documento tem eventos demais para gerar o DANFE (mais de 100 versões de evento ou de 20 cancelamentos distintos). Baixe o XML original e os eventos.",
  },
  CAPACITY_INVENTORY_REQUIRED: {
    code: "SCOPE_DENIED",
    status: 403,
    message:
      "O inventário de capacidade desta organização precisa ser concluído. Solicite a conferência à Freecorps.",
  },
  QUOTA_EXCEEDED: {
    code: "RATE_LIMITED",
    status: 429,
    message:
      "Cota do plano atingida. Um proprietário ou administrador confere o consumo e muda o plano no painel, em Uso e plano, ou, no Personalizado, com o suporte. Documentos e exportações autorizadas continuam disponíveis.",
  },
  // #1146: a state, not a rate. No `Retry-After`, because nobody knows when an export ends.
  EXPORTS_RUNNING: {
    code: "RATE_LIMITED",
    status: 429,
    retryable: true,
    message:
      "A organização já tem duas exportações em andamento. Espere uma delas terminar, ou revogue uma, antes de pedir outra.",
  },
  PLAN_INACTIVE: {
    code: "SCOPE_DENIED",
    status: 403,
    message:
      "Plano fora da vigência. Um proprietário ou administrador renova ou contrata o plano no painel, em Uso e plano, ou, no Personalizado, com o suporte. Documentos e exportações autorizadas continuam disponíveis.",
  },
  // #586: past the effect of new terms of use, an organization that has not accepted them creates
  // no new command. Same public answer as a plan out of its term.
  TERMS_OF_USE_REQUIRED: {
    code: "SCOPE_DENIED",
    status: 403,
    message:
      "A organização precisa aceitar os termos de uso em vigor para criar operações novas. Um proprietário aceita no painel. Documentos e exportações autorizadas continuam disponíveis.",
  },
  // #429: a production capture needs a plan with finite quotas; #708: the Sandbox plan brings
  // nothing into Production. Same public answer as a plan out of its term; documents already
  // received stay available.
  PLAN_REQUIRED: {
    code: "SCOPE_DENIED",
    status: 403,
    message:
      "Esta operação exige um plano atribuído com cotas explícitas. No Sandbox, o plano Sandbox serve, e o proprietário o ativa, se disponível; a Produção exige um plano pago. Um proprietário ou administrador contrata o plano no painel, em Uso e plano.",
  },
  // Added after the contract's 6.0.0: the public enum stays as it was, and the REST answer is the
  // route refusal it already documents, with a message of its own (ISSUANCE.md, Grupo IBSCBS).
  ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED: {
    code: "NFSE_ROUTE_UNSUPPORTED",
    status: 409,
    message:
      "Esta exportação já exige o grupo IBS/CBS, e a plataforma ainda não emite a classificação de exportação.",
  },
  // #1374: the layout of the route refuses a CNPJ with letters. As above, the documented route
  // refusal with a message of its own.
  ISSUANCE_ISSUER_CNPJ_UNSUPPORTED: {
    code: "NFSE_ROUTE_UNSUPPORTED",
    status: 409,
    message:
      "O leiaute da NFS-e deste ambiente ainda só aceita CNPJ numérico, e o do prestador tem letras. Nenhum número de DPS foi reservado.",
  },
  ISSUANCE_TAKER_CNPJ_UNSUPPORTED: {
    code: "NFSE_ROUTE_UNSUPPORTED",
    status: 409,
    field: "taker.document",
    message:
      "O leiaute da NFS-e deste ambiente ainda só aceita CNPJ numérico, e o do tomador tem letras. Nenhum número de DPS foi reservado.",
  },
  // #815, after the contract's 9.0.0: refusals by the municipal parameters the probe read, with
  // the codes the REST already documents for the rate and the profile (ISSUANCE.md).
  ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH: {
    code: "ISSUANCE_ISS_RATE_INVALID",
    status: 400,
    field: "issRate",
    message:
      "A alíquota de ISS não confere com a que o município parametrizou na Sefin Nacional para o serviço na competência.",
  },
  NFSE_MUNICIPAL_CODE_UNKNOWN: {
    code: "NFSE_ROUTE_PROFILE_INCOMPLETE",
    status: 409,
    missing: ["cTribMun"],
    message:
      "O município não parametrizou na Sefin Nacional o código de tributação municipal da atividade. Corrija o perfil NFS-e.",
  },
  // #970: a reason the municipality of the channel does not register, with the code the REST
  // already documents for the cancellation reason.
  CANCEL_REASON_NOT_ACCEPTED: {
    code: "CANCEL_REASON_INVALID",
    status: 400,
    field: "reasonCode",
    message:
      "Campinas não aceita o motivo 1 (erro na emissão). Use 2 para serviço não prestado ou 9 para emissão em duplicidade.",
  },
  REFERENCE_VERSION_UNAVAILABLE: {
    code: "NOT_FOUND",
    status: 404,
    message: "Versão de referência não encontrada.",
  },
};

const statuses: Record<string, number> = publicErrorStatus;

/**
 * Maps an error to its public DTO. `notFound` is the domain's wording for `NOT_FOUND`
 * ("Operação não encontrada."), so each route names what it did not find.
 */
export function publicError(error: unknown, notFound = "Recurso não encontrado."): PublicError {
  const data: unknown = error instanceof ConvexError ? error.data : null;
  const raw =
    data && typeof data === "object" && "code" in data && typeof data.code === "string"
      ? data.code
      : null;
  const alias = raw !== null && Object.hasOwn(aliases, raw) ? aliases[raw] : undefined;
  if (alias)
    return {
      status: alias.status,
      error: {
        code: alias.code,
        message: alias.message,
        retryable: alias.retryable ?? false,
        ...(alias.field ? { field: alias.field } : {}),
        ...(alias.missing ? { missing: alias.missing } : {}),
      },
    };
  const code = raw !== null && Object.hasOwn(statuses, raw) ? raw : "UNAVAILABLE";
  // Only a server-chosen dotted path, never free text from the domain error.
  const field =
    code !== "UNAVAILABLE" &&
    data &&
    typeof data === "object" &&
    "field" in data &&
    publicField(data.field)
      ? data.field
      : undefined;
  const reason =
    code !== "UNAVAILABLE" &&
    data &&
    typeof data === "object" &&
    "reason" in data &&
    typeof data.reason === "string" &&
    reasonSet.has(data.reason)
      ? (data.reason as PublicErrorReason)
      : undefined;
  const missing =
    code === "NFSE_ROUTE_PROFILE_INCOMPLETE" &&
    data &&
    typeof data === "object" &&
    "missing" in data &&
    Array.isArray(data.missing) &&
    data.missing.length <= 10 &&
    data.missing.every((item) => typeof item === "string" && /^[A-Za-z]{1,40}$/.test(item))
      ? (data.missing as string[])
      : undefined;
  const nextAllowedAt =
    code === "SOURCE_COOLDOWN" &&
    data &&
    typeof data === "object" &&
    "nextAllowedAt" in data &&
    Number.isSafeInteger(data.nextAllowedAt) &&
    (data.nextAllowedAt as number) >= 0
      ? (data.nextAllowedAt as number)
      : undefined;
  return {
    status: statuses[code]!,
    error: {
      code,
      message: reason
        ? reasonMessages[reason](field)
        : code === "NOT_FOUND"
          ? notFound
          : (messages[code] ?? fallback),
      retryable: (retryablePublicErrors as readonly string[]).includes(code),
      ...(reason ? { reason } : {}),
      ...(field ? { field } : {}),
      ...(missing ? { missing } : {}),
      ...(nextAllowedAt !== undefined ? { nextAllowedAt } : {}),
    },
  };
}

/** The JSON error body every REST transport answers with, `X-Request-Id` included. */
export function errorJson(
  requestId: string,
  { status, error }: PublicError,
  headers: Record<string, string> = {},
) {
  return Response.json(
    { error, requestId },
    {
      status,
      headers: { ...headers, "X-Request-Id": requestId, "Cache-Control": "no-store" },
    },
  );
}

/**
 * Refuses a missing or malformed `Idempotency-Key`. Each domain checks the key at its own point,
 * after access, so the cause names the refusal the domain chose (#660).
 */
export function denyIdempotencyKey(key: string): never {
  throw new ConvexError({
    code: "INVALID_REQUEST",
    reason: key ? "IDEMPOTENCY_KEY_INVALID" : "IDEMPOTENCY_KEY_REQUIRED",
  });
}

/** A transport refusal decided before the domain runs: same vocabulary, no domain context. */
export const refusal = (
  code: string,
  detail: { reason?: PublicErrorReason; field?: string } = {},
) => publicError(new ConvexError({ code, ...detail }));
