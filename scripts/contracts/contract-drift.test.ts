import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vite-plus/test";
import { routes } from "../../packages/contracts/src/external";
import { fieldDocs, operationDocs } from "../../packages/contracts/src/operationDocs";
import { operationErrors } from "../../packages/contracts/src/operationErrors";
import { renderContractArtifacts, staleContractArtifacts } from "../lib/contract-artifacts.mjs";
import { documentationGaps, openApi } from "../lib/external-contract.mjs";
import { repoRoot } from "../lib/repo-root.mjs";

// Prova no CI que `contracts:check` recusa uma mudança de contrato sem os
// artefatos derivados regenerados e que a regeneração restaura a concordância.
// A mudança é feita no objeto de rotas que a geração lê, nunca nos arquivos do
// checkout; a regeneração grava numa pasta temporária.
const root = repoRoot;
const temporary: string[] = [];
const derivedFromRoutes = ["docs/v1.0/openapi.json", "docs/v1.0/API-REFERENCE.md"];
// A new route also adds a method to the SDK resources (#149); a scope does not reach them.
const derivedWithSdk = [...derivedFromRoutes, "packages/sdk/src/resources.ts"];
type Route = (typeof routes)[keyof typeof routes];
const mutable = routes as unknown as typeof routes & Record<string, Route | undefined>;
type Doc = (typeof operationDocs)[keyof typeof operationDocs];
const mutableDocs = operationDocs as unknown as Record<string, Doc | undefined>;
type Errors = (typeof operationErrors)[keyof typeof operationErrors];
const mutableErrors = operationErrors as unknown as Record<string, Errors | undefined>;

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

it("accepts the committed derived artifacts of the current contract", async () => {
  expect(staleContractArtifacts(await renderContractArtifacts(openApi()), root)).toEqual([]);
});

it.each([
  {
    change: "scope of an existing route",
    derived: derivedFromRoutes,
    apply: () => {
      const route = mutable.getExport;
      const scope = route.scope;
      (route as { scope: string }).scope = "documents:drift-probe";
      return () => void ((route as { scope: string }).scope = scope);
    },
  },
  {
    change: "new route",
    derived: derivedWithSdk,
    apply: () => {
      mutable.driftProbe = { ...mutable.getExport, path: "/v1/drift-probe/{exportId}" };
      mutableDocs.driftProbe = operationDocs.getExport;
      mutableErrors.driftProbe = operationErrors.getExport;
      return () => {
        delete mutable.driftProbe;
        delete mutableDocs.driftProbe;
        delete mutableErrors.driftProbe;
      };
    },
  },
])(
  "rejects a $change without regenerated artifacts and accepts the regeneration",
  async ({ apply, derived }) => {
    const restore = apply();
    try {
      const changed = await renderContractArtifacts(openApi());
      expect(staleContractArtifacts(changed, root)).toEqual(derived);
      expect(staleContractArtifacts(changed, regenerate(changed))).toEqual([]);
    } finally {
      restore();
    }
    expect(staleContractArtifacts(await renderContractArtifacts(openApi()), root)).toEqual([]);
  },
);

it.each([
  { gap: "documentation", strip: () => undefined },
  { gap: "summary", strip: (doc: Doc) => ({ ...doc, summary: " " }) },
  { gap: "description", strip: (doc: Doc) => ({ ...doc, description: "" }) },
  { gap: "example", strip: (doc: Doc) => ({ ...doc, example: undefined }) },
])("refuses to generate an operation without $gap (#661)", ({ strip }) => {
  const doc = operationDocs.getExport;
  mutableDocs.getExport = strip(doc) as Doc | undefined;
  try {
    expect(() => openApi()).toThrow("Operação sem resumo, descrição ou exemplo: getExport");
  } finally {
    mutableDocs.getExport = doc;
  }
  expect(openApi().paths["/v1/exports/{exportId}"]?.get).toMatchObject({ summary: doc.summary });
});

it("refuses to generate a parameter without description (#661)", () => {
  const text = fieldDocs.exportId;
  delete fieldDocs.exportId;
  try {
    expect(() => openApi()).toThrow("Parâmetro sem descrição: getExport exportId");
  } finally {
    fieldDocs.exportId = text!;
  }
});

it("refuses to generate an operation without its declared errors (#661)", () => {
  const spec = mutableErrors.getExport;
  delete mutableErrors.getExport;
  try {
    expect(() => openApi()).toThrow("Operação sem erros declarados: getExport");
  } finally {
    mutableErrors.getExport = spec;
  }
});

it("documents every parameter and the error statuses of every operation (#661)", () => {
  const document = openApi();
  expect(documentationGaps(document)).toEqual([]);
  // A document that lost them is reported: the description, the 401 and every error status.
  const gapped = structuredClone(document);
  const getExport = gapped.paths["/v1/exports/{exportId}"]!.get as {
    parameters: { description?: string }[];
    responses: Record<string, unknown>;
  };
  delete getExport.parameters[1]!.description;
  delete getExport.responses["401"];
  const upload = gapped.paths["/v1/import-upload"]!.post as { responses: Record<string, unknown> };
  upload.responses = { 200: upload.responses["200"], default: upload.responses.default };
  expect(documentationGaps(gapped)).toEqual([
    "uploadImport: sem resposta de erro",
    "getExport: parâmetro exportId",
    "getExport: sem 401",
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
