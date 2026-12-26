import { readFileSync } from "node:fs";
import { ConvexError } from "convex/values";
import { expect, it } from "vite-plus/test";
import {
  decodeBoundCursor,
  encodeBoundCursor,
  handleCursorError,
  nextBoundCursor,
} from "./boundCursor";

const refused = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof ConvexError ? (error.data as { code: string }).code : "other";
  }
  return "accepted";
};

it("devolve o cursor nativo só para a mesma lista e recusa os demais com INVALID_CURSOR", () => {
  const cursor = encodeBoundCursor("empresa-a:sandbox", "nativo-1");
  expect(decodeBoundCursor(cursor, "empresa-a:sandbox")).toBe("nativo-1");
  expect(decodeBoundCursor(null, "empresa-a:sandbox")).toBeNull();
  expect(decodeBoundCursor("", "empresa-a:sandbox")).toBeNull();
  expect(refused(() => decodeBoundCursor(cursor, "empresa-b:sandbox"))).toBe("INVALID_CURSOR");
  expect(refused(() => decodeBoundCursor("não é base64", "x"))).toBe("INVALID_CURSOR");
  expect(refused(() => decodeBoundCursor(btoa("null"), "x"))).toBe("INVALID_CURSOR");
  expect(refused(() => decodeBoundCursor(btoa('{"binding":"x","cursor":3}'), "x"))).toBe(
    "INVALID_CURSOR",
  );
  expect(refused(() => decodeBoundCursor(cursor, "empresa-a:sandbox", () => false))).toBe(
    "INVALID_CURSOR",
  );
});

it("preserva falhas da consulta que não indicam um cursor inválido", () => {
  const failure = new Error("Database unavailable");
  expect(() => handleCursorError("cursor", failure)).toThrow(failure);
  const malformed = new SyntaxError("Unexpected end of JSON input");
  expect(() => handleCursorError("cursor", malformed)).toThrow(malformed);
  const payload = new Error('"payload" is not valid JSON');
  expect(() => handleCursorError("cursor", payload)).toThrow(payload);
  const invalid = new Error("InvalidCursor");
  expect(() => handleCursorError(null, invalid)).toThrow(invalid);
  expect(refused(() => handleCursorError("cursor", invalid))).toBe("INVALID_CURSOR");
  // The real Convex's text for a corrupted cursor (#1411).
  const corrupted = new Error("Failed to parse cursor");
  expect(refused(() => handleCursorError("cursor", corrupted))).toBe("INVALID_CURSOR");
  expect(() => handleCursorError(null, corrupted)).toThrow(corrupted);
});

it("o fim da lista não tem próximo cursor", () => {
  expect(nextBoundCursor("b", { isDone: true, continueCursor: "c" })).toBeNull();
  const next = nextBoundCursor("b", { isDone: false, continueCursor: "c" });
  expect(decodeBoundCursor(next, "b")).toBe("c");
});

/**
 * Toda operação do contrato com `cursor` e a prova do cursor adulterado. O mesmo defeito foi
 * corrigido lista a lista duas vezes (#833 e #1411): uma lista nova reprova aqui até alguém
 * dizer onde está a dela; a trava confere que a prova citada existe, não o que ela percorre.
 */
const documentLists =
  "documentRest.test.ts › cursor adulterado nas listas de documentos responde 400, e falha interna continua 503 (#1411)";
const convexLists: Record<string, string> = {
  listDocuments: documentLists,
  documentVersions: documentLists,
  documentEvents: documentLists,
  documentFiles: documentLists,
  listArtifacts: documentLists,
  listIssuances:
    "issuanceRest.test.ts › lista paginado e filtra por estado, só no projeto da chave",
  listNfeIssuances:
    "nfeIssuance.test.ts › cursor adulterado na lista responde 400, e falha interna continua 503 (#1411)",
  exportParts:
    "exports.test.ts › pagina as partes e recusa cursores inválidos ou de outra exportação sem retentativa",
  listWebhookDeliveries:
    "webhooks.test.ts › cursor adulterado na lista de entregas responde 400, e falha interna continua 503 (#1411)",
};
/** O cursor destas é uma posição que o próprio servidor confere; não chega ao `paginate`. */
const ownCursor = [
  "documentItems",
  "getCompany",
  "listCClassTrib",
  "listCCredPres",
  "listCfop",
  "listCompanies",
  "listCstIbsCbs",
  "listCstIbsCbsClassifications",
  "listMunicipalities",
  "listNcm",
];

it("toda lista com cursor do contrato tem a prova do cursor adulterado (#1411)", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  type Operation = { operationId: string; parameters?: { name: string }[] };
  const { paths } = JSON.parse(read("../../../docs/v1.0/openapi.json")) as {
    paths: Record<string, Record<string, Operation>>;
  };
  const withCursor = Object.values(paths)
    .flatMap((methods) => Object.values(methods))
    .filter((operation) => operation.parameters?.some(({ name }) => name === "cursor"))
    .map((operation) => operation.operationId);
  expect(withCursor.sort()).toEqual([...Object.keys(convexLists), ...ownCursor].sort());
  for (const proof of new Set(Object.values(convexLists))) {
    const [file, title] = proof.split(" › ") as [string, string];
    const source = read(`../${file}`);
    expect(source, proof).toContain(`it("${title}"`);
    expect(source, proof).toContain("cursorAnswers(");
  }
});
