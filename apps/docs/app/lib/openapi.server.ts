import { createOpenAPI } from "fumadocs-openapi/server";
import openapi from "../../../../docs/v1.0/openapi.json";
import {
  apiDescription,
  apiGroup,
  apiGroupOrder,
  apiOperations,
  apiSlug,
  type Spec,
} from "./openapi.ts";
import { operationMarkdown, type OperationInput } from "./api-markdown.ts";

// API reference generated from docs/v1.0/openapi.json at build time. Each
// operation becomes its own small OpenAPI document, holding only the schemas
// it references: the page props carry the document, and the whole contract
// (about 1.5 MB since the error statuses of #661) on every page would be
// wasteful. No size limit depends on it: only the build reads the file.
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Document = {
  openapi: string;
  info: { title: string; version: string; description?: string };
  servers?: { url: string }[];
  security?: Json;
  paths: Record<string, Record<string, Record<string, Json>>>;
  components: { securitySchemes?: Record<string, Json>; schemas: Record<string, Json> };
};

const spec = openapi as unknown as Document;

function references(value: Json, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) references(item, found);
  else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      if (key === "$ref" && typeof item === "string") {
        const name = item.replace("#/components/schemas/", "");
        if (!found.has(name) && spec.components.schemas[name]) {
          found.add(name);
          references(spec.components.schemas[name], found);
        }
      } else references(item, found);
    }
  return found;
}

function operationDocument(path: string, method: string): Document {
  const operation = spec.paths[path]![method]!;
  const schemas = [...references(operation as Json)].sort();
  const scope = typeof operation["x-scope"] === "string" ? operation["x-scope"] : null;
  return {
    openapi: spec.openapi,
    info: { title: spec.info.title, version: spec.info.version },
    // The hosted API, as in the quickstart; a self-hosted installation has its own.
    servers: [{ url: "https://api.nfe.freecorps.com.br" }],
    security: spec.security,
    paths: {
      [path]: {
        [method]: {
          // The summary is the page and sidebar title; the operationId shows under it.
          ...operation,
          // What the operation does, from the contract, then the key's scope.
          description: [
            typeof operation.description === "string" ? operation.description : "",
            scope ? `Escopo da chave: \`${scope}\`.` : "",
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      },
    },
    components: {
      securitySchemes: spec.components.securitySchemes,
      schemas: Object.fromEntries(schemas.map((name) => [name, spec.components.schemas[name]!])),
    },
  };
}

const operations = apiOperations(spec as unknown as Spec);

// The operation of a reference page, by its slug (`api/<slug>`), for the search index.
export const operationBySlug = new Map(operations.map((op) => [apiSlug(op.operationId), op]));

// Plain description of each reference page, by slug: meta description, search
// result and the previous/next cards. The page body keeps the full Markdown.
const descriptions = new Map(
  operations.map((op) => [
    apiSlug(op.operationId),
    apiDescription(spec.paths[op.path]![op.method] as { description?: string }, op.method, op.path),
  ]),
);
export function apiPageDescription(slug: string) {
  const description = descriptions.get(slug);
  if (!description) throw new Error(`Página da referência sem operação: ${slug}`);
  return description;
}

// The page and sidebar title is the operation's summary in the contract, in
// Portuguese; contracts:generate already refuses an operation without one, and
// the build stops here too instead of publishing a page without a title.
for (const op of operations) {
  const { summary } = spec.paths[op.path]![op.method]!;
  if (typeof summary !== "string" || !summary.trim())
    throw new Error(`Operação sem resumo no contrato: ${op.operationId}`);
}

export const openapiServer = createOpenAPI({
  input: Object.fromEntries(
    operations.map((op) => [op.operationId, () => operationDocument(op.path, op.method)]),
  ) as never,
});

// Sidebar order of the reference: one separator per resource, in the order of
// apiGroupOrder, operations in contract order.
export function apiMeta() {
  const byGroup = new Map<string, string[]>();
  for (const op of operations) {
    const group = apiGroup(op.path);
    byGroup.set(group, [...(byGroup.get(group) ?? []), apiSlug(op.operationId)]);
  }
  const order = [...byGroup.keys()].sort(
    (a, b) =>
      (apiGroupOrder.indexOf(a) + 1 || 99) - (apiGroupOrder.indexOf(b) + 1 || 99) ||
      a.localeCompare(b),
  );
  return {
    title: "Referência da API",
    pages: order.flatMap((group) => [`---${group}---`, ...byGroup.get(group)!]),
  };
}

// /docs/api/<slug>.md for each operation, from the same document as its page
// (api-markdown.ts), keyed by its file under /docs like the guides.
export function apiMarkdownFiles() {
  return Object.fromEntries(
    operations.map((op) => {
      const document = operationDocument(op.path, op.method);
      const operation = document.paths[op.path]![op.method]!;
      return [
        `api/${apiSlug(op.operationId)}.md`,
        operationMarkdown({
          // Checked above: every operation has a summary.
          title: operation.summary as string,
          operationId: op.operationId,
          method: op.method,
          path: op.path,
          server: document.servers![0]!.url,
          operation: operation as unknown as OperationInput["operation"],
          security: document.security as OperationInput["security"],
          securitySchemes: document.components.securitySchemes as OperationInput["securitySchemes"],
          schemas: document.components.schemas as OperationInput["schemas"],
        }),
      ];
    }),
  );
}
