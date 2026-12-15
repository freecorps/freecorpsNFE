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
});

it("o fim da lista não tem próximo cursor", () => {
  const empty = nextBoundCursor("b", { isDone: false, continueCursor: "" });
  expect(decodeBoundCursor(empty, "b")).toBe("");
  expect(nextBoundCursor("b", { isDone: true, continueCursor: "c" })).toBeNull();
  const next = nextBoundCursor("b", { isDone: false, continueCursor: "c" });
  expect(decodeBoundCursor(next, "b")).toBe("c");
});
