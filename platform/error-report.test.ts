import { describe, expect, it } from "vite-plus/test";
import {
  bundleFrame,
  engineMessage,
  errorFingerprintInput,
  parseErrorReport,
} from "./error-report";

/**
 * #665: o relato de erro sai sem dado. Dados fictícios: CNPJ de exemplo com dígito válido, chave
 * de acesso sintética, nomes, e-mail e token inventados.
 */
describe("mensagem do relato de erro", () => {
  it("deixa sair só a frase do motor sobre um nome do código", () => {
    for (const message of [
      "documents.map is not a function",
      "(intermediate value).items is not iterable",
      "chave is not defined",
      "Cannot access 'company' before initialization",
      `can't access property "items", data is undefined`,
      "undefined is not an object (evaluating 'data.items')",
      "Invalid time value",
    ])
      expect(engineMessage(message), message).toBe(message);
    // A chave lida pode ser um valor do momento (`obj[slug]`): some.
    expect(engineMessage("Cannot read properties of undefined (reading 'padaria_joao')")).toBe(
      "Cannot read properties of undefined (reading '…')",
    );
    expect(engineMessage("Cannot set properties of null (setting 'value')")).toBe(
      "Cannot set properties of null (setting '…')",
    );
    expect(engineMessage("fn2 is not a function")).toBe("fn# is not a function");
    // O saneamento repetido (navegador, Worker, Convex) dá o mesmo resultado.
    const once = engineMessage("Cannot read properties of undefined (reading 'x')");
    expect(engineMessage(once)).toBe(once);
    expect(engineMessage("x is not a function\n    at f (https://a/assets/main.js:1:2)")).toBe(
      "x is not a function",
    );
  });

  it("não deixa sair mensagem com valor, mesmo do motor, nem texto próprio", () => {
    for (const message of [
      "Falha ao gravar 11.222.333/0001-81",
      "chave 35261211222333000181550010000000011000000010",
      "<NFe><emit><xNome>Empresa Fictícia</xNome></emit></NFe>",
      "para pessoa@cliente.invalid",
      "token fnfe_live_0123456789abcdefghijABCDEFGHIJ",
      // Frases do motor que interpolam o valor sem aspas, ou com um apóstrofo no meio.
      "Cannot use 'in' operator to search for 'x' in Padaria Sao Jose LTDA",
      "Cannot convert Padaria Sao Jose to a BigInt",
      "Iterator value Joao da Silva is not an entry object",
      "Invalid time zone specified: Maria Souza",
      "URL constructor: Fulano Beltrano is not a valid URL.",
      `"O'Reilly Comercio de Alimentos" is not a function`,
      "Cannot create property 'x' on string 'Padaria D'Ouro Comercio'",
      `Unexpected token 'E', "Empresa Fictícia Ltda" is not valid JSON`,
      "Empresa Fictícia sem perfil",
      "x".repeat(300),
    ])
      expect(engineMessage(message), message).toBe("");
  });
});

describe("relato de erro", () => {
  it("aceita só as origens pedidas e neutraliza campo fora do formato", () => {
    const input = {
      source: "console",
      kind: "TypeError",
      where: "/_authenticated/app/$organizationSlug/documents",
      message: "documents.map is not a function",
      frame: "assets/main-abc123.js:1:2345",
      sha: "a".repeat(40),
      cookie: "sessão",
    };
    expect(parseErrorReport(input)).toEqual({
      source: "console",
      kind: "TypeError",
      where: "/_authenticated/app/$organizationSlug/documents",
      message: "documents.map is not a function",
      frame: "assets/main-abc123.js:1:2345",
      sha: "a".repeat(40),
    });
    expect(parseErrorReport({ ...input, source: "worker" }, ["console", "convex"])).toBeNull();
    expect(parseErrorReport(null)).toBeNull();
    expect(
      parseErrorReport({
        source: "convex",
        kind: "<script>",
        where: "/app/empresa ficticia/documents",
        message: "Empresa Fictícia sem perfil",
        frame: "https://nfe.example.invalid/assets/main.js:1:2",
        sha: "main",
      }),
    ).toEqual({ source: "convex", kind: "Error", where: "unknown" });
    // Um caminho com um número de nota ou id vira `unknown`.
    expect(parseErrorReport({ ...input, where: "/documents/35261211222333" })?.where).toBe(
      "unknown",
    );
  });

  it("dois defeitos sem mensagem na mesma tela são linhas diferentes pelo quadro", () => {
    const base = { source: "console", kind: "Error", where: "/documents" } as const;
    expect(errorFingerprintInput({ ...base, frame: "assets/a.js:1:2" })).not.toBe(
      errorFingerprintInput({ ...base, frame: "assets/b.js:1:2" }),
    );
  });

  it("guarda do stack só o quadro do bundle, sem host", () => {
    expect(
      bundleFrame(
        "TypeError: x\n    at f (https://nfe.example.invalid/assets/main-abc123.js:1:2345)\n    at g",
      ),
    ).toBe("assets/main-abc123.js:1:2345");
    expect(
      bundleFrame("TypeError: x\n    at chrome-extension://abc/content.js:1:2"),
    ).toBeUndefined();
    expect(bundleFrame(undefined)).toBeUndefined();
  });
});
