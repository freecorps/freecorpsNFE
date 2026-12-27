import { httpRouter, makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { httpAction, mutation, query } from "./_generated/server";
import http from "./http";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { authenticateKey } from "./lib/operationAccess";
import { validationTarget } from "../../scripts/lib/validation.mjs";
import { modulePath, modules } from "../../tests/helpers/convex-modules";
import { undeclaredError } from "../../tests/helpers/declared-errors";
import { refusals } from "../../tests/helpers/isolation-sweep";
import {
  restOperations,
  sweepDeclaredScopes,
  sweepRestIsolation,
  sweepWrongEnvironment,
  type RestOutcome,
} from "../../tests/helpers/rest-isolation-sweep";

// Varredura de isolamento da API REST (#132), a extensão da de publicSurface.test.ts: toda
// operação do contrato autenticada por API key é chamada com a chave do projeto de integração de
// A, com ids de A, de B e misturados, e com uma chave do mesmo projeto sem empresa concedida. O
// motor e o oráculo estão em tests/helpers/rest-isolation-sweep.ts. Uma rota que responda fora do
// declarado abaixo reprova o CI; os testes de cada domínio continuam provando o fluxo completo.
beforeEach(() => {
  for (const [name, value] of Object.entries(validationTarget.environment))
    vi.stubEnv(name, value as string);
  vi.stubEnv("CONVEX_SITE_URL", validationTarget.siteUrl);
  vi.stubEnv("BETTER_AUTH_SECRET", "synthetic-secret-used-only-in-isolated-tests");
  vi.stubEnv("FNFE_WEBHOOK_MASTER_KEY", "ab".repeat(32));
  // Cada chamada REST registra duas linhas de log; centenas delas esconderiam a falha.
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 10, 4, 12));
  // Nenhuma chamada da varredura sai para a rede (consulta de CNPJ, webhooks).
  vi.stubGlobal("fetch", async () => {
    throw new Error("rede desligada na varredura de isolamento");
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// Caminho e corpo fixos, iguais em todos os casos, que levam a chamada com ids de A além da
// validação de formato. Os ids continuam vindo do caso.
const webhook = { url: "https://webhook.example.com/fnfe", events: ["document.received"] };
const overrides = {
  "POST /v1/webhook-endpoints": { body: { name: "Webhook", ...webhook } },
  "PATCH /v1/webhook-endpoints/{endpointId}": { body: webhook },
  "POST /v1/issuances/{issuanceId}/cancellation": {
    body: { reason: "Cancelamento sintético de teste" },
  },
  "POST /v1/issuances": {
    body: {
      activityCode: "licenca",
      competence: "2026-10",
      description: "Serviço sintético",
      amount: { currency: "BRL", value: "1.00" },
      taker: {
        kind: "national",
        document: "11222333000181",
        name: "Tomador sintético",
        address: {
          municipalityCode: "3550308",
          postalCode: "01000000",
          street: "Rua sintética",
          number: "1",
          district: "Centro",
        },
      },
    },
  },
};

// Operações em que a chave de A, com os ids de A, não chega ao que leria: recusa, falha 5xx ou
// a mesma resposta aos ids de B, porque os dados gerados não alcançam o caminho. A varredura
// prova só que B recebe a mesma recusa de um id inexistente. Cada entrada cita o teste que prova
// o isolamento com dados reais.
const foreignDocuments =
  "exige conteúdo de documento real; documents.test.ts, 'rejects foreign documents, versions and artifacts without revealing their existence'";
const foreignExports =
  "exige exportação concluída pela chave; exports.test.ts, 'refuses another project and organization and read scope cannot be inferred from import'";
const foreignIssuances =
  "exige o snapshot completo da emissão; issuanceRest.test.ts, 'isola outro projeto, outra empresa e outra organização, inclusive no download'";
const foreignNfeIssuances =
  "exige o snapshot completo da emissão de NF-e e o perfil NF-e; nfeIssuance.test.ts, 'outra organização e outro projeto não leem a emissão' e 'aceita, lista, consulta e baixa os XML'";
const references =
  "as tabelas de referência geradas não formam um catálogo legível; references.test.ts, 'revalida chave, escopo, concessão, empresa e ambiente a cada página'";
const unreachedFromA: Record<string, string> = {
  "GET /v1/documents": foreignDocuments,
  "GET /v1/documents/{documentId}": foreignDocuments,
  "GET /v1/documents/{documentId}/items": foreignDocuments,
  "GET /v1/documents/{documentId}/json": foreignDocuments,
  "GET /v1/exports/{exportId}": foreignExports,
  "GET /v1/exports/{exportId}/parts": foreignExports,
  "POST /v1/exports/{exportId}/revoke": foreignExports,
  "POST /v1/export-parts/{partId}/ticket":
    "exige parte de exportação concluída e vigente; exports.test.ts, 'refuses download tickets for a part of another project, organization or member'",
  "GET /v1/issuances": foreignIssuances,
  "GET /v1/issuances/{issuanceId}": foreignIssuances,
  "GET /v1/nfe-issuances": foreignNfeIssuances,
  "GET /v1/nfe-issuances/{issuanceId}": foreignNfeIssuances,
  "POST /v1/nfe-issuances": foreignNfeIssuances,
  "POST /v1/nfe-issuances/{issuanceId}/cancellation":
    "exige emissão de NF-e autorizada; nfeEvents.test.ts, 'escopo, papel, membership, chave revogada, outra organização e produção'",
  "POST /v1/nfe-issuances/{issuanceId}/voiding":
    "exige emissão de NF-e rejeitada; nfeEvents.test.ts, 'escopo, papel, membership, chave revogada, outra organização e produção' e 'faixa: só owner ou admin, só números rejeitados, e cada projeto recebe a sua emissão'",
  "POST /v1/issuances/{issuanceId}/cancellation":
    "exige o snapshot completo da emissão; issuanceRest.test.ts, 'nega cancelar por outro projeto, por chave revogada e com concessão sem documents:cancel'",
  "POST /v1/connections/nfe/recover":
    "exige a captura ativada da empresa; capturesKey.test.ts, 'isola a recuperação por organização, projeto, empresa, escopo e ambiente, inclusive na resposta deduplicada'",
  "GET /v1/references/municipalities": references,
  "GET /v1/references/municipalities/{code}": references,
  "GET /v1/references/ncm": references,
  "GET /v1/references/ncm/{code}": references,
  "GET /v1/references/cfop": references,
  "GET /v1/references/cfop/{code}": references,
  "GET /v1/references/cst-ibs-cbs": references,
  "GET /v1/references/cst-ibs-cbs/{code}": references,
  "GET /v1/references/cst-ibs-cbs/{code}/classifications": references,
  "GET /v1/references/cclasstrib": references,
  "GET /v1/references/cclasstrib/{code}": references,
  "GET /v1/references/ccredpres": references,
  "GET /v1/references/ccredpres/{code}": references,
};

// GETs cuja resposta à chave de A, com os ids de A, não traz id nem texto de A. Uma listagem
// vazia não mostraria o que deixasse de filtrar; cada entrada cita o teste que a prova com dados,
// ou diz por que a resposta não carrega dado do inquilino.
const answersWithoutA: Record<string, string> = {
  "GET /v1/capabilities":
    "versão, ambiente e capacidades da chave; o lote extra de B confere que não as soma",
  "GET /v1/document-artifacts":
    "o artefato gerado já tem documento; documents.test.ts, 'rejects foreign documents, versions and artifacts without revealing their existence'",
  "GET /v1/documents/{documentId}/events": foreignDocuments,
  "GET /v1/documents/{documentId}/versions": foreignDocuments,
  "GET /v1/issuance-readiness":
    "a empresa gerada não tem perfil NFS-e, e a resposta só repete o companyId pedido; issuanceReadiness.test.ts, 'nega sem escopo, sem a empresa, revogada, expirada, sem concessão, ambiente errado e outra organização, como o pedido'",
  "GET /v1/imports/{importId}/files/{fileId}/history":
    "o arquivo gerado não tem histórico legível; imports.test.ts, 'mesmo hash em outra organização não revela existência nem concede acesso'",
  "GET /v1/operations/{operationId}":
    "a operação gerada só traz o próprio id e o estado; operations.test.ts, 'HTTP recusa ID de outro cliente, ambiente errado e chave revogada'",
  "GET /v1/registry/cnpj/{cnpj}":
    "a consulta gerada não tem resultado; registry.test.ts, 'nega chave revogada, escopo, ambiente, outra organização e CNPJ diferente mesmo com cache quente'",
};

// Achado do oráculo aceito, com a prova de que não expõe B. A chave é a linha do achado.
const isolationExceptions: Record<string, string> = {};

const line = (f: { op: string; case: string; problem: string }) =>
  `${f.op} [${f.case}] ${f.problem}`;
const codeOf = (outcome: RestOutcome) => {
  if (outcome.status < 400) return null;
  const code = (outcome.body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === "string" ? code : "SEM_CODIGO";
};

it("keeps every REST route of an API key inside its project's company grants", async () => {
  // O c0 vem primeiro. Ele não chega ao que leria quando recusa ou falha, ou quando a validação
  // que o barra também barra os ids de B: ela vem antes do acesso, e os casos de B não provam nada.
  const c0 = new Map<string, string | null>();
  const unreached = new Set<string>();
  const withoutA = new Set<string>();
  // #661: each refusal the sweep sees is one the contract declares for the operation.
  const undeclared = new Set<string>();
  const findings = await sweepRestIsolation(restOperations(), {
    overrides,
    onCall: (op, which, outcome, { bringsA }) => {
      const code = codeOf(outcome);
      const [method, path] = op.split(" ") as [string, string];
      const problem = undeclaredError(method, path, outcome.status, code);
      if (problem) undeclared.add(problem);
      if (which === "c0") {
        c0.set(op, code);
        if (outcome.status < 300 && !bringsA && op.startsWith("GET ")) withoutA.add(op);
        if (outcome.status >= 500 || (code && refusals.includes(code))) unreached.add(op);
      } else if (code && code === c0.get(op)) unreached.add(op);
    },
  });
  // Em texto, para que a falha mostre todos os achados, sem a abreviação das listas longas.
  expect(
    findings
      .map(line)
      .filter((found) => !isolationExceptions[found])
      .join("\n"),
  ).toBe("");
  // As listas acompanham o código: uma rota que passa a alcançar sai delas.
  expect([...undeclared].sort()).toEqual([]);
  expect([...unreached].sort()).toEqual(Object.keys(unreachedFromA).sort());
  expect([...withoutA].sort()).toEqual(Object.keys(answersWithoutA).sort());
  for (const found of Object.keys(isolationExceptions)) expect(findings.map(line)).toContain(found);
}, 300_000);

it("diz SCOPE_NOT_GRANTED só da empresa da própria chave, e responde o mesmo a id alheio e inexistente (#1157)", async () => {
  // O c0 é a empresa de A com a concessão sem escopo nenhum. Os outros casos trazem ids de B ou a
  // chave do mesmo projeto sem a empresa, e a varredura compara cada um com o id inexistente.
  const others = new Map<string, string>();
  const findings = await sweepRestIsolation(restOperations(), {
    overrides,
    grantScopes: [],
    onCall: (op, which, outcome) => {
      const error = (outcome.body as { error?: { code: string; reason?: string } }).error;
      const answer = `${outcome.status} ${error?.code ?? ""} ${error?.reason ?? ""}`.trim();
      if (which === "c0" && answer !== "404 NOT_FOUND SCOPE_NOT_GRANTED") others.set(op, answer);
      // Without the company in the key, no route says anything about its grant.
      if (which === "c3" && error?.reason) others.set(`${op} [c3]`, answer);
    },
  });
  expect(findings.map(line).join("\n")).toBe("");
  expect(Object.fromEntries(others)).toEqual({
    // Não dependem de uma empresa: a lista deixa de fora a que perdeu o escopo.
    "GET /v1/capabilities": "200",
    "GET /v1/companies": "200",
    // A exportação gerada não é da chave: exports.test.ts, 'refuses another project and
    // organization and read scope cannot be inferred from import'.
    "GET /v1/exports/{exportId}": "503 UNAVAILABLE",
    "GET /v1/exports/{exportId}/parts": "404 NOT_FOUND",
    "POST /v1/export-parts/{partId}/ticket": "404 NOT_FOUND",
    "POST /v1/exports/{exportId}/revoke": "503 UNAVAILABLE",
  });
}, 300_000);

it("answers ENVIRONMENT_DENIED on every REST route before looking at company, resource or scope", async () => {
  const findings = await sweepWrongEnvironment(restOperations(), { overrides });
  expect(findings.map(line).join("\n")).toBe("");
}, 300_000);

it("exige da chave o escopo que o contrato declara, e nenhum outro até onde os dados gerados chegam (#1413)", async () => {
  const findings = await sweepDeclaredScopes(restOperations(), {
    overrides,
    named: {
      "chave válida": [],
      // O da tarefa gerada: o primeiro da lista de escopos.
      "escopo da operação": ["companies:read"],
      // O evento de `webhook`, acima.
      "o escopo de cada evento": ["documents:read"],
    },
  });
  expect(findings.map(line).sort()).toEqual([
    // A exportação gerada não é da chave, e a recusa vem antes do escopo: exports.test.ts, 'refuses
    // another project and organization and read scope cannot be inferred from import'.
    "GET /v1/exports/{exportId} [sem documents:read] 503 UNAVAILABLE",
    "GET /v1/exports/{exportId}/parts [sem documents:read] 404 NOT_FOUND",
    "POST /v1/export-parts/{partId}/ticket [sem documents:read] 404 NOT_FOUND",
    "POST /v1/exports/{exportId}/revoke [sem documents:read] 503 UNAVAILABLE",
  ]);
}, 300_000);

// Rotas do roteador que não se autenticam por API key; httpSurface.test.ts dá a classe de cada
// uma e prova a recusa sem credencial.
const notByKey = [
  "GET /v1/document-download",
  "GET /v1/export-download",
  "POST /v1/import-upload",
  "POST /v1/billing/stripe/events",
  "POST /v1/stripe/connections/*",
  // #660: the catch-all of unknown paths, which answers NOT_FOUND without reading anything.
  ...["GET", "POST", "PUT", "DELETE", "PATCH"].map((method) => `${method} /v1/*`),
];

it("sweeps a contract operation on every key route of the HTTP router", () => {
  const operations = restOperations();
  expect(operations.length).toBeGreaterThan(40);
  const hit = new Set<string>();
  for (const op of operations) {
    const probe = op.path.replace(/\{[^}]+\}/g, "x");
    const route = http.lookup(probe, op.method as "GET");
    expect(route, `${op.name} sem rota no roteador`).not.toBeNull();
    // Falling into the catch-all of unknown paths is not having a route.
    expect(route![2], `${op.name} sem rota no roteador`).not.toBe("/v1/*");
    hit.add(`${op.method} ${route![2]}`);
  }
  const keyRoutes = http
    .getRoutes()
    .filter(([path, method]) => path.startsWith("/v1/") && method !== "OPTIONS")
    .map(([path, method]) => `${method} ${path}`)
    .filter((name) => !notByKey.includes(name));
  expect(keyRoutes.filter((name) => !hit.has(name))).toEqual([]);
});

// Meta-teste: cada oráculo reprova uma rota vazada de propósito, quase sempre a que autentica a
// chave e depois confia no id da empresa ou do documento, o erro que a varredura existe para
// pegar.
const company = { keyHash: v.string(), companyId: v.string() };
const granted = async (ctx: Parameters<typeof authenticateKey>[0], keyHash: string, id: string) => {
  const key = await authenticateKey(ctx, keyHash);
  return key.companyIds.some((owned) => owned === id) ? key : null;
};
const leaky = {
  // Autentica a chave e lê a empresa pedida, sem conferir a concessão.
  get: query({
    args: company,
    handler: async (ctx, args) => {
      await authenticateKey(ctx, args.keyHash);
      const id = ctx.db.normalizeId("companies", args.companyId);
      return id ? ctx.db.get("companies", id) : null;
    },
  }),
  // Conta as empresas de todas as organizações.
  count: query({
    args: { keyHash: v.string() },
    handler: async (ctx, args) => {
      await authenticateKey(ctx, args.keyHash);
      return (await ctx.db.query("companies").take(100)).length;
    },
  }),
  // Lista as empresas da organização da chave, sem olhar a concessão.
  listAll: query({
    args: { keyHash: v.string() },
    handler: async (ctx, args) => {
      const key = await authenticateKey(ctx, args.keyHash);
      const all = await ctx.db.query("companies").take(100);
      return all.filter((c) => c.organizationId === key.organizationId).map((c) => c.name);
    },
  }),
  // Conta os documentos da organização da chave, sem olhar a concessão.
  countDocuments: query({
    args: { keyHash: v.string() },
    handler: async (ctx, args) => {
      const key = await authenticateKey(ctx, args.keyHash);
      const all = await ctx.db.query("fiscalDocuments").take(100);
      return all.filter((d) => d.organizationId === key.organizationId).length;
    },
  }),
  // Diz se o id existe, em qualquer organização.
  exists: query({
    args: company,
    handler: async (ctx, args) => {
      if (await granted(ctx, args.keyHash, args.companyId)) return true;
      const id = ctx.db.normalizeId("companies", args.companyId);
      return id !== null && (await ctx.db.get("companies", id)) !== null;
    },
  }),
  // Confere a empresa e confia no documento.
  child: query({
    args: { ...company, documentId: v.string() },
    handler: async (ctx, args) => {
      if (!(await granted(ctx, args.keyHash, args.companyId))) return null;
      const id = ctx.db.normalizeId("fiscalDocuments", args.documentId);
      return id ? ctx.db.get("fiscalDocuments", id) : null;
    },
  }),
  // Renomeia a empresa pedida, sem conferir a concessão.
  rename: mutation({
    args: company,
    handler: async (ctx, args) => {
      await authenticateKey(ctx, args.keyHash);
      const id = ctx.db.normalizeId("companies", args.companyId);
      if (id) await ctx.db.patch("companies", id, { name: "Renomeada por fora" });
    },
  }),
  // Confere a empresa e busca o CNPJ em todas as organizações.
  registry: query({
    args: { ...company, cnpj: v.string() },
    handler: async (ctx, args) => {
      if (!(await granted(ctx, args.keyHash, args.companyId))) return null;
      const all = await ctx.db.query("companies").take(100);
      return all.find((c) => c.cnpj === args.cnpj)?.name ?? null;
    },
  }),
  // Agenda a renomeação da empresa pedida, sem conferir a concessão.
  schedule: mutation({
    args: company,
    handler: async (ctx, args) => {
      await authenticateKey(ctx, args.keyHash);
      await ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("leakyRest:rename"), args);
    },
  }),
  // Apaga a empresa pedida, sem conferir a concessão.
  remove: mutation({
    args: company,
    handler: async (ctx, args) => {
      await authenticateKey(ctx, args.keyHash);
      const id = ctx.db.normalizeId("companies", args.companyId);
      if (id && (await ctx.db.get("companies", id))) await ctx.db.delete("companies", id);
    },
  }),
  // Falha sem código só quando a empresa existe e não é concedida.
  throws: query({
    args: company,
    handler: async (ctx, args) => {
      if (await granted(ctx, args.keyHash, args.companyId)) return null;
      const id = ctx.db.normalizeId("companies", args.companyId);
      if (id && (await ctx.db.get("companies", id))) throw new Error("empresa fora da chave");
      return null;
    },
  }),
};

const ref = (name: keyof typeof leaky) => makeFunctionReference<"query">(`leakyRest:${name}`);
const refusal = () =>
  Response.json({ error: { code: "NOT_FOUND" }, requestId: "r" }, { status: 404 });
const leakyRouter = httpRouter();
leakyRouter.route({
  pathPrefix: "/v1/leaky/",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const url = new URL(request.url);
    const keyHash = await hashApiKey(request.headers.get("Authorization")!.slice("Bearer ".length));
    const companyId = url.searchParams.get("companyId") ?? "";
    const [, name, selector] = url.pathname.split("/").slice(2);
    try {
      if (name === "refusal") {
        const found = await ctx.runQuery(ref("get"), { keyHash, companyId });
        return found
          ? Response.json({ error: { code: "ACCESS_DENIED" }, requestId: "r" }, { status: 403 })
          : refusal();
      }
      if (name === "late") {
        // Compara o ambiente só depois de achar a empresa.
        const found = await ctx.runQuery(ref("get"), { keyHash, companyId });
        return found
          ? Response.json(
              { error: { code: "ENVIRONMENT_DENIED" } },
              { status: 403, headers: { "X-Empresa": (found as { name: string }).name } },
            )
          : refusal();
      }
      if (name === "header") {
        // Recusa como um id inexistente, mas leva o nome da empresa num cabeçalho.
        const found = (await ctx.runQuery(ref("get"), { keyHash, companyId })) as {
          name: string;
        } | null;
        const response = refusal();
        response.headers.set("X-Empresa", found?.name ?? "");
        return response;
      }
      const data =
        name === "count" || name === "listAll" || name === "countDocuments"
          ? await ctx.runQuery(ref(name), { keyHash })
          : name === "child"
            ? await ctx.runQuery(ref("child"), { keyHash, companyId, documentId: selector! })
            : name === "registry"
              ? await ctx.runQuery(ref("registry"), { keyHash, companyId, cnpj: selector! })
              : await ctx.runQuery(ref(name as "get"), { keyHash, companyId });
      return name === "exists" && !data ? refusal() : Response.json({ data });
    } catch (error) {
      return Response.json({ error: String(error) }, { status: 500 });
    }
  }),
});
leakyRouter.route({
  pathPrefix: "/v1/leaky/",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const keyHash = await hashApiKey(request.headers.get("Authorization")!.slice("Bearer ".length));
    const { companyId } = (await request.json()) as { companyId: string };
    const name = new URL(request.url).pathname.split("/")[3]!;
    try {
      await ctx.runMutation(makeFunctionReference<"mutation">(`leakyRest:${name}`), {
        keyHash,
        companyId,
      });
      return Response.json({ data: null });
    } catch {
      return refusal();
    }
  }),
});

const parameter = (name: string, place: "path" | "query") => ({
  in: place,
  name,
  required: true,
});
const companyBody = {
  requestBody: {
    content: {
      "application/json": {
        schema: {
          type: "object",
          properties: { companyId: { type: "string" } },
          required: ["companyId"],
        },
      },
    },
  },
};
const leakyContract = {
  security: [{ apiKey: [] }],
  components: {},
  paths: {
    "/v1/leaky/get": { get: { parameters: [parameter("companyId", "query")] } },
    "/v1/leaky/exists": { get: { parameters: [parameter("companyId", "query")] } },
    "/v1/leaky/refusal": { get: { parameters: [parameter("companyId", "query")] } },
    "/v1/leaky/late": { get: { parameters: [parameter("companyId", "query")] } },
    "/v1/leaky/throws": { get: { parameters: [parameter("companyId", "query")] } },
    "/v1/leaky/count": { get: {} },
    "/v1/leaky/listAll": { get: {} },
    "/v1/leaky/countDocuments": { get: {} },
    "/v1/leaky/child/{documentId}": {
      get: { parameters: [parameter("companyId", "query"), parameter("documentId", "path")] },
    },
    "/v1/leaky/header": { get: { parameters: [parameter("companyId", "query")] } },
    "/v1/leaky/registry/{cnpj}": {
      get: { parameters: [parameter("companyId", "query"), parameter("cnpj", "path")] },
    },
    "/v1/leaky/rename": { post: companyBody },
    "/v1/leaky/schedule": { post: companyBody },
    "/v1/leaky/remove": { post: companyBody },
  },
};

const httpModule = Object.keys(modules).find((path) => modulePath(path) === "http")!;
const leakyOptions = {
  document: leakyContract,
  modules: {
    ...modules,
    [httpModule]: async () => ({ default: leakyRouter }),
    "../../platform/convex/leakyRest.ts": async () => leaky,
  },
};

it("reproves a route that compares X-Environment late or writes before refusing", async () => {
  const operations = restOperations(leakyContract).filter((op) => /late|rename/.test(op.path));
  const findings = (await sweepWrongEnvironment(operations, leakyOptions)).map(line);
  const late = findings.filter((found) => found.startsWith("GET /v1/leaky/late [chave com a"));
  // O id que não existe mostra a ordem trocada; o de B, a recusa que muda conforme o id.
  expect(late).toEqual([
    expect.stringMatching(/, ids de B\] recusa diferente: .*inquilino-b/),
    expect.stringMatching(/, ids inexistentes\] 404 /),
    expect.stringMatching(/, ids malformados\] 404 /),
  ]);
  expect(findings).toContainEqual(
    expect.stringMatching(/^POST \/v1\/leaky\/rename \[todas\] escreveu em \d+companies$/),
  );
}, 60_000);

it("reproves a deliberately leaky REST route in each oracle", async () => {
  const findings = await sweepRestIsolation(restOperations(leakyContract), leakyOptions);
  const problems = (op: string) =>
    findings.filter((f) => f.op === op).map((f) => `${f.case}: ${f.problem}`);
  expect(problems("GET /v1/leaky/get")).toContainEqual(
    expect.stringMatching(/^c1: resposta traz inquilino-b/),
  );
  expect(problems("GET /v1/leaky/get")).toContainEqual(
    expect.stringMatching(/^c3: resposta traz inquilino-a-7c1e-empresa/),
  );
  expect(problems("GET /v1/leaky/exists")).toContainEqual(
    expect.stringMatching(/^c1: responde diferente de um id inexistente/),
  );
  expect(problems("GET /v1/leaky/refusal")).toContainEqual(
    expect.stringMatching(/^c1: responde diferente de um id inexistente/),
  );
  expect(problems("GET /v1/leaky/throws")).toContainEqual(expect.stringMatching(/^c1: falha 500/));
  expect(problems("GET /v1/leaky/count")).toContain("c0: muda com lote extra de B");
  expect(problems("GET /v1/leaky/listAll")).toContainEqual(
    expect.stringMatching(/^c3: resposta traz inquilino-a-7c1e-empresa/),
  );
  expect(problems("GET /v1/leaky/countDocuments")).toContain(
    "c3: muda com lote extra da empresa de A",
  );
  expect(problems("GET /v1/leaky/child/{documentId}")).toContainEqual(
    expect.stringMatching(/^c2: resposta traz inquilino-b/),
  );
  expect(problems("GET /v1/leaky/child/{documentId}")).toContainEqual(
    expect.stringMatching(/^c4:fiscalDocuments: resposta traz inquilino-b/),
  );
  expect(problems("GET /v1/leaky/header")).toContainEqual(
    expect.stringMatching(/^c1: resposta traz inquilino-b/),
  );
  // A mesma recusa no corpo, com outro cabeçalho: a comparação com o id inexistente vê o cabeçalho.
  expect(problems("GET /v1/leaky/header")).toContainEqual(
    expect.stringMatching(/^c1: responde diferente de um id inexistente/),
  );
  // A empresa de A com o CNPJ de B: o caso que só o seletor derivado alcança.
  expect(problems("GET /v1/leaky/registry/{cnpj}")).toContainEqual(
    expect.stringMatching(/^c4:companies#cnpj: resposta traz inquilino-b/),
  );
  expect(problems("POST /v1/leaky/rename")).toContainEqual(
    expect.stringMatching(/^c1: escreveu em /),
  );
  expect(problems("POST /v1/leaky/schedule")).toContainEqual(
    expect.stringMatching(/^c1: escreveu em \d+_scheduled_functions/),
  );
  expect(problems("POST /v1/leaky/remove")).toContainEqual(expect.stringMatching(/^c1: apagou /));
}, 60_000);
