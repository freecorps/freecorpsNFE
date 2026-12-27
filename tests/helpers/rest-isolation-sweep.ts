import { readFileSync } from "node:fs";
import { vi } from "vite-plus/test";
import { integrationScopes } from "../../packages/contracts/src/projects";
import { hashApiKey } from "../../platform/convex/lib/apiKeyCrypto";
import type { Id } from "../../platform/convex/_generated/dataModel";
import {
  ghost,
  globalTables,
  plainText,
  seedMoreOfB,
  seedMoreOfCompanyA,
  snapshot,
  tenantsTest,
  type Tenant,
} from "./isolation-sweep";
import type { modules as platformModules } from "./convex-modules";

/**
 * Varredura de isolamento da API REST (#132), sobre os inquilinos gerados de
 * `isolation-sweep.ts`. Cada operação do contrato OpenAPI autenticada por API key é chamada com
 * a chave do projeto de integração de A, que tem a empresa de A concedida, e com uma segunda
 * chave do mesmo projeto, sem empresa. Os ids de caminho, consulta e corpo vêm de A, de B ou
 * misturados; `sweepRestIsolation` lista o oráculo.
 */

type Schema = {
  $ref?: string;
  type?: string;
  enum?: unknown[];
  const?: unknown;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxLength?: number;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  oneOf?: Schema[];
  anyOf?: Schema[];
};
type Parameter = {
  in: "path" | "query" | "header";
  name: string;
  required?: boolean;
  example?: string;
};
type OpenApiOperation = {
  parameters?: (Parameter | { $ref: string })[];
  requestBody?: { content: Record<string, { schema: Schema }> };
  security?: Record<string, string[]>[];
  "x-scope"?: string;
};
type OpenApi = {
  paths: Record<string, Record<string, OpenApiOperation>>;
  security?: Record<string, string[]>[];
  components: { schemas?: Record<string, Schema> };
};
export type RestOperation = {
  /** `MÉTODO /caminho/{param}`, como no contrato. */
  name: string;
  method: string;
  path: string;
  parameters: Parameter[];
  body?: Schema;
  /** O escopo declarado (`x-scope`), como o integrador o lê. */
  scope: string;
};

const contract = JSON.parse(
  readFileSync(new URL("../../docs/v1.0/openapi.json", import.meta.url), "utf8"),
) as OpenApi;
const methods = ["get", "post", "patch", "put", "delete"];

/** Toda operação do contrato autenticada por API key, com os parâmetros e o corpo JSON. */
export function restOperations(document: OpenApi = contract): RestOperation[] {
  const found: RestOperation[] = [];
  for (const [path, item] of Object.entries(document.paths))
    for (const [method, operation] of Object.entries(item)) {
      if (!methods.includes(method)) continue;
      const security = operation.security ?? document.security ?? [];
      if (!security.some((entry) => "apiKey" in entry)) continue;
      const parameters = (operation.parameters ?? []).map((p) => {
        if ("$ref" in p) throw new Error(`${path}: parâmetro por referência sem suporte`);
        return p;
      });
      const json = operation.requestBody?.content["application/json"];
      if (operation.requestBody && !json) throw new Error(`${path}: corpo que não é JSON`);
      found.push({
        name: `${method.toUpperCase()} ${path}`,
        method: method.toUpperCase(),
        path,
        parameters,
        scope: operation["x-scope"] ?? "",
        ...(json ? { body: json.schema } : {}),
      });
    }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * O que cada parâmetro ou campo de texto seleciona. O mesmo nome com outro sentido numa operação
 * fica em `restSelectorsByOperation`. Um texto fora destes mapas, de `plainText` e dos valores
 * de `plainParameters` reprova a varredura: a rota nova precisa dizer se ele seleciona algo.
 */
const restSelectors: Record<string, string> = {
  companyId: "companies",
  // O registro só responde pelo CNPJ de uma empresa concedida à chave.
  cnpj: "companies#cnpj",
  documentId: "fiscalDocuments",
  versionId: "documentVersions",
  issuanceId: "issuances",
  exportId: "documentExports",
  partId: "exportParts",
  importId: "imports",
  fileId: "importFiles",
  operationId: "operations",
  endpointId: "webhookEndpoints",
  deliveryId: "webhookDeliveries",
};
const restSelectorsByOperation: Record<string, Record<string, string>> = {
  "GET /v1/document-artifacts/{artifactId}/original": { artifactId: "documentArtifacts" },
  "GET /v1/issuances/{issuanceId}/artifacts/{artifactId}": { artifactId: "issuanceArtifacts" },
  "GET /v1/nfe-issuances/{issuanceId}": { issuanceId: "nfeIssuances" },
  "POST /v1/nfe-issuances/{issuanceId}/cancellation": { issuanceId: "nfeIssuances" },
  "POST /v1/nfe-issuances/{issuanceId}/voiding": { issuanceId: "nfeIssuances" },
  "GET /v1/nfe-issuances/{issuanceId}/artifacts/{artifactId}": {
    issuanceId: "nfeIssuances",
    artifactId: "nfeIssuanceArtifacts",
  },
};
/** Parâmetros de texto que não selecionam registro do inquilino; o valor é o exemplo do contrato. */
const plainParameters = new Set(["code"]);
/** CNPJs válidos e sintéticos de A, de B e de uma empresa que não existe. */
const cnpjs = { A: "11222333000181", B: "11444777000161", ghost: "12345678000195" };
/** Amostras dos padrões do contrato; um padrão novo pede a sua. */
const patternSamples: Record<string, string> = {
  "^[a-f0-9]{64}$": "a".repeat(64),
  "^[^/\\\\\\x00-\\x1f\\x7f]{1,180}\\.[xX][mM][lL]$": "nota.xml",
  "^\\d{1,13}(?:\\.\\d{1,2})?$": "1.00",
  "^\\d{1,2}(?:\\.\\d{1,4})?$": "2.00",
  // A synthetic NF-e key with a valid check digit (the corpus's), for a key recovery (#548).
  "^[0-9]{6}[A-Z0-9]{12}[0-9]{26}$": "35260911222333000181550010000000691123456787",
};

const selectorOf = (op: string, name: string) =>
  restSelectorsByOperation[op]?.[name] ?? restSelectors[name];

function resolveRef(schema: Schema, document: OpenApi): Schema {
  if (!schema.$ref) return schema;
  const target = document.components.schemas?.[schema.$ref.split("/").pop()!];
  if (!target) throw new Error(`Referência sem esquema: ${schema.$ref}`);
  return resolveRef(target, document);
}
const carriesSelector = (op: string, schema: Schema, name: string, document: OpenApi): boolean => {
  const s = resolveRef(schema, document);
  if (s.type === "string") return Boolean(selectorOf(op, name));
  if (s.type === "array") return carriesSelector(op, s.items!, name, document);
  if (s.type === "object")
    return Object.entries(s.properties ?? {}).some(([k, f]) => carriesSelector(op, f, k, document));
  return [...(s.oneOf ?? []), ...(s.anyOf ?? [])].some((m) =>
    carriesSelector(op, m, name, document),
  );
};

/** Corpo mínimo aceito pelo esquema, com cada seletor resolvido por `by`. */
function sampleBody(
  op: string,
  schema: Schema,
  name: string,
  by: (selector: string) => string,
  document: OpenApi,
): unknown {
  const s = resolveRef(schema, document);
  const variants = s.oneOf ?? s.anyOf;
  if (variants) return sampleBody(op, variants[0]!, name, by, document);
  if ("const" in s) return s.const;
  if (s.enum) return s.enum[0];
  switch (s.type) {
    case "string": {
      const selector = selectorOf(op, name);
      if (selector) return by(selector);
      if (s.pattern) {
        const value = patternSamples[s.pattern];
        if (value === undefined) throw new Error(`${op}: padrão ${s.pattern} sem amostra`);
        return value;
      }
      if (!plainText.has(name))
        throw new Error(`${op}: o campo ${name} não diz se seleciona um registro`);
      return "forjado".slice(0, s.maxLength);
    }
    case "integer":
    case "number":
      return Math.min(Math.max(1, s.minimum ?? 1), s.maximum ?? 1);
    case "boolean":
      return false;
    case "array":
      return (s.minItems ?? 0) > 0 || carriesSelector(op, s.items!, name, document)
        ? [sampleBody(op, s.items!, name, by, document)]
        : [];
    case "object":
      return Object.fromEntries(
        Object.entries(s.properties ?? {})
          .filter(
            ([key, field]) =>
              s.required?.includes(key) || carriesSelector(op, field, key, document),
          )
          .map(([key, field]) => [key, sampleBody(op, field, key, by, document)]),
      );
    default:
      throw new Error(`${op}: esquema sem amostra (${JSON.stringify(s).slice(0, 80)})`);
  }
}

/**
 * Os seletores da operação, em caminho, consulta e corpo. Uma forma derivada conta à parte: o
 * CNPJ do registro e o `companyId` selecionam a mesma tabela, e cada um vem de B sozinho no c4.
 */
function selectorsOf(op: RestOperation, document: OpenApi) {
  const selectors = new Set<string>();
  const by = (selector: string) => (selectors.add(selector), selector);
  for (const p of op.parameters)
    if (p.in !== "header") {
      const selector = selectorOf(op.name, p.name);
      if (selector) by(selector);
    }
  if (op.body) sampleBody(op.name, op.body, "", by, document);
  return selectors;
}

/**
 * A requisição da operação com cada seletor resolvido por `by`. `idempotency` distingue as
 * chamadas: uma chave repetida com outro corpo responderia o conflito antes do acesso.
 */
function requestFor(
  op: RestOperation,
  by: (selector: string) => string,
  idempotency: string,
  overrides: { path?: Record<string, string>; body?: Record<string, unknown> } = {},
  document: OpenApi = contract,
) {
  let path = op.path;
  const query = new URLSearchParams();
  const headers: Record<string, string> = { "X-Environment": "sandbox" };
  for (const p of op.parameters) {
    if (p.in === "header") {
      if (p.name === "Idempotency-Key") headers[p.name] = idempotency;
      else if (p.name !== "X-Environment" && p.required)
        throw new Error(`${op.name}: cabeçalho ${p.name} sem amostra`);
      continue;
    }
    const selector = selectorOf(op.name, p.name);
    if (!selector && p.in === "query" && !p.required) continue;
    const value = selector
      ? by(selector)
      : (overrides.path?.[p.name] ??
        (plainParameters.has(p.name) ? p.example : undefined) ??
        (() => {
          throw new Error(`${op.name}: o parâmetro ${p.name} não diz se seleciona um registro`);
        })());
    if (p.in === "path") path = path.replace(`{${p.name}}`, encodeURIComponent(value));
    else query.set(p.name, value);
  }
  const body = op.body
    ? {
        ...(sampleBody(op.name, op.body, "", by, document) as object),
        ...overrides.body,
      }
    : undefined;
  if (body) headers["Content-Type"] = "application/json";
  return {
    url: `${path}${query.size ? `?${query}` : ""}`,
    init: { method: op.method, headers, ...(body ? { body: JSON.stringify(body) } : {}) },
  };
}

/**
 * c0: ids de A, com a chave concedida; c1: ids de B; c2: `companyId` de A com os outros seletores
 * de B; c3: ids de A, com a chave do mesmo projeto sem empresa concedida; `c4:<seletor>`: ids de
 * A, salvo o daquele seletor, de B.
 */
type Case = "c0" | "c1" | "c2" | "c3" | `c4:${string}`;
type Finding = { op: string; case: Case; problem: string };
export type RestOutcome = { status: number; text: string; headers: string; body: unknown };

/**
 * As duas chaves de A: a do projeto de integração com a empresa de A, e uma sem empresa. Cada
 * empresa recebe um CNPJ válido, e os registros que a varredura do Convex deixa no projeto de
 * console (operações, importações, fluxos de captura) passam ao projeto de integração, dono da
 * chave.
 */
const GRANTED_KEY = `fnfe_${"g".repeat(43)}`;
const UNGRANTED_KEY = `fnfe_${"u".repeat(43)}`;
let cachedKeyHashes: Promise<[string, string]> | undefined;

async function prepareKeys(
  t: Awaited<ReturnType<typeof tenantsTest>>["t"],
  a: Tenant,
  b: Tenant,
  grantScopes?: IntegrationScope[],
) {
  const [grantedHash, ungrantedHash] = await (cachedKeyHashes ??= Promise.all([
    hashApiKey(GRANTED_KEY),
    hashApiKey(UNGRANTED_KEY),
  ]));
  const granted = GRANTED_KEY;
  const ungranted = UNGRANTED_KEY;
  await t.run(async (ctx) => {
    for (const tenant of [a, b]) {
      const companyId = tenant.ids.companies![0] as Id<"companies">;
      await ctx.db.patch("companies", companyId, { cnpj: cnpjs[tenant.name as "A" | "B"] });
      const projectId = tenant.ids.projects![0] as Id<"projects">;
      for (const table of ["operations", "imports", "captureStreams"] as const)
        for (const id of tenant.ids[table] ?? [])
          await ctx.db.patch(table, id as Id<typeof table>, { projectId });
      // A CT-e (#542) and an NFS-e stream (ADR 0018) beside the NF-e one, so their routes have
      // A's data to leak.
      for (const id of tenant.ids.captureStreams ?? []) {
        const { _id, _creationTime, ...stream } = (await ctx.db.get(
          "captureStreams",
          id as Id<"captureStreams">,
        ))!;
        if (stream.service === "nfe-distribution")
          for (const service of ["cte-distribution", "nfse-distribution"] as const)
            await ctx.db.insert("captureStreams", { ...stream, service });
      }
    }
    const keyId = a.ids.apiKeys![0] as Id<"apiKeys">;
    const key = (await ctx.db.get("apiKeys", keyId))!;
    const project = (await ctx.db.get("projects", key.projectId))!;
    const grant = (await ctx.db
      .query("projectCompanies")
      .withIndex("by_projectId_and_companyId", (q) =>
        q.eq("projectId", project._id).eq("companyId", a.ids.companies![0] as Id<"companies">),
      )
      .unique())!;
    if (grantScopes) await ctx.db.patch("projectCompanies", grant._id, { scopes: grantScopes });
    const fields = {
      projectEpoch: project.accessEpoch,
      scopes: [...integrationScopes],
      environment: "sandbox" as const,
      revokedAt: null,
    };
    await ctx.db.patch("apiKeys", keyId, {
      ...fields,
      keyHash: grantedHash,
      companyIds: [grant.companyId],
      grantEpochs: [grant.accessEpoch],
    });
    const { _id, _creationTime, ...rest } = key;
    await ctx.db.insert("apiKeys", {
      ...rest,
      ...fields,
      keyHash: ungrantedHash,
      companyIds: [],
      grantEpochs: [],
    });
  });
  return { granted, ungranted };
}

/** As formas derivadas de um seletor (`tabela#forma`), a partir do id da tabela. */
const selectorForms = (a: Tenant, b: Tenant): Record<string, (id: string) => string> => ({
  cnpj: (id) =>
    id === a.ids.companies![0] ? cnpjs.A : id === b.ids.companies![0] ? cnpjs.B : cnpjs.ghost,
});

/**
 * Chama cada operação de `operations` nos casos c0 a c4, num banco novo por operação, e devolve
 * o que o oráculo encontrou:
 * - o corpo ou um cabeçalho da resposta traz um id ou o marcador do que a chave não pode ver (B,
 *   ou a empresa de A no c3), salvo o id que ela mesma mandou;
 * - a chamada escreveu nesses documentos, criou um que os cita ou agendou função com eles;
 * - a resposta aos ids de B difere da resposta aos mesmos ids trocados por inexistentes;
 * - status 5xx fora do c0, a falha sem código público;
 * - um GET muda quando B ganha um lote extra, ou, no c3, quando a empresa de A ganha um.
 * `overrides` completa caminho e corpo que precisam passar da validação de formato; `grantScopes`
 * troca os escopos da concessão da empresa de A, que sem ela tem todos.
 */
export async function sweepRestIsolation(
  operations: RestOperation[],
  options: {
    modules?: typeof platformModules;
    document?: OpenApi;
    grantScopes?: IntegrationScope[];
    overrides?: Record<string, { path?: Record<string, string>; body?: Record<string, unknown> }>;
    onCall?: (op: string, which: Case, outcome: RestOutcome, seen: { bringsA: boolean }) => void;
  } = {},
) {
  const document = options.document ?? contract;
  const findings: Finding[] = [];
  type TenantsEnv = Awaited<ReturnType<typeof tenantsTest>>;
  // Um banco limpo (com as chaves já gravadas) é reaproveitado entre operações
  // que não alteram nenhuma tabela; qualquer escrita descarta o banco para a
  // operação seguinte. Os GETs que não escreveram compartilham um único
  // seedMoreOfB e um único seedMoreOfCompanyA no fim.
  let clean: {
    env: TenantsEnv;
    keys: { granted: string; ungranted: string };
    snap: Map<string, string>;
  } | null = null;
  const getClean = async () => {
    if (!clean) {
      const env = await tenantsTest(options.modules);
      const keys = await prepareKeys(env.t, env.a, env.b, options.grantScopes);
      clean = { env, keys, snap: await snapshot(env.t) };
    }
    return clean;
  };
  type DeferredGet = {
    op: RestOperation;
    plan: Case[];
    repeat: Map<Case, RestOutcome>;
    requestOf: (
      which: Case,
      ghosts?: boolean,
    ) => {
      url: string;
      init: { method: string; headers: Record<string, string>; body?: string };
      passed: string[];
    };
    call: (
      which: Case,
      request: {
        url: string;
        init: { method: string; headers: Record<string, string>; body?: string };
        passed: string[];
      },
    ) => Promise<RestOutcome>;
    shape: (outcome: RestOutcome, passed: string[]) => string;
  };
  const deferredGets: DeferredGet[] = [];
  const checkBatch = async (t: TenantsEnv["t"], b: Tenant, a: Tenant, items: DeferredGet[]) => {
    await seedMoreOfB(t, b);
    for (const item of items) {
      for (const which of item.plan) {
        const first = item.repeat.get(which);
        if (!first) continue;
        const request = item.requestOf(which);
        if (
          item.shape(first, request.passed) !==
          item.shape(await item.call(which, request), request.passed)
        )
          findings.push({ op: item.op.name, case: which, problem: "muda com lote extra de B" });
      }
    }
    const c3Items = items.filter((item) => item.repeat.has("c3"));
    if (c3Items.length) {
      await seedMoreOfCompanyA(t, a);
      for (const item of c3Items) {
        const first = item.repeat.get("c3")!;
        const request = item.requestOf("c3");
        if (
          item.shape(first, request.passed) !==
          item.shape(await item.call("c3", request), request.passed)
        )
          findings.push({
            op: item.op.name,
            case: "c3",
            problem: "muda com lote extra da empresa de A",
          });
      }
    }
  };

  // Executa GETs primeiro (quase sempre somente leitura, compartilhando o mesmo
  // banco limpo) e depois operações de escrita, garantindo que o lote extra de
  // deferredGets rode sobre o banco limpo original sem perder nenhum caso.
  const ordered = [
    ...operations.filter((op) => op.method === "GET"),
    ...operations.filter((op) => op.method !== "GET"),
  ];
  let ranBatchForGets = false;

  for (const op of ordered) {
    if (op.method !== "GET" && deferredGets.length && !ranBatchForGets) {
      ranBatchForGets = true;
      const state = await getClean();
      clean = null;
      await checkBatch(state.env.t, state.env.b, state.env.a, deferredGets);
      deferredGets.length = 0;
    }
    const state = await getClean();
    const { t, a, b, companyA } = state.env;
    const { keys } = state;
    const pick = (tenant: Tenant) => (table: string) => {
      const id = tenant.ids[table]?.[0];
      if (!id) throw new Error(`${op.name}: tabela ${table} sem documento de ${tenant.name}`);
      return id;
    };
    const tenantOf = (which: Case, selector: string) =>
      which === "c1"
        ? b
        : which === "c2"
          ? selector === "companies"
            ? a
            : b
          : which.startsWith("c4:")
            ? selector === which.slice(3)
              ? b
              : a
            : a;
    const tenantIds = (tenant: Tenant) =>
      new Set(
        Object.entries(tenant.ids)
          .filter(([table]) => !globalTables.includes(table))
          .flatMap(([, list]) => list),
      );
    const aIds = tenantIds(a);
    const bIds = tenantIds(b);
    // Os CNPJs entram com os ids: o que a chave mandou pode voltar ecoado, o resto não.
    const forbidden = (which: Case) =>
      which === "c3"
        ? { markers: [companyA.marker], ids: new Set([...companyA.ids, cnpjs.A]) }
        : { markers: [b.marker], ids: new Set([...bIds, cnpjs.B]) };
    const forms = selectorForms(a, b);
    let calls = 0;
    const requestOf = (which: Case, ghosts = false) => {
      const passed: string[] = [];
      const by = (selector: string) => {
        const [table, form] = selector.split("#") as [string, string | undefined];
        const real = pick(tenantOf(which, selector))(table);
        const id = ghosts && forbidden(which).ids.has(real) ? ghost(table) : real;
        const value = form ? forms[form]!(id) : id;
        passed.push(value);
        return value;
      };
      const request = requestFor(
        op,
        by,
        `varredura-${(calls += 1)}`,
        options.overrides?.[op.name],
        document,
      );
      return { ...request, passed };
    };
    const signature = (which: Case) => {
      const { url, init } = requestOf(which);
      return `${url} ${init.body ?? ""}`;
    };
    const own = signature("c0");
    const selected = selectorsOf(op, document);
    const plan: Case[] = [
      "c0",
      ...(signature("c1") !== own ? (["c1"] as const) : []),
      ...(signature("c2") !== own && signature("c2") !== signature("c1") ? (["c2"] as const) : []),
      "c3",
      ...(selected.size > 1 ? [...selected].map((selector) => `c4:${selector}` as Case) : []),
    ];
    const call = async (which: Case, request: ReturnType<typeof requestOf>) => {
      const secret = which === "c3" ? keys.ungranted : keys.granted;
      const response = await t.fetch(request.url, {
        ...request.init,
        headers: { ...request.init.headers, Authorization: `Bearer ${secret}` },
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      const text = new TextDecoder().decode(bytes);
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // Download ou corpo vazio: fica o texto.
      }
      // O tamanho segue o corpo, já comparado; o `requestId` muda a cada chamada.
      const headers = [...response.headers]
        .filter(([name]) => !["x-request-id", "content-length"].includes(name.toLowerCase()))
        .map(([name, value]) => `${name}: ${value}`)
        .join("\n");
      return { status: response.status, text: `${headers}\n${text}`, headers, body };
    };
    /** Compara também as recusas HTTP, descontando o requestId e os valores enviados. */
    const shape = (outcome: RestOutcome, passed: string[]) => {
      const body = outcome.body as { requestId?: unknown } | null;
      const { requestId: _, ...rest } =
        body && typeof body === "object" ? body : { requestId: null, text: body };
      const answer = `${outcome.status} ${JSON.stringify(rest)}`;
      return passed.reduce(
        (out, value) => out.replaceAll(value, "<id>"),
        `${outcome.headers}\n${answer}`,
      );
    };
    const repeat = new Map<Case, RestOutcome>();
    let currentSnap = state.snap;
    let dirty = false;
    for (const which of plan) {
      const report = (problem: string) => findings.push({ op: op.name, case: which, problem });
      const request = requestOf(which);
      const outcome = await call(which, request);
      // Um id de A que a chave mandou e volta ecoado não mostra que a leitura trouxe A.
      options.onCall?.(op.name, which, outcome, {
        bringsA:
          outcome.text.includes(a.marker) ||
          [...aIds].some((id) => outcome.text.includes(id) && !request.passed.includes(id)),
      });
      const { markers, ids: hidden } = forbidden(which);
      const leaked = (text: string, echo: boolean) =>
        markers.find((m) => text.includes(m)) ??
        [...hidden].find((id) => text.includes(id) && (echo || !request.passed.includes(id)));
      const found = leaked(outcome.text, false);
      if (found) report(`resposta traz ${found}`);
      if (outcome.status >= 500 && which !== "c0")
        report(`falha ${outcome.status}: ${outcome.text.slice(-160)}`);
      /** O que mudou no banco entre os dois retratos e toca o que a chave não pode ver. */
      const checkWrites = (from: typeof currentSnap, to: typeof currentSnap) => {
        let changed = false;
        for (const [id, doc] of to) {
          if (from.get(id) === doc) continue;
          changed = true;
          const touched = (from.has(id) && hidden.has(id) ? id : undefined) ?? leaked(doc, true);
          if (touched) report(`escreveu em ${id} (${touched})`);
        }
        for (const id of from.keys()) {
          if (!to.has(id)) {
            changed = true;
            if (hidden.has(id)) report(`apagou ${id}`);
          }
        }
        return changed;
      };
      const after = await snapshot(t);
      if (checkWrites(currentSnap, after)) {
        dirty = true;
        currentSnap = after;
      }
      if (op.method === "GET") repeat.set(which, outcome);
      const ghosts = requestOf(which, true);
      if (which !== "c0" && ghosts.passed.join() !== request.passed.join()) {
        // A chamada com ids inexistentes também é real: o que ela escreve passa pelo oráculo.
        const ghostOutcome = await call(which, ghosts);
        const afterGhost = await snapshot(t);
        if (checkWrites(currentSnap, afterGhost)) {
          dirty = true;
          currentSnap = afterGhost;
        }
        const expected = shape(ghostOutcome, ghosts.passed);
        const got = shape(outcome, request.passed);
        if (got !== expected)
          report(
            `responde diferente de um id inexistente: ${got.slice(0, 120)} ≠ ${expected.slice(0, 120)}`,
          );
      }
    }
    if (dirty) {
      clean = null;
      if (repeat.size) await checkBatch(t, b, a, [{ op, plan, repeat, requestOf, call, shape }]);
    } else if (repeat.size) {
      deferredGets.push({ op, plan, repeat, requestOf, call, shape });
    }
  }
  if (deferredGets.length) {
    const state = await getClean();
    clean = null;
    await checkBatch(state.env.t, state.env.b, state.env.a, deferredGets);
    deferredGets.length = 0;
  }
  return findings;
}

/**
 * Chama cada operação de `operations` com um `X-Environment` que não é o ambiente da chave, seja o
 * outro ambiente, ausente ou desconhecido (#1329), e devolve a que não responde 403
 * `ENVIRONMENT_DENIED` ou escreve além da auditoria. A comparação do header vem logo depois da
 * chave: a recusa inteira, com corpo e cabeçalhos, é a mesma com ids de A, de B, inexistentes ou
 * malformados, com a empresa concedida ou não, com ou sem o escopo, e com a chave de qualquer um
 * dos ambientes. `overrides` completa caminho e corpo que precisam passar da validação de formato,
 * que vem antes.
 */
export async function sweepWrongEnvironment(
  operations: RestOperation[],
  options: Pick<
    NonNullable<Parameters<typeof sweepRestIsolation>[1]>,
    "modules" | "document" | "overrides"
  > = {},
) {
  const document = options.document ?? contract;
  const { t, a, b } = await tenantsTest(options.modules);
  const { granted, ungranted } = await prepareKeys(t, a, b);
  const forms = selectorForms(a, b);
  const scopeless = `fnfe_${"s".repeat(43)}`;
  const production = `fnfe_${"p".repeat(43)}`;
  const hashes = [await hashApiKey(scopeless), await hashApiKey(production)] as const;
  await t.run(async (ctx) => {
    const keyId = a.ids.apiKeys![0] as Id<"apiKeys">;
    const { _id, _creationTime, ...key } = (await ctx.db.get("apiKeys", keyId))!;
    await ctx.db.insert("apiKeys", { ...key, keyHash: hashes[0], scopes: [] });
    await ctx.db.insert("apiKeys", { ...key, keyHash: hashes[1], environment: "production" });
  });
  const keys = [
    ["chave com a empresa", granted, "production"],
    ["chave sem empresa", ungranted, "production"],
    ["chave sem escopo", scopeless, "production"],
    ["chave de produção", production, "sandbox"],
    ["sem header", granted, null],
    ["header desconhecido", granted, "prod"],
  ] as const;
  const ids: [string, (table: string) => string | undefined][] = [
    ["ids de A", (table) => a.ids[table]?.[0]],
    ["ids de B", (table) => b.ids[table]?.[0]],
    ["ids inexistentes", ghost],
    ["ids malformados", () => "INVALIDO"],
  ];
  const findings: { op: string; case: string; problem: string }[] = [];
  let calls = 0;
  // A primeira chamada rearma a retenção da telemetria; as outras só acrescentam a auditoria.
  await t.fetch("/v1/capabilities", {
    headers: { "X-Environment": "production", Authorization: `Bearer ${granted}` },
  });
  let before = await snapshot(t);
  for (const op of operations) {
    // O limite de requisições por minuto viria antes da recusa; o relógio é o simulado do teste.
    vi.setSystemTime(Date.now() + 60_000);
    // A recusa de cada header: ausente e desconhecido dizem a causa em `reason`.
    const refusals = new Map<string | null, string>();
    for (const [key, secret, environment] of keys)
      for (const [source, idOf] of ids) {
        const by = (selector: string) => {
          const [table, form] = selector.split("#") as [string, string | undefined];
          const id = idOf(table);
          if (!id) throw new Error(`${op.name}: tabela ${table} sem documento`);
          return form ? forms[form]!(id) : id;
        };
        const { url, init } = requestFor(
          op,
          by,
          `ambiente-${(calls += 1)}`,
          options.overrides?.[op.name],
          document,
        );
        const { "X-Environment": _, ...headers } = init.headers;
        const response = await t.fetch(url, {
          ...init,
          headers: {
            ...headers,
            ...(environment === null ? {} : { "X-Environment": environment }),
            Authorization: `Bearer ${secret}`,
          },
        });
        const text = await response.text();
        const report = (problem: string) =>
          findings.push({ op: op.name, case: `${key}, ${source}`, problem });
        if (response.status !== 403 || !text.includes('"ENVIRONMENT_DENIED"')) {
          report(`${response.status} ${text.slice(0, 160)}`);
          continue;
        }
        // O `requestId` muda a cada chamada, no corpo e no cabeçalho.
        const answer = JSON.stringify([
          { ...(JSON.parse(text) as object), requestId: null },
          [...response.headers].filter(([name]) => name.toLowerCase() !== "x-request-id"),
        ]);
        const expected = refusals.get(environment) ?? answer;
        refusals.set(environment, expected);
        if (answer !== expected) report(`recusa diferente: ${answer} ≠ ${expected}`);
      }
    const after = await snapshot(t);
    const changed = [...after].filter(([id, doc]) => before.get(id) !== doc).map(([id]) => id);
    const removed = [...before.keys()].filter((id) => !after.has(id));
    for (const id of [...changed, ...removed])
      // A trilha de auditoria registra a chamada recusada.
      if (!id.endsWith("operationalAudit"))
        findings.push({ op: op.name, case: "todas", problem: `escreveu em ${id}` });
    before = after;
  }
  return findings;
}

type IntegrationScope = (typeof integrationScopes)[number];
const isScope = (value: string): value is IntegrationScope =>
  (integrationScopes as readonly string[]).includes(value);

/**
 * Compara o escopo declarado de cada operação com o que o servidor exige da chave (#1413). Com a
 * concessão completa, a chave que tem só os escopos declarados não recebe `SCOPE_DENIED`, e a que
 * tem todos os outros recebe. `named` traduz o texto que não é nome de escopo. Os ids são os de A;
 * a rota que recusa os dados gerados antes de um segundo escopo só prova o primeiro.
 */
export async function sweepDeclaredScopes(
  operations: RestOperation[],
  options: {
    overrides?: NonNullable<Parameters<typeof sweepRestIsolation>[1]>["overrides"];
    named: Record<string, IntegrationScope[]>;
  },
) {
  const findings: { op: string; case: string; problem: string }[] = [];
  let env: Awaited<ReturnType<typeof tenantsTest>> | null = null;
  let secret = "";
  let calls = 0;
  for (const op of operations) {
    if (!env) {
      env = await tenantsTest();
      secret = (await prepareKeys(env.t, env.a, env.b)).granted;
    }
    const { t, a, b } = env;
    // O limite de requisições por minuto viria antes da recusa; o relógio é o simulado do teste.
    vi.setSystemTime(Date.now() + 60_000);
    const forms = selectorForms(a, b);
    const by = (selector: string) => {
      const [table, form] = selector.split("#") as [string, string | undefined];
      const id = a.ids[table]?.[0];
      if (!id) throw new Error(`${op.name}: tabela ${table} sem documento`);
      return form ? forms[form]!(id) : id;
    };
    // "x ou y": qualquer um basta. "x e y": os dois.
    const alternatives = op.scope.split(" ou ").map((alternative) =>
      alternative.split(" e ").flatMap((name) => {
        const scopes = isScope(name) ? [name] : options.named[name];
        if (!scopes) throw new Error(`${op.name}: escopo ${name} sem tradução`);
        return scopes;
      }),
    );
    const codeWith = async (scopes: IntegrationScope[]) => {
      await t.run((ctx) => ctx.db.patch("apiKeys", a.ids.apiKeys![0] as Id<"apiKeys">, { scopes }));
      const { url, init } = requestFor(
        op,
        by,
        `escopos-${(calls += 1)}`,
        options.overrides?.[op.name],
      );
      const response = await t.fetch(url, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${secret}` },
      });
      return `${response.status} ${/"code":"([A-Z_]+)"/.exec(await response.text())?.[1] ?? ""}`;
    };
    // As recusas vêm primeiro: não escrevem, e a chamada aceita pode mudar o recurso.
    const missing =
      alternatives.length > 1 ? [alternatives.flat()] : alternatives[0]!.map((s) => [s]);
    for (const absent of missing) {
      const code = await codeWith(integrationScopes.filter((scope) => !absent.includes(scope)));
      if (code !== "403 SCOPE_DENIED")
        findings.push({ op: op.name, case: `sem ${absent.join(", ")}`, problem: code });
    }
    for (const declared of alternatives) {
      const code = await codeWith(declared);
      if (code.endsWith("SCOPE_DENIED"))
        findings.push({ op: op.name, case: `só ${declared.join(", ")}`, problem: code });
    }
    if (op.method !== "GET") env = null;
  }
  return findings;
}
