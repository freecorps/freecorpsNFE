import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vite-plus/test";
import { renderContractArtifacts, staleContractArtifacts } from "../lib/contract-artifacts.mjs";
import { documentationGaps, openApi } from "../lib/external-contract.mjs";
import { repoRoot } from "../lib/repo-root.mjs";

// Prova no CI que `contracts:check` recusa uma mudança de contrato sem os
// artefatos derivados regenerados e que a regeneração restaura a concordância.
// A mudança é feita no objeto de rotas que a geração lê, nunca nos arquivos do
// checkout; a regeneração grava numa pasta temporária.
const root = repoRoot;
const temporary: string[] = [];

const regenerate = (artifacts: Record<string, string>) => {
  const folder = mkdtempSync(join(tmpdir(), "fnfe-contract-drift-"));
  temporary.push(folder);
  for (const [path, content] of Object.entries(artifacts)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  return folder;
};

afterEach(() => {
  for (const folder of temporary.splice(0)) rmSync(folder, { recursive: true, force: true });
});

it("publishes Idempotency-Key as each route's retry policy treats it", () => {
  const operations = Object.values(openApi().paths).flatMap((methods) =>
    Object.values(methods as Record<string, Record<string, unknown>>),
  );
  const required: Record<string, unknown> = {};
  for (const operation of operations) {
    const parameters = operation.parameters as { name: string; required: boolean }[];
    required[operation.operationId as string] = parameters.find(
      (parameter) => parameter.name === "Idempotency-Key",
    )?.required;
  }
  expect(required).toMatchObject({
    reserveImport: true,
    testWebhookEndpoint: true,
    createWebhookEndpoint: false,
    rotateWebhookSecret: undefined,
    listWebhookEndpoints: undefined,
  });
});

it("accepts the committed derived artifacts of the current contract", async () => {
  expect(staleContractArtifacts(await renderContractArtifacts(openApi()), root)).toEqual([]);
});

it("documents the group, every parameter and the error statuses of every operation (#661)", () => {
  const document = openApi();
  expect(documentationGaps(document)).toEqual([]);
  // A document that lost them is reported: the description, the 401, every error status and the tag.
  const gapped = structuredClone(document);
  const getExport = gapped.paths["/v1/exports/{exportId}"]!.get as {
    parameters: { description?: string }[];
    responses: Record<string, unknown>;
  };
  delete getExport.parameters[1]!.description;
  delete getExport.responses["401"];
  const upload = gapped.paths["/v1/import-upload"]!.post as { responses: Record<string, unknown> };
  upload.responses = { 200: upload.responses["200"], default: upload.responses.default };
  delete (gapped.paths["/v1/capabilities"]!.get as { tags?: string[] }).tags;
  expect(documentationGaps(gapped)).toEqual([
    "uploadImport: sem resposta de erro",
    "getExport: parâmetro exportId",
    "getExport: sem 401",
    "getCapabilities: sem tag",
  ]);
});

it("rejects a hand-edited or missing derived file while the contract is unchanged", async () => {
  const current = await renderContractArtifacts(openApi());
  const openapi = current["docs/v1.0/openapi.json"];
  const reference = current["docs/v1.0/API-REFERENCE.md"];
  if (openapi === undefined || reference === undefined)
    throw new Error("The contract renders both derived files");
  const folder = regenerate(current);
  writeFileSync(join(folder, "docs/v1.0/openapi.json"), openapi + "\n");
  unlinkSync(join(folder, "docs/v1.0/API-REFERENCE.md"));
  expect(staleContractArtifacts(current, folder)).toEqual([
    "docs/v1.0/openapi.json",
    "docs/v1.0/API-REFERENCE.md",
  ]);
  // Uma cópia com fim de linha do Windows continua concordante.
  writeFileSync(join(folder, "docs/v1.0/openapi.json"), openapi.replaceAll("\n", "\r\n"));
  writeFileSync(join(folder, "docs/v1.0/API-REFERENCE.md"), reference);
  expect(staleContractArtifacts(current, folder)).toEqual([]);
});
