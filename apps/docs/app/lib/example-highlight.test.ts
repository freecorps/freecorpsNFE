import { describe, expect, it } from "vite-plus/test";
import { highlightExample, type Token } from "./example-highlight.ts";

const text = (lines: Token[][]) => lines.map((line) => line.map((t) => t.text).join("")).join("\n");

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
});
