// Camada por recurso do SDK (#149), gerada do mesmo OpenAPI que `contracts:generate` grava.
// `client.companies.list({ limit: 20 })` é açúcar sobre
// `client.call("listCompanies", { path: {}, query: { limit: 20 }, body: {} })`.
//
// Regras, todas mecânicas:
// - Recurso: o primeiro segmento do path depois de /v1. Um segmento composto agrupa pelo
//   substantivo inicial, no plural: `webhook-endpoints` e `webhook-deliveries` → `webhooks`,
//   `document-artifacts` → `documents`, `export-parts` → `exports`.
// - Método: o operationId sem o substantivo do recurso, no plural ou no singular, onde ele
//   aparecer como palavra: `listCompanies` → `list`, `rotateWebhookSecret` → `rotateSecret`,
//   `documentItems` → `items`. Sem o substantivo, fica o operationId (`controlCapture`).
// - Argumentos: cada parâmetro de path, na ordem do path, vira um argumento posicional; query e
//   body viram um objeto só, omitido quando a rota não tem nenhum dos dois e opcional quando
//   nenhum campo é obrigatório; por último vêm as opções de `call` (`idempotencyKey`, `signal`).
// - Um nome de campo que exista na query e no body da mesma rota, um método vazio ou repetido
//   no recurso param a geração: a saída é mudar o contrato, não escolher um lado em silêncio.
// - Transferências binárias entram só onde o cliente já tem o método (`downloadOriginal`,
//   `downloadDanfe`, `downloadIssuanceArtifact`, `downloadNfeIssuanceArtifact`); as de ticket ficam fora (`skippedTransfers`).
// - Paginação: cada lista com cursor entra em `paginatedRoutes` com o formato que a resposta tem
//   (`listFormat`), e `client.paginate` segue o cursor por ele. Uma lista paginada sem `cursor` na
//   query também para a geração.
// Uma operação nova fora dessas regras também para a geração.

/** @typedef {"page" | "top-level" | "items" | "unpaged"} ListFormat */
/**
 * Where a list response keeps its page and the next cursor (#661), read from its JSON Schema.
 * @param {any} schema JSON Schema of a route response.
 * @returns {ListFormat | null}
 */
export function listFormat(schema) {
  const data = schema?.properties?.data;
  if (!data) return null;
  if (data.type === "array") return schema.properties.nextCursor ? "top-level" : "unpaged";
  if (data.properties?.page?.type === "array" && data.properties.nextCursor) return "page";
  if (data.properties?.items?.type === "array" && data.properties.nextCursor) return "items";
  return null;
}

/**
 * The lists of `/v1` published before the rule, with the format each answers. Every other list
 * answers `data.page` and `data.nextCursor`: changing these four breaks REST clients and the
 * published SDK, so they stay until a major version breaks for another reason (maintainer
 * decision of 17/12/2026, #887).
 * @type {Record<string, ListFormat>}
 */
const legacyListFormats = {
  listCompanies: "top-level",
  listWebhookDeliveries: "items",
  importHistory: "unpaged",
  listWebhookEndpoints: "unpaged",
};
/**
 * Lists whose format breaks the rule above: a new list outside `data.page`, a `list…` or
 * `…History` operation in no known format, or one of the four that no longer answers its
 * recorded format (then the record must change with it).
 * @param {{ paths: Record<string, Record<string, any>>, components: { schemas: Record<string, unknown> } }} document
 */
export function listFormatFailures(document) {
  const failures = [];
  const seen = new Set();
  for (const methods of Object.values(document.paths))
    for (const operation of Object.values(methods)) {
      const id = operation.operationId;
      const format = listFormat(document.components.schemas[`${id}Response`]);
      // A `list…` or `…History` operation is a list by name, even in a shape `listFormat` does
      // not know; a list with a cursor in an unknown shape is refused by `paginatedRoutes`.
      if (!format) {
        if (/^list[A-Z]|History$/.test(id)) failures.push(`${id}: lista sem formato reconhecido`);
        continue;
      }
      const expected = legacyListFormats[id] ?? "page";
      if (id in legacyListFormats) seen.add(id);
      if (format !== expected) failures.push(`${id}: lista em ${format}, esperado ${expected}`);
    }
  for (const id of Object.keys(legacyListFormats))
    if (!seen.has(id)) failures.push(`${id}: lista registrada sem esse formato no contrato`);
  return failures;
}

/**
 * Routes that take `cursor` without returning a list. `getCompany` shares the query of
 * `listCompanies` (`companyPagination`) and answers one company; the cursor changes nothing.
 */
const cursorWithoutList = new Set(["getCompany"]);
/**
 * The paginated lists, in contract order, with the format of each page.
 * @param {{ paths: Record<string, Record<string, any>>, components: { schemas: Record<string, unknown> } }} document
 * @returns {[string, Exclude<ListFormat, "unpaged">][]}
 */
export function paginatedRoutes(document) {
  /** @type {[string, Exclude<ListFormat, "unpaged">][]} */
  const routes = [];
  for (const methods of Object.values(document.paths))
    for (const operation of Object.values(methods)) {
      const id = operation.operationId;
      const format = listFormat(document.components.schemas[`${id}Response`]);
      const cursor = (operation.parameters ?? []).some(
        (p) => p.in === "query" && p.name === "cursor",
      );
      if (format && format !== "unpaged") {
        if (!cursor) throw new Error(`${id}: lista paginada sem cursor na query`);
        routes.push([id, format]);
      } else if (cursor && !cursorWithoutList.has(id))
        throw new Error(`${id}: cursor na query, mas a resposta não tem um formato de página`);
    }
  return routes;
}

/** Transfers the client implements by hand; the resource method delegates to it. */
const binaryDownloads = new Set([
  "downloadOriginal",
  "downloadDanfe",
  "downloadIssuanceArtifact",
  "downloadNfeIssuanceArtifact",
]);
/** Ticket transfers keep their own client method (`upload`) or have none: no resource method. */
export const skippedTransfers = new Set(["uploadImport", "downloadExportPart"]);

const capitalize = (word) => word[0].toUpperCase() + word.slice(1);
const camel = (segment) => segment.replace(/-(\w)/g, (_, c) => c.toUpperCase());

/** `webhook-endpoints` → `webhooks`; `companies` → `companies`. */
export function resourceOf(path) {
  const segment = /^\/v1\/([a-z-]+)/.exec(path)?.[1];
  if (!segment) throw new Error(`Path sem recurso: ${path}`);
  const [head, ...rest] = segment.split("-");
  return rest.length ? `${head}s` : camel(segment);
}

/** `listCompanies` in `companies` → `list`; `documentItems` in `documents` → `items`. */
export function methodOf(operationId, resource) {
  const plural = resource;
  const singular = plural.endsWith("ies")
    ? `${plural.slice(0, -3)}y`
    : plural.endsWith("s")
      ? plural.slice(0, -1)
      : plural;
  for (const noun of [plural, singular]) {
    const word = new RegExp(`^${noun}(?=[A-Z])|${capitalize(noun)}(?=[A-Z]|$)`);
    if (word.test(operationId)) {
      const rest = operationId.replace(word, "");
      return rest ? rest[0].toLowerCase() + rest.slice(1) : "";
    }
  }
  return operationId;
}

/**
 * Every generated method, grouped by resource.
 * @param {{ paths: Record<string, Record<string, any>>, components: { schemas: Record<string, unknown> } }} document
 */
export function sdkResources(document) {
  /** @type {Map<string, Map<string, any>>} */
  const resources = new Map();
  for (const [path, methods] of Object.entries(document.paths))
    for (const [verb, operation] of Object.entries(methods)) {
      const id = operation.operationId;
      if (skippedTransfers.has(id)) continue;
      // JSON routes are the ones `openApi()` gives a `<operationId>Request` schema; the rest are
      // transfers, written by hand in packages/contracts.
      const transfer = !document.components.schemas[`${id}Request`];
      if (transfer && !binaryDownloads.has(id))
        throw new Error(`${id}: transferência sem regra no SDK; inclua ou exclua no gerador`);
      const parameters = operation.parameters ?? [];
      const pathNames = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      for (const name of pathNames) {
        const schema = parameters.find((p) => p.in === "path" && p.name === name)?.schema;
        if (schema?.type !== "string")
          throw new Error(`${id}: parâmetro de path ${name} sem string`);
      }
      const query = parameters.filter((p) => p.in === "query");
      // A transfer's params are typed `{ name: string }` each: only required string queries fit.
      if (transfer && query.some((p) => !p.required || p.schema?.type !== "string"))
        throw new Error(`${id}: transferência com query opcional ou não textual`);
      const body = operation.requestBody?.content?.["application/json"]?.schema;
      const bodyFields = Object.keys(body?.properties ?? {});
      if (body && body.type !== "object") throw new Error(`${id}: body não é objeto`);
      for (const field of bodyFields)
        if (query.some((p) => p.name === field))
          throw new Error(`${id}: campo ${field} na query e no body; renomeie no contrato`);
      const resource = resourceOf(path);
      const method = methodOf(id, resource);
      const group = resources.get(resource) ?? resources.set(resource, new Map()).get(resource);
      if (!method || group.has(method))
        throw new Error(`${id}: método ${resource}.${method || "(vazio)"} vazio ou repetido`);
      group.set(method, {
        resource,
        method,
        operationId: id,
        verb: verb.toUpperCase(),
        path,
        pathNames,
        query: query.map((p) => p.name),
        params: query.length + bodyFields.length > 0,
        required: query.some((p) => p.required) || (body?.required?.length ?? 0) > 0,
        transfer,
        retry: operation["x-retry-policy"],
      });
    }
  // Resources in alphabetical order; inside each, JSON routes in contract order, then transfers.
  return new Map(
    [...resources]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([resource, methods]) => [
        resource,
        new Map([...methods].sort(([, a], [, b]) => Number(a.transfer) - Number(b.transfer))),
      ]),
  );
}

/** Source of packages/sdk/src/resources.ts. */
export function renderSdkResources(document) {
  const resources = sdkResources(document);
  const lines = [
    "// SPDX-License-Identifier: MIT",
    "// Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA",
    "// Gerado por `bun run contracts:generate` (scripts/lib/sdk-resources.mjs). Não edite.",
    'import type { RequestOf, ResponseOf, RouteName } from "../../contracts/src/external.js";',
    'import type { CallOptions } from "./index.js";',
    "",
    "/** Query and body of a route in one object; the SDK splits them again by the query names. */",
    'type Params<K extends RouteName> = Flat<Fields<RequestOf<K>["query"]> & Fields<RequestOf<K>["body"]>>;',
    "/** Drops the `Record<string, never>` of an empty query or body. */",
    "type Fields<T> = { [P in keyof T as string extends P ? never : P]: T[P] };",
    "type Flat<T> = { [P in keyof T]: T[P] };",
    "/** Binary downloads take only a signal: they never retry and send no idempotency key. */",
    'type TransferOptions = Pick<CallOptions, "signal">;',
    "",
  ];
  const typeName = (resource) => `${capitalize(resource)}Resource`;
  for (const [resource, methods] of resources) {
    lines.push(`export interface ${typeName(resource)} {`);
    for (const m of methods.values()) {
      const args = m.pathNames.map((name) => `${name}: string`);
      if (m.transfer) {
        args.push(`params: { ${m.query.map((name) => `${name}: string`).join("; ")} }`);
        args.push("options?: TransferOptions");
      } else {
        if (m.params) args.push(`params${m.required ? "" : "?"}: Params<"${m.operationId}">`);
        args.push("options?: CallOptions");
      }
      const result = m.transfer ? "Uint8Array" : `ResponseOf<"${m.operationId}">`;
      lines.push(
        `  /** \`${m.verb} ${m.path}\` · \`${m.operationId}\` · retry ${m.retry} */`,
        `  readonly ${m.method}: (${args.join(", ")}) => Promise<${result}>;`,
      );
    }
    lines.push("}");
  }
  lines.push(
    "",
    "/** The resources of `FreecorpsClient`. */",
    "export interface Resources {",
    ...[...resources.keys()].map((resource) => `  readonly ${resource}: ${typeName(resource)};`),
    "}",
    "",
    "/**",
    " * How each method calls the client: the operation, its path parameters in argument order,",
    " * its query names (every other field goes to the body) and whether it takes a params object.",
    " * A transfer delegates to the client method of the same name.",
    " */",
    "export const resourceOperations = {",
  );
  for (const [resource, methods] of resources) {
    lines.push(`  ${resource}: {`);
    for (const m of methods.values())
      lines.push(
        `    ${m.method}: { operation: "${m.operationId}", path: ${JSON.stringify(m.pathNames)}, query: ${JSON.stringify(m.query)}, params: ${m.params}, transfer: ${m.transfer} },`,
      );
    lines.push("  },");
  }
  lines.push(
    "} as const;",
    "",
    "/**",
    " * Where each paginated list keeps its page and the next cursor (#661), read from the contract:",
    " * `page` is `data.page` with `data.nextCursor`; `top-level`, `data` as the list with `nextCursor`",
    " * beside it; `items`, `data.items` with `data.nextCursor`. `client.paginate` follows the cursor",
    " * by it. Lists without a cursor are not here.",
    " */",
    "export const paginatedRoutes = {",
    ...paginatedRoutes(document).map(([id, format]) => `  ${id}: "${format}",`),
    "} as const;",
    "",
  );
  return lines.join("\n");
}
