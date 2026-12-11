import { describe, expect, it } from "vite-plus/test";
import { highlightExample, type Token } from "./example-highlight.ts";

const text = (lines: Token[][]) => lines.map((line) => line.map((t) => t.text).join("")).join("\n");
const classOf = (lines: Token[][], piece: string) =>
  lines.flat().find((token) => token.text === piece)?.className;

const curl = `curl -X POST "https://api.nfe.freecorps.com.br/v1/issuances" \\
  -H "X-Environment: sandbox" \\
  -H "Content-Type: application/json" \\
  -d '{
    "companyId": "string"
  }'`;

const fetchCode = `fetch("https://api.nfe.freecorps.com.br/v1/issuances", {
  method: "POST",
  headers: {
    "X-Environment": "sandbox"
  },
  body: JSON.stringify({ amount: "10.00", reused: true })
});`;

const json = `{
  "id": "iss_1",
  "reused": false,
  "total": 1500.25,
  "items": [null]
}`;

describe("highlightExample", () => {
  it.each([
    ["bash", curl],
    ["js", fetchCode],
    ["json", json],
    ["python", "print('x')"],
    ["js", "call( : x"],
    ["bash", "--first -X POST\n# fim"],
  ])("devolve o código %s inteiro, linha a linha, sem perder caractere", (lang, code) => {
    const lines = highlightExample(code, lang);
    expect(text(lines)).toBe(code);
    expect(lines).toHaveLength(code.split("\n").length);
  });

  it("pinta comando, opções e textos do curl", () => {
    const lines = highlightExample(curl, "bash");
    expect(classOf(lines, "curl")).toBe("tk-e6eee8");
    expect(classOf(lines, "-X")).toBe("tk-efffbe");
    expect(classOf(lines, "-H")).toBe("tk-efffbe");
    expect(classOf(lines, '"X-Environment: sandbox"')).toBe("tk-b9d8c4");
  });

  it("separa chamada, chave, texto e constante no fetch", () => {
    const lines = highlightExample(fetchCode, "js");
    expect(classOf(lines, "fetch")).toBe("tk-e6eee8");
    expect(classOf(lines, "method")).toBe("tk-b4c7bb");
    expect(classOf(lines, '"POST"')).toBe("tk-b9d8c4");
    expect(classOf(lines, '"X-Environment"')).toBe("tk-b4c7bb");
    expect(classOf(lines, "true")).toBe("tk-efffbe");
  });

  it("distingue chave de valor no JSON", () => {
    const lines = highlightExample(json, "json");
    expect(classOf(lines, '"id"')).toBe("tk-b4c7bb");
    expect(classOf(lines, '"iss_1"')).toBe("tk-b9d8c4");
    expect(classOf(lines, "1500.25")).toBe("tk-efffbe");
    expect(classOf(lines, "false")).toBe("tk-efffbe");
    expect(classOf(lines, "null")).toBe("tk-efffbe");
  });
});
