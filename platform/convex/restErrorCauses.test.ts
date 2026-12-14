import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { errorResponse } from "../../packages/contracts/src/external";
import { internal } from "./_generated/api";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { platformTest } from "../../tests/helpers/platform";
import { undeclaredError } from "../../tests/helpers/declared-errors";

// #660: each refusal of the REST transport says its cause in `error.reason` (and the field in
// `error.field`), keeps the `code` and status clients already read, and answers the same
// `{ error, requestId }` body, unknown routes included.

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  for (const [k, v] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5200",
    CONVEX_SITE_URL: "http://127.0.0.1:3259",
    BETTER_AUTH_SECRET: "synthetic-transport-secret-offline",
    FNFE_WEBHOOK_MASTER_KEY: "ab".repeat(32),
  }))
    vi.stubEnv(k, v);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const secret = `fnfe_${"a".repeat(43)}`;
const file = { name: "a.xml", size: 10, sha256: "a".repeat(64) };
const endpoint = { name: "Receptor", url: "https://receiver.example.com/hook" };

type Request = {
  path: string;
  method?: string;
  body?: BodyInit;
  /** Headers over the defaults; `null` removes one. */
  headers?: Record<string, string | null>;
};
type Case = {
  name: string;
  request: (companyId: string) => Request;
  status: number;
  code: string;
  reason: string;
  field?: string;
  message: string;
};
const json = (value: unknown) => JSON.stringify(value);

const cases: Case[] = [
  {
    name: "JSON quebrado",
    request: () => ({ path: "/v1/imports", method: "POST", body: "{" }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "MALFORMED_JSON",
    message: "O corpo não é JSON válido em UTF-8.",
  },
  {
    name: "UTF-8 inválido",
    request: () => ({
      path: "/v1/imports",
      method: "POST",
      body: new Uint8Array([0x7b, 0xff, 0x7d]),
    }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "MALFORMED_JSON",
    message: "O corpo não é JSON válido em UTF-8.",
  },
  {
    name: "corpo ausente",
    request: () => ({ path: "/v1/imports", method: "POST" }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "BODY_REQUIRED",
    message: "O corpo do pedido é obrigatório nesta rota.",
  },
  {
    name: "Content-Type errado",
    request: (companyId) => ({
      path: "/v1/imports",
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `companyId=${companyId}`,
    }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "UNSUPPORTED_MEDIA_TYPE",
    message: "Envie o corpo como JSON, com Content-Type: application/json.",
  },
  {
    name: "corpo de 2 MB",
    request: () => ({ path: "/v1/imports", method: "POST", body: "x".repeat(2_000_000) }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "BODY_TOO_LARGE",
    message: "O corpo JSON passa do limite de 16 KiB.",
  },
  {
    name: "Idempotency-Key ausente",
    request: (companyId) => ({
      path: "/v1/imports",
      method: "POST",
      headers: { "Idempotency-Key": null },
      body: json({ companyId, files: [file] }),
    }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "IDEMPOTENCY_KEY_REQUIRED",
    message: "Informe o cabeçalho Idempotency-Key nesta escrita.",
  },
  {
    name: "Idempotency-Key fora do formato da rota",
    request: (companyId) => ({
      path: "/v1/imports",
      method: "POST",
      headers: { "Idempotency-Key": "x".repeat(129) },
      body: json({ companyId, files: [file] }),
    }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "IDEMPOTENCY_KEY_INVALID",
    message:
      "Idempotency-Key fora do formato da rota: até 128 caracteres ASCII visíveis; nos webhooks, de 8 a 128 letras, dígitos, _ ou -.",
  },
  {
    name: "limit acima do teto",
    request: (companyId) => ({ path: `/v1/documents?companyId=${companyId}&limit=500` }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "ABOVE_MAXIMUM",
    field: "limit",
    message: "Valor acima do máximo: limit.",
  },
  {
    name: "limit não numérico",
    request: (companyId) => ({ path: `/v1/documents?companyId=${companyId}&limit=abc` }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "INVALID_TYPE",
    field: "limit",
    message: "Tipo de valor inválido: limit.",
  },
  {
    name: "parâmetro de consulta desconhecido",
    request: (companyId) => ({ path: `/v1/documents?companyId=${companyId}&foo=1` }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "UNKNOWN_PARAMETER",
    field: "foo",
    message: "Parâmetro de consulta desconhecido: foo.",
  },
  {
    name: "parâmetro de consulta repetido",
    request: (companyId) => ({
      path: `/v1/documents?companyId=${companyId}&companyId=${companyId}`,
    }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "DUPLICATE_PARAMETER",
    field: "companyId",
    message: "Parâmetro de consulta repetido: companyId.",
  },
  {
    name: "data em texto no filtro, que espera epoch ms",
    request: (companyId) => ({ path: `/v1/documents?companyId=${companyId}&from=2026-13-01` }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "INVALID_TYPE",
    field: "from",
    message: "Tipo de valor inválido: from.",
  },
  {
    name: "companyId ausente",
    request: () => ({ path: "/v1/documents" }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "REQUIRED",
    field: "companyId",
    message: "Campo obrigatório ausente: companyId.",
  },
  {
    name: "campo com nome errado",
    request: (companyId) => ({
      path: "/v1/imports",
      method: "POST",
      body: json({ companyID: companyId, files: [file] }),
    }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "UNKNOWN_FIELD",
    field: "companyID",
    message: "Campo desconhecido no corpo: companyID.",
  },
  {
    name: "files vazio",
    request: (companyId) => ({
      path: "/v1/imports",
      method: "POST",
      body: json({ companyId, files: [] }),
    }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "BELOW_MINIMUM",
    field: "files",
    message: "Valor abaixo do mínimo: files.",
  },
  {
    name: "sha256 curto",
    request: (companyId) => ({
      path: "/v1/imports",
      method: "POST",
      body: json({ companyId, files: [{ ...file, sha256: "abc" }] }),
    }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "INVALID_FORMAT",
    field: "files.0.sha256",
    message: "Valor fora do formato: files.0.sha256.",
  },
  {
    name: "evento de webhook desconhecido",
    request: (companyId) => ({
      path: "/v1/webhook-endpoints",
      method: "POST",
      headers: { "Idempotency-Key": "synthetic-webhook" },
      body: json({ companyId, ...endpoint, events: ["document.unknown"] }),
    }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "INVALID_VALUE",
    field: "events.0",
    message: "Valor não aceito: events.0.",
  },
  {
    name: "código de NCM fora do formato",
    request: (companyId) => ({ path: `/v1/references/ncm/abc?companyId=${companyId}` }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "INVALID_FORMAT",
    field: "code",
    message: "Valor fora do formato: code.",
  },
  {
    name: "CNPJ fora do formato",
    request: (companyId) => ({ path: `/v1/registry/cnpj/123?companyId=${companyId}` }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "INVALID_FORMAT",
    field: "cnpj",
    message: "Valor fora do formato: cnpj.",
  },
  {
    name: "escape inválido no caminho",
    request: (companyId) => ({ path: `/v1/documents/%E0%A4?companyId=${companyId}` }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "INVALID_FORMAT",
    message: "Valor fora do formato.",
  },
  {
    name: "endereço longo demais",
    request: (companyId) => ({
      // A download path outside the contract: the route itself measures the address.
      path: `/v1/documents/${"d".repeat(32)}/original?companyId=${companyId}&x=${"x".repeat(8200)}`,
    }),
    status: 400,
    code: "INVALID_REQUEST",
    reason: "URL_TOO_LONG",
    message: "O endereço do pedido passa do limite de 8.192 caracteres.",
  },
  {
    name: "X-Environment ausente",
    request: (companyId) => ({
      path: `/v1/documents?companyId=${companyId}`,
      headers: { "X-Environment": null },
    }),
    // The code and status stay those of the key's environment refusal; the cause says why.
    status: 403,
    code: "ENVIRONMENT_DENIED",
    reason: "ENVIRONMENT_REQUIRED",
    message: "Informe o cabeçalho X-Environment: sandbox ou production.",
  },
  {
    name: "X-Environment desconhecido",
    request: (companyId) => ({
      path: `/v1/documents?companyId=${companyId}`,
      headers: { "X-Environment": "prod" },
    }),
    status: 403,
    code: "ENVIRONMENT_DENIED",
    reason: "ENVIRONMENT_UNKNOWN",
    message: "X-Environment aceita só sandbox ou production.",
  },
  {
    name: "rota inexistente em /v1/",
    request: () => ({ path: "/v1/nao-existe" }),
    status: 404,
    code: "NOT_FOUND",
    reason: "UNKNOWN_ROUTE",
    message: "Rota não encontrada.",
  },
  {
    name: "caminho desconhecido sob documentos",
    request: (companyId) => ({
      path: `/v1/documents/a/b/c/d?companyId=${companyId}`,
      method: "GET",
    }),
    status: 404,
    code: "NOT_FOUND",
    reason: "UNKNOWN_ROUTE",
    message: "Rota não encontrada.",
  },
  {
    name: "caminho desconhecido sob exportações",
    request: () => ({ path: "/v1/exports/x/y/z/w", method: "GET" }),
    status: 404,
    code: "NOT_FOUND",
    reason: "UNKNOWN_ROUTE",
    message: "Rota não encontrada.",
  },
  {
    name: "caminho desconhecido sob importações",
    request: () => ({ path: "/v1/imports/x/y", method: "GET" }),
    status: 404,
    code: "NOT_FOUND",
    reason: "UNKNOWN_ROUTE",
    message: "Rota não encontrada.",
  },
  {
    name: "caminho desconhecido sob operações",
    request: () => ({ path: "/v1/operations/x/nope", method: "POST", body: "{}" }),
    status: 404,
    code: "NOT_FOUND",
    reason: "UNKNOWN_ROUTE",
    message: "Rota não encontrada.",
  },
  {
    name: "caminho desconhecido sob emissões",
    request: () => ({ path: "/v1/issuances/x/y/z", method: "GET" }),
    status: 404,
    code: "NOT_FOUND",
    reason: "UNKNOWN_ROUTE",
    message: "Rota não encontrada.",
  },
  {
    name: "caminho desconhecido sob referências",
    request: () => ({ path: "/v1/references/nada", method: "GET" }),
    status: 404,
    code: "NOT_FOUND",
    reason: "UNKNOWN_ROUTE",
    message: "Rota não encontrada.",
  },
  {
    name: "caminho desconhecido sob cadastro CNPJ",
    request: () => ({ path: "/v1/registry/cnpj/x/y/z", method: "GET" }),
    status: 404,
    code: "NOT_FOUND",
    reason: "UNKNOWN_ROUTE",
    message: "Rota não encontrada.",
  },
  {
    name: "método sem rota",
    request: () => ({ path: "/v1/companies", method: "DELETE" }),
    status: 404,
    code: "NOT_FOUND",
    reason: "UNKNOWN_ROUTE",
    message: "Rota não encontrada.",
  },
];

describe("cada recusa do transporte REST diz a causa no corpo único de erro", () => {
  it.each(cases)("$name", async ({ request, status, code, reason, field, message }) => {
    const t = platformTest();
    const scope = await t.mutation(internal.testing.operationProof.prepare, {
      keyHash: await hashApiKey(secret),
      suffix: crypto.randomUUID(),
    });
    const { path, headers: extra = {}, ...init } = request(scope.companyId);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries({
      Authorization: `Bearer ${secret}`,
      "X-Environment": "sandbox",
      "Idempotency-Key": "synthetic-transport",
      "Content-Type": "application/json",
      ...extra,
    }))
      if (value !== null) headers[name] = value;
    const response = await t.fetch(path, { ...init, headers });
    expect(response.status).toBe(status);
    expect(response.headers.get("Content-Type")).toMatch(/^application\/json/);
    // The body follows the contract's error schema, reference in the body and in the header.
    const body = errorResponse.parse(await response.json());
    expect(response.headers.get("X-Request-Id")).toBe(body.requestId);
    expect(body.error).toEqual({
      code,
      message,
      retryable: false,
      reason,
      ...(field ? { field } : {}),
    });
    // #661: the contract declares this refusal for the operation.
    expect(undeclaredError(init.method ?? "GET", path.split("?")[0]!, status, code)).toBeNull();
  });
});

// The domain keeps its own order: access and environment are refused before the key's format,
// and the cause only explains the refusal the domain chose.
it("a recusa de acesso e de ambiente vem antes da causa da Idempotency-Key", async () => {
  const t = platformTest();
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(secret),
    suffix: crypto.randomUUID(),
  });
  const call = async (path: string, body: unknown, environment: string) => {
    const response = await t.fetch(path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "X-Environment": environment,
        "Content-Type": "application/json",
      },
      body: json(body),
    });
    return { status: response.status, error: errorResponse.parse(await response.json()).error };
  };
  // A write without Idempotency-Key whose document is out of the key's reach: the domain's own
  // refusal, not the key's format.
  const scoped = await call(
    "/v1/exports",
    { companyId: scope.companyId, documentId: "d".repeat(32) },
    "sandbox",
  );
  expect([scoped.status, scoped.error.code, scoped.error.reason]).toEqual([
    404,
    "NOT_FOUND",
    undefined,
  ]);
  // A known environment other than the key's: the refusal of the key, without a cause.
  const other = await call(
    "/v1/imports",
    { companyId: scope.companyId, files: [file] },
    "production",
  );
  expect([other.status, other.error.code, other.error.reason]).toEqual([
    403,
    "ENVIRONMENT_DENIED",
    undefined,
  ]);
  expect(other.error.message).toBe("A chave não permite este ambiente.");
});
