import type * as External from "@freecorps/contracts/external";
import { webhookEvents, webhookToleranceMs } from "@freecorps/contracts/webhooks";
import openapi from "../../../../docs/v1.0/openapi.json";
import { methodOf, resourceOf, skippedTransfers } from "../../../../scripts/lib/sdk-resources.mjs";

// The guides name real operations. Reading them from the versioned OpenAPI
// keeps the copy honest: a renamed operation fails the build instead of
// quietly shipping a stale example. `.server` keeps this module, and the
// 500 KB OpenAPI it imports, out of the browser bundle: only route loaders,
// which run at build time, read it.
type Parameter = { in: string; name: string; schema?: { maximum?: number; enum?: string[] } };
type Operation = {
  operationId: string;
  parameters?: Parameter[];
  "x-scope"?: string;
  "x-retry-policy"?: string;
};
type OpenApi = {
  info: { version: string };
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: { Error: ErrorSchema } };
};
type ErrorSchema = {
  properties: { error: { properties: { code: { enum: string[] }; reason: { enum: string[] } } } };
};

const api = openapi as unknown as OpenApi;

export const contractVersion = api.info.version;

// The SDK method of each operation, by the same rules that generate packages/sdk/src/resources.ts.
// `uploadImport` is the client's own `upload`; `downloadExportPart` has no method.
function sdkMethod(operationId: string, path: string) {
  if (operationId === "uploadImport") return "client.upload";
  if (skippedTransfers.has(operationId)) return null;
  const resource = resourceOf(path);
  return `client.${resource}.${methodOf(operationId, resource)}`;
}

export const operations = Object.entries(api.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, op]) => ({
    method: method.toUpperCase(),
    path,
    operationId: op.operationId,
    sdkMethod: sdkMethod(op.operationId, path),
    scope: op["x-scope"] ?? "-",
    retry: op["x-retry-policy"] ?? "-",
    pageLimit: op.parameters?.find((p) => p.in === "query" && p.name === "limit")?.schema?.maximum,
  })),
);

export const environments = Array.from(
  new Set(
    Object.values(api.paths).flatMap((methods) =>
      Object.values(methods).flatMap(
        (op) => op.parameters?.find((p) => p.name === "X-Environment")?.schema?.enum ?? [],
      ),
    ),
  ),
);

const pageLimits = operations.flatMap((op) => (op.pageLimit ? [op.pageLimit] : []));
export const largestPage = Math.max(...pageLimits);
export const smallestPage = Math.min(...pageLimits);

// Each public error code needs its HTTP status and a sentence for integrators.
// The mapped type fails type checking when the contract gains a code or
// changes a status. The import is type-only: the build loads this module in
// Node, outside the bundler, and must not execute the zod contract.
type Code = keyof typeof External.publicErrorStatus;
const errorMeaning: { [K in Code]: [(typeof External.publicErrorStatus)[K], string] } = {
  INVALID_API_KEY: [401, "Chave ausente, inválida, revogada, expirada ou de projeto desativado."],
  SCOPE_DENIED: [403, "A chave ou a concessão da empresa não inclui o escopo da operação."],
  ENVIRONMENT_DENIED: [
    403,
    "O header X-Environment não é o ambiente da chave, faltou ou é desconhecido (nos dois últimos, `reason` diz qual). Também vem com o header certo: quando o ambiente não atende nenhuma empresa da chave, quando não oferece a operação para a empresa ou quando o ID é de um recurso do outro ambiente. Conforme a rota e a empresa, esses casos respondem outro código, como NOT_FOUND.",
  ],
  NOT_FOUND: [
    404,
    "Recurso inexistente ou fora do alcance desta chave. Não revela qual dos dois, e vale também para listas e tabelas de referência. Em qualquer rota, `reason` `SCOPE_NOT_GRANTED` diz que a chave alcança a empresa, mas a concessão dela ao projeto não tem o escopo da operação.",
  ],
  INVALID_REQUEST: [
    400,
    "Corpo, headers ou parâmetros fora do schema da operação; `reason` diz a causa e `field`, o campo.",
  ],
  INVALID_QUERY: [400, "Query com campo desconhecido, repetido ou valor inválido."],
  INVALID_CURSOR: [400, "Cursor alterado, expirado ou de outra consulta. Recomece a paginação."],
  INVALID_PAGINATION: [400, "Limite de página fora do intervalo aceito pela rota."],
  IDEMPOTENCY_CONFLICT: [409, "A mesma Idempotency-Key já foi usada com outro conteúdo."],
  RATE_LIMITED: [
    429,
    "Limite de chamadas, limite por ação, duas exportações em andamento ou cota do plano. Respeite Retry-After quando vier; com retryable falso, repetir não adianta.",
  ],
  UNAVAILABLE: [
    503,
    "Indisponibilidade temporária. Repita com backoff; o pedido pode ter sido aceito.",
  ],
  INVALID_FILE: [400, "Arquivo malformado ou diferente do declarado na reserva."],
  FILE_TOO_LARGE: [
    413,
    "Arquivo de importação acima de 2 MiB, ou corpo JSON acima do limite nas rotas de webhook (8 KiB) e no reprocessamento de um documento (1 KiB).",
  ],
  UPLOAD_EXPIRED: [409, "Ticket ou reserva vencidos antes do envio ou da confirmação."],
  ALREADY_ACCEPTED: [409, "O arquivo já foi aceito. Consulte a importação; nada foi desfeito."],
  ORIGINAL_UNAVAILABLE: [404, "Não há original disponível para download neste artefato."],
  DANFE_UNAVAILABLE: [
    409,
    "O documento não tem DANFE: só a NF-e modelo 55 com o XML completo, aceito pelo gerador, tem. Baixe o XML original.",
  ],
  OPERATION_CONFLICT: [409, "O estado atual da operação não permite essa ação."],
  RECONCILIATION_REQUIRED: [
    409,
    "O resultado de uma tentativa anterior é incerto. A operação aguarda reconciliação.",
  ],
  ATTEMPTS_EXHAUSTED: [409, "A operação esgotou as tentativas automáticas e ficou pausada."],
  RECOVERY_BUDGET_EXHAUSTED: [
    409,
    "A recuperação automática esgotou seu orçamento e ficou pausada.",
  ],
  ACCESS_REVOKED: [409, "A concessão mudou depois do pedido. A ação não foi executada."],
  ENDPOINT_LIMIT: [409, "A empresa já tem o máximo de destinos de webhook neste ambiente."],
  ENDPOINT_CHANGED: [409, "O destino mudou desde a versão informada. Releia e tente de novo."],
  ROTATION_IN_PROGRESS: [409, "Já existe uma rotação de segredo em coexistência."],
  ORGANIZATION_ARCHIVED: [
    409,
    "Organização em arquivo econômico: dados fiscais e novas operações esperam a reativação. Não é falta de permissão.",
  ],
  COMPANY_ARCHIVED: [
    409,
    "Empresa arquivada: não recebe operações novas; leituras, exportações, cancelamentos e inutilizações seguem. Um proprietário ou administrador a reativa no painel.",
  ],
  STREAM_CONFLICT: [409, "A captura desta empresa e ambiente já tem outro responsável."],
  CAPTURE_PAUSED: [409, "A captura está pausada."],
  SOURCE_COOLDOWN: [
    409,
    "A Receita só aceita a próxima consulta depois de um intervalo. Retome a partir de error.nextAllowedAt, sem repetir em laço.",
  ],
  CERTIFICATE_UNAVAILABLE: [409, "Não há certificado ativo e válido para a captura ou a emissão."],
  CAPTURE_DEMONSTRATION_DENIED: [400, "Empresas de demonstração não usam captura autorizada."],
  CAPTURE_COMPANY_UNSUPPORTED: [
    400,
    "A captura de CT-e precisa de CNPJ numérico e da UF no endereço da empresa.",
  ],
  ISSUANCE_PRODUCTION_DISABLED: [403, "A emissão real não está ativa para a empresa."],
  ISSUANCE_DEMONSTRATION_DENIED: [400, "Empresas de demonstração não emitem NFS-e nem NF-e."],
  NFSE_PROFILE_REQUIRED: [409, "A empresa ainda não tem perfil NFS-e."],
  NFSE_ACTIVITY_NOT_FOUND: [400, "A atividade não está no perfil NFS-e vigente."],
  NFSE_ROUTE_UNSUPPORTED: [
    409,
    "Sem canal de emissão suportado para município, regime e data, exportação que já exige o grupo IBS/CBS, ou CNPJ com letras num ambiente cujo leiaute só aceita o numérico.",
  ],
  NFSE_ROUTE_PROFILE_INCOMPLETE: [
    409,
    "O canal do município ou o IBS/CBS exige dados ausentes do perfil, ou o município não parametrizou o cTribMun da atividade.",
  ],
  ISSUANCE_FIELD_INVALID: [400, "Campo do pedido inválido; `field` indica qual."],
  ISSUANCE_TAKER_DOCUMENT_INVALID: [400, "CPF ou CNPJ do tomador com dígito inválido."],
  ISSUANCE_TAKER_NIF_INVALID: [
    400,
    "Tomador estrangeiro leva o NIF ou o motivo da ausência, exatamente um dos dois.",
  ],
  ISSUANCE_TAKER_INVALID: [400, "Mercado interno exige tomador nacional."],
  ISSUANCE_EXPORT_TAKER_REQUIRED: [400, "Exportação exige tomador estrangeiro."],
  ISSUANCE_EXPORT_CURRENCY_REQUIRED: [400, "Exportação exige moeda estrangeira."],
  ISSUANCE_CURRENCY_INVALID: [400, "Mercado interno exige valor em BRL."],
  ISSUANCE_CURRENCY_UNSUPPORTED: [400, "Moeda fora de BRL, USD, CAD, EUR e GBP."],
  ISSUANCE_AMOUNT_INVALID: [400, "Valor não positivo ou com mais de duas casas."],
  ISSUANCE_ISS_RATE_INVALID: [
    400,
    "Alíquota de ISS fora de (0, 5], com mais de quatro casas ou diferente da que o município parametrizou na Sefin Nacional.",
  ],
  ISSUANCE_ISS_RATE_REQUIRED: [400, "Não optante ou retenção exigem alíquota de ISS."],
  ISSUANCE_ISS_RATE_NOT_ALLOWED: [400, "Optante do Simples sem retenção não informa alíquota."],
  ISSUANCE_ISS_NOT_LEVIED: [400, "Exportação de serviço não tem ISS."],
  ISSUANCE_WITHHOLDING_INVALID: [400, "Retenção na exportação ou com tomador CPF."],
  ISSUANCE_COMPETENCE_INVALID: [400, "Competência fora de AAAA-MM."],
  ISSUANCE_COMPETENCE_FUTURE: [400, "Competência posterior ao mês da emissão."],
  ISSUANCE_DATE_INVALID: [400, "Data de emissão ou da fatura fora de AAAA-MM-DD."],
  ISSUANCE_DATE_FUTURE: [400, "Data de emissão ou da fatura futura."],
  ISSUANCE_INVOICE_DATE_REQUIRED: [400, "A regra de câmbio usa a data da fatura e ela faltou."],
  ISSUANCE_INVOICE_DATE_NOT_ALLOWED: [400, "Data da fatura fora de exportação com essa regra."],
  ISSUANCE_ISSUER_EMAIL_REQUIRED: [400, "Sem e-mail do prestador no pedido nem no perfil NFS-e."],
  DPS_NUMBER_EXHAUSTED: [409, "A série DPS chegou ao último número."],
  NFE_ISSUANCE_PRODUCTION_UNAVAILABLE: [
    403,
    "A emissão de NF-e só existe no sandbox nesta versão.",
  ],
  NFE_PROFILE_REQUIRED: [409, "A empresa ainda não tem perfil NF-e no painel."],
  NFE_PROFILE_INVALID: [409, "O perfil NF-e da empresa não confere com o cadastro."],
  NFE_AUTHORIZER_UF_UNSUPPORTED: [
    409,
    "A empresa habilitada para a homologação da SEFAZ é de uma UF sem autorizador na plataforma.",
  ],
  NFE_NUMBER_EXHAUSTED: [409, "A série NF-e chegou ao último número."],
  NFE_JUSTIFICATION_INVALID: [
    400,
    "Justificativa do cancelamento ou da inutilização fora de 15 a 255 caracteres ou com caractere não aceito.",
  ],
  NFE_ISSUANCE_NOT_CANCELLABLE: [409, "Só uma NF-e autorizada pode ser cancelada."],
  NFE_CANCEL_DEADLINE_EXPIRED: [
    409,
    "Passaram as 24 horas da autorização: a NF-e não se cancela mais.",
  ],
  NFE_EVENT_TRANSPORT_UNAVAILABLE: [
    409,
    "O autorizador que decidiu a emissão deixou de atender a empresa: ela saiu da homologação da SEFAZ.",
  ],
  NFE_VOIDING_INVALID: [400, "Série fora de 0 a 889 ou faixa de números inválida na inutilização."],
  NFE_VOIDING_RANGE_TOO_LARGE: [400, "A faixa de inutilização passa de 20 números."],
  NFE_VOIDING_NUMBER_UNKNOWN: [409, "Um número da faixa não tem emissão nesta empresa."],
  NFE_VOIDING_NUMBER_NOT_VOIDABLE: [
    409,
    "Só o número de uma emissão rejeitada se inutiliza; autorizada, denegada, cancelada ou já inutilizada, não.",
  ],
  NFE_VOIDING_NUMBER_PENDING: [409, "O número já tem uma inutilização em andamento."],
  NFE_VOIDING_RANGE_MIXED: [409, "A faixa mistura emitentes ou autorizadores diferentes."],
  NFE_ISSUE_FIELD_INVALID: [400, "Campo do pedido de NF-e inválido."],
  NFE_ISSUE_TEXT_INVALID: [400, "Texto do pedido de NF-e com caractere ou tamanho não aceito."],
  NFE_ISSUE_VALUE_INVALID: [
    400,
    "Valor decimal do pedido de NF-e fora do formato ou da escala, ou zero onde o campo deve ser omitido.",
  ],
  NFE_ISSUE_CNPJ_INVALID: [400, "CNPJ com dígito verificador inválido no pedido de NF-e."],
  NFE_ISSUE_STATE_INVALID: [400, "UF desconhecida no pedido de NF-e."],
  NFE_ISSUE_CITY_STATE_MISMATCH: [400, "O código IBGE do município não pertence à UF informada."],
  NFE_ISSUE_GTIN_INVALID: [400, "GTIN com dígito verificador inválido."],
  NFE_ISSUE_OPERATION_UNSUPPORTED: [400, "Operação de NF-e fora do recorte aceito nesta versão."],
  NFE_ISSUE_GROUP_UNSUPPORTED: [400, "Grupo tributário fora do recorte aceito nesta versão."],
  NFE_ISSUE_ITEM_TOTAL_MISMATCH: [
    400,
    "O valor do item não confere com quantidade × valor unitário.",
  ],
  NFE_ISSUE_TAX_AMOUNT_MISMATCH: [400, "O valor do tributo não confere com base × alíquota."],
  NFE_ISSUE_TOTAL_MISMATCH: [400, "Os totais não conferem com a soma dos itens."],
  NFE_ISSUE_PAYMENT_UNSUPPORTED: [
    400,
    "Forma de pagamento fora do recorte aceito nesta versão, como cartão e PIX.",
  ],
  NFE_ISSUE_PAYMENT_MISMATCH: [400, "Os pagamentos não somam o valor da nota."],
  CANCEL_REASON_INVALID: [
    400,
    "Justificativa com menos de 15 ou mais de 255 caracteres, ou motivo 1 em nota do canal de Campinas.",
  ],
  ISSUANCE_NOT_CANCELLABLE: [409, "Só uma NFS-e autorizada pode ser cancelada."],
  ISSUANCE_TRANSPORT_CHANGED: [409, "O cancelamento precisa do transporte que autorizou a nota."],
  METHOD_NOT_ALLOWED: [
    405,
    "Método que o endereço público da API não encaminha, como DELETE ou PUT; sai com o cabeçalho Allow.",
  ],
};

// Each cause (`error.reason`, #660) needs a sentence too; the mapped type fails type checking
// when the contract gains one.
const reasonMeaning: { [K in External.PublicErrorReason]: string } = {
  MALFORMED_JSON: "O corpo não é JSON válido em UTF-8.",
  UNSUPPORTED_MEDIA_TYPE: "O corpo não é JSON e o Content-Type declara outro formato.",
  BODY_REQUIRED: "A rota exige corpo e o pedido veio sem corpo.",
  BODY_TOO_LARGE: "O corpo JSON passa de 16 KiB, ou de 256 KiB na emissão de NF-e.",
  URL_TOO_LONG: "O endereço passa de 8.192 caracteres.",
  IDEMPOTENCY_KEY_REQUIRED: "Escrita sem o header Idempotency-Key.",
  IDEMPOTENCY_KEY_INVALID: "Idempotency-Key fora do formato da rota.",
  DUPLICATE_PARAMETER: "Parâmetro de consulta repetido; `field` diz qual.",
  UNKNOWN_PARAMETER: "Parâmetro de consulta que a rota não aceita; `field` diz qual.",
  UNKNOWN_FIELD: "Campo do corpo que a rota não aceita; `field` diz qual.",
  REQUIRED: "Campo ou parâmetro obrigatório ausente.",
  INVALID_TYPE: "Valor de tipo errado, como texto onde se espera número.",
  INVALID_FORMAT: "Valor fora do formato, como CNPJ, código ou hash com dígitos a menos.",
  INVALID_VALUE: "Valor fora da lista aceita, como um evento de webhook desconhecido.",
  BELOW_MINIMUM: "Número, texto ou lista abaixo do mínimo, como `files` vazio.",
  ABOVE_MAXIMUM: "Número, texto ou lista acima do máximo, como `limit` acima do teto.",
  ENVIRONMENT_REQUIRED: "Pedido sem o header X-Environment.",
  ENVIRONMENT_UNKNOWN: "X-Environment diferente de sandbox e production.",
  UNKNOWN_ROUTE: "Caminho ou método que não é rota da API.",
  SCOPE_NOT_GRANTED:
    "A concessão da empresa ao projeto não tem o escopo da operação. Inclua-o no painel, em Empresas e acesso; se a chave também não tiver o escopo, gere outra.",
};

// The codes the API answers with `retryable: true`. Typed against the contract's list, so a code
// added there or removed from here fails type checking instead of mislabeling the table.
const retryable: Record<External.RetryablePublicError, true> = {
  UNAVAILABLE: true,
  RATE_LIMITED: true,
  SOURCE_COOLDOWN: true,
};

const declaredCodes = api.components.schemas.Error.properties.error.properties.code.enum;
export const errors = declaredCodes.map((code) => {
  if (!(code in errorMeaning)) throw new Error(`Código de erro sem descrição: ${code}`);
  const [status, meaning] = errorMeaning[code as Code];
  return { code, status, meaning, retryable: code in retryable };
});

const declaredReasons = api.components.schemas.Error.properties.error.properties.reason.enum;
export const reasons = declaredReasons.map((reason) => {
  if (!(reason in reasonMeaning)) throw new Error(`Causa de erro sem descrição: ${reason}`);
  return { reason, meaning: reasonMeaning[reason as External.PublicErrorReason] };
});

export const events = webhookEvents;
export const toleranceMinutes = webhookToleranceMs / 60_000;

// What a page marked `contract: true` receives from its loader. The MDX
// components render from this object (see components/contract.tsx).
export const contractData = () => ({
  version: contractVersion,
  operations,
  environments,
  smallestPage,
  largestPage,
  errors,
  reasons,
  events: [...events],
  toleranceMinutes,
});
export type ContractData = ReturnType<typeof contractData>;
