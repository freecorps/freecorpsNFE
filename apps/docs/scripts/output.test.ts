import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { pageProblems, rewriteHtml, splitMarkdown } from "./output.mjs";

describe("saída da documentação", () => {
  it("separa o Markdown de cada guia e retira o mapa da saída", () => {
    const root = mkdtempSync(join(tmpdir(), "docs-out-"));
    try {
      writeFileSync(
        join(root, "markdown.json"),
        JSON.stringify({ "index.md": "# Início", "guia.md": "# Guia" }),
      );
      writeFileSync(join(root, "markdown.json.data"), "dados");
      expect(splitMarkdown(root)).toEqual(["guia.md", "index.md"]);
      expect(readFileSync(join(root, "guia.md"), "utf8")).toBe("# Guia");
      expect(existsSync(join(root, "markdown.json"))).toBe(false);
      expect(existsSync(join(root, "markdown.json.data"))).toBe(false);
      for (const name of ["../fora.md", "guia.html", "/abs.md", "Guia.md"]) {
        writeFileSync(join(root, "markdown.json"), JSON.stringify({ [name]: "x" }));
        expect(() => splitMarkdown(root), name).toThrow(/Markdown inválido/);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("move scripts e estilos inline para fora do HTML", () => {
    const rules = new Map<string, string>();
    const scripts = new Map<string, string>();
    const { html, styleBlocks } = rewriteHtml(
      '<head></head><p style="color:&quot;red&quot;">x</p><script>a()</script>' +
        '<script type="module">b()</script><script src="/c.js"></script><script> </script>' +
        "<style>.r{}</style>",
      rules,
      (name: string, body: string) => scripts.set(name, body),
    );
    expect([...scripts.values()]).toEqual(["a()", "b()"]);
    expect(html).toContain('<script type="module" src="/docs/assets/inline/');
    expect(html).toContain('<script src="/c.js"></script>');
    expect([...rules.values()]).toEqual(['color:"red"']);
    expect(html).toMatch(/<p data-fd-style="[0-9a-f]{10}">/);
    expect(styleBlocks).toEqual([".r{}"]);
    expect(pageProblems(html)).toEqual([]);
  });

  it("recusa o que a CSP bloquearia ou o que só aparece com JavaScript", () => {
    expect(pageProblems("<script>x()</script>")).toEqual(["Script inline"]);
    expect(pageProblems('<p style="x">')).toEqual(["Atributo style"]);
    expect(pageProblems('<a onclick="x()">')).toEqual(["Handler inline"]);
    expect(pageProblems('<div hidden id="S:0">')).toEqual(["Fragmento adiado"]);
    expect(pageProblems("<span>[object Object]</span>")).toEqual(["Objeto renderizado como texto"]);
  });
});
