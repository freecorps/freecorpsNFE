import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { format } from "vite-plus/fmt";
import { renderSdkResources, sdkResources } from "./sdk-resources.mjs";

/**
 * The list formats of the contract as they are (#661), detected from each response schema. The
 * unification in `data.page` changes the contract and waits for a major version.
 * @typedef {"page" | "top-level" | "items" | "unpaged"} ListFormat
 */
const listFormats = /** @type {const} */ ({
  page: {
    title: "`data.page` e `data.nextCursor`",
    text: "A página fica em `data.page` e o cursor da próxima em `data.nextCursor`.",
    shape: '{ "data": { "page": [ ... ], "nextCursor": "..." }, "requestId": "..." }',
  },
  "top-level": {
    title: "`data` como lista e `nextCursor` ao lado de `data`",
    text: "`data` é a própria lista e o cursor fica na raiz da resposta, fora de `data`.",
    shape: '{ "data": [ ... ], "nextCursor": "...", "requestId": "..." }',
  },
  items: {
    title: "`data.items` e `data.nextCursor`",
    text: "A página fica em `data.items`, não em `data.page`; o cursor, em `data.nextCursor`.",
    shape: '{ "data": { "items": [ ... ], "nextCursor": "..." }, "requestId": "..." }',
  },
  unpaged: {
    title: "`data` como lista, sem cursor",
    text: "A resposta traz a lista inteira em `data`, sem `cursor` nem `limit`.",
    shape: '{ "data": [ ... ], "requestId": "..." }',
  },
});
/**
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
/** @param {ReturnType<typeof import("./external-contract.mjs").openApi>} document */
function paginationSection(document) {
  /** @type {Record<ListFormat, string[]>} */
  const groups = { page: [], "top-level": [], items: [], unpaged: [] };
  for (const methods of Object.values(document.paths))
    for (const operation of Object.values(methods)) {
      const id = /** @type {{ operationId: string }} */ (operation).operationId;
      const format = listFormat(document.components.schemas[`${id}Response`]);
      if (format) groups[format].push(id);
    }
  return (
    "\n\n## Paginação\n\nAs listas usam hoje três formatos de página, mais as listas sem cursor. As paginadas recebem `cursor` e `limit` (de 1 a 50, ou o máximo menor da rota) e devolvem o cursor `null` na última página. Unificar tudo em `data.page` muda o contrato e fica para uma versão major (#661).\n" +
    Object.entries(listFormats)
      .map(
        ([format, { title, text, shape }]) =>
          `\n### ${title}\n\n${text}\n\n\`\`\`json\n${shape}\n\`\`\`\n\n${groups[/** @type {ListFormat} */ (format)].map((id) => `\`${id}\``).join(", ")}.\n`,
      )
      .join("")
  );
}

/**
 * Renders every file derived from the REST contract, keyed by its path
 * relative to the repository root. `contracts:generate` writes these bytes and
 * `contracts:check` compares them, so both use this single rendering.
 * @param {ReturnType<typeof import("./external-contract.mjs").openApi>} document
 * @returns {Promise<Record<string, string>>}
 */
export async function renderContractArtifacts(document) {
  /** @type {Map<string, string>} */
  const sdkMethods = new Map(
    [...sdkResources(document).values()].flatMap((group) =>
      [...group.values()].map((m) => [m.operationId, `client.${m.resource}.${m.method}`]),
    ),
  );
  /** @type {Record<string, string>} */
  const sources = {
    "docs/v1.0/openapi.json": JSON.stringify(document, null, 2) + "\n",
    "docs/v1.0/API-REFERENCE.md":
      "# Referência REST gerada\n\nGerada por `bun run contracts:generate`. Edite `packages/contracts/src/external.ts`; resumo, descrição e exemplo de cada operação ficam em `packages/contracts/src/operationDocs.ts`.\n\n| Operação SDK | Resumo | Método do SDK | Método | Rota | Escopo | Repetição automática |\n| --- | --- | --- | --- | --- | --- | --- |\n" +
      Object.entries(document.paths)
        .flatMap(([path, methods]) =>
          Object.entries(methods).map(([method, operation]) => {
            const op =
              /** @type {{ operationId: string, summary: string, "x-scope": string, "x-retry-policy": string }} */ (
                operation
              );
            const sdk = sdkMethods.get(op.operationId);
            return `| ${op.operationId} | ${op.summary} | ${sdk ? `\`${sdk}\`` : "—"} | ${method.toUpperCase()} | \`${path}\` | ${op["x-scope"]} | ${op["x-retry-policy"]} |`;
          }),
        )
        .join("\n") +
      paginationSection(document) +
      "\nSchemas completos, opcionais, limites, descrições, exemplos e respostas estão em [openapi.json](openapi.json).\n",
    "packages/sdk/src/resources.ts": renderSdkResources(document),
  };
  /** @type {Record<string, string>} */
  const artifacts = {};
  for (const [path, source] of Object.entries(sources)) {
    const formatted = await format(path, source);
    if (formatted.errors.length) throw new Error(`Falha ao formatar ${path}`);
    artifacts[path] = formatted.code;
  }
  return artifacts;
}

/**
 * Paths whose committed bytes differ from the rendering, including absent
 * files. Line endings from a Windows checkout are not a difference.
 * @param {Record<string, string>} artifacts
 * @param {string} root
 */
export function staleContractArtifacts(artifacts, root = ".") {
  return Object.entries(artifacts)
    .filter(([path, content]) => {
      const file = join(root, path);
      return !existsSync(file) || readFileSync(file, "utf8").replaceAll("\r\n", "\n") !== content;
    })
    .map(([path]) => path);
}
