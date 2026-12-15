// @vitest-environment jsdom
import { ConvexError } from "convex/values";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { PageOfflineError } from "./connection";
import {
  describeError,
  installErrorReporting,
  reportError,
  resetErrorReporting,
} from "./error-report";

/** #665: o que o console relata ao operador, e o que fica de fora. Dados fictícios. */
afterEach(() => resetErrorReporting());
const route = "/_authenticated/app/$organizationSlug/documents";

describe("relato de erro do console", () => {
  it("no erro recuperável #520 do React, classifica e saneia a causa original", () => {
    const message = "Minified React error #520; visit https://react.dev/errors/520";
    const recovered = (cause: Error) => new Error(message, { cause });
    const cause = new TypeError("Cannot read properties of undefined (reading 'privado')");
    cause.stack =
      "TypeError: x\n    at f (https://nfe.example.invalid/assets/issuances-abc.js:2:34)";
    expect(describeError(recovered(cause), route)).toEqual({
      source: "console",
      kind: "TypeError",
      where: route,
      message: "Cannot read properties of undefined (reading '…')",
      frame: "assets/issuances-abc.js:2:34",
      sha: "local",
    });
    expect(describeError(recovered(new ConvexError({ code: "NOT_FOUND" })), route)).toBeNull();
    expect(describeError(recovered(new TypeError("Failed to fetch")), route)).toBeNull();
    expect(describeError(new Error(message), route)?.kind).toBe("Error");
    expect(describeError(new Error("outra falha", { cause }), route)?.kind).toBe("Error");
  });

  it("relata a falha da tela com a rota-modelo e a mensagem saneada", () => {
    const error = new TypeError("Cannot read properties of undefined (reading 'items')");
    error.stack = `TypeError: x\n    at f (https://nfe.example.invalid/assets/documents-abc.js:1:2345)`;
    expect(describeError(error, route)).toEqual({
      source: "console",
      kind: "TypeError",
      where: route,
      message: "Cannot read properties of undefined (reading '…')",
      frame: "assets/documents-abc.js:1:2345",
      sha: "local",
    });
  });

  it("uma função do Convex que falhou sem resposta do domínio é defeito do backend", () => {
    const error = new Error(
      "[CONVEX Q(documents:list)] [Request ID: 1a2b3c4d] Server Error\n  Called by client",
    );
    expect(describeError(error, route)).toEqual({
      source: "convex",
      kind: "ServerError",
      where: "documents:list",
      sha: "local",
    });
  });

  it("não relata recusa do domínio, rede fora, chunk que não chegou nem script de outra origem", () => {
    for (const error of [
      new ConvexError({ code: "NOT_FOUND" }),
      new PageOfflineError(new TypeError("Failed to fetch")),
      new TypeError("Failed to fetch"),
      new TypeError("Failed to fetch dynamically imported module: https://x/assets/a.js"),
      new Error("Connection lost while action was in flight"),
      "Script error.",
    ])
      expect(describeError(error, route)).toBeNull();
  });

  it("manda cada falha uma vez e no máximo cinco por carga da página", () => {
    const sent: string[] = [];
    const send = (body: string) => sent.push(body);
    const boom = new TypeError("x is not a function");
    reportError(boom, send);
    reportError(boom, send);
    for (let index = 0; index < 10; index += 1)
      reportError(new TypeError(`fn${"x".repeat(index)} is not a function`), send);
    expect(sent).toHaveLength(5);
    expect(JSON.parse(sent[0]!)).toMatchObject({ source: "console", kind: "TypeError" });
  });

  it("um envio que falha não vira outra falha da tela", () => {
    expect(() =>
      reportError(new TypeError("boom"), () => {
        throw new Error("sem rede");
      }),
    ).not.toThrow();
  });

  it("liga os erros de fora do React com a rota atual e ignora script de outra origem", () => {
    const target = new EventTarget() as Window & EventTarget;
    Object.defineProperty(target, "location", { value: { origin: "https://nfe.example.invalid" } });
    const send = vi.fn();
    installErrorReporting(() => route, target, send);
    const failure = (filename: string, error: unknown) =>
      Object.assign(new Event("error"), { filename, error, message: "" });
    target.dispatchEvent(failure("chrome-extension://abc/content.js", new TypeError("extensão")));
    target.dispatchEvent(
      failure("https://nfe.example.invalid/assets/main-abc.js", new TypeError("nossa")),
    );
    target.dispatchEvent(
      Object.assign(new Event("unhandledrejection"), { reason: new RangeError("promessa") }),
    );
    expect(send.mock.calls.map(([body]) => JSON.parse(body as string))).toMatchObject([
      { source: "console", kind: "TypeError", where: route },
      { source: "console", kind: "RangeError", where: route },
    ]);
  });
});
