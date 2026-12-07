import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { format } from "vite-plus/fmt";
import { renderSdkResources, sdkResources } from "./sdk-resources.mjs";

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
      "# Referência REST gerada\n\nGerada por `bun run contracts:generate`. Edite `packages/contracts/src/external.ts`.\n\n| Operação SDK | Método do SDK | Método | Rota | Escopo | Retry automático |\n| --- | --- | --- | --- | --- | --- |\n" +
      Object.entries(document.paths)
        .flatMap(([path, methods]) =>
          Object.entries(methods).map(([method, operation]) => {
            const op =
              /** @type {{ operationId: string, "x-scope": string, "x-retry-policy": string }} */ (
                operation
              );
            const sdk = sdkMethods.get(op.operationId);
            return `| ${op.operationId} | ${sdk ? `\`${sdk}\`` : "—"} | ${method.toUpperCase()} | \`${path}\` | ${op["x-scope"]} | ${op["x-retry-policy"]} |`;
          }),
        )
        .join("\n") +
      "\n\nSchemas completos, opcionais, limites e respostas estão em [openapi.json](openapi.json).\n",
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
