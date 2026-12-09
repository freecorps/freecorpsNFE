import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { CHANGES_DIR, collectChangelog, fragmentEntries } from "../lib/changelog.mjs";
import { repoRoot } from "../lib/repo-root.mjs";

const changelog = [
  "# Changelog",
  "",
  "## Não publicado",
  "",
  "Entradas novas ficam em `changes/`.",
  "",
  "- Entrada antiga,",
  "  em duas linhas.",
  "",
].join("\n");

describe("changelog em fragmentos", () => {
  it("põe os fragmentos no topo da seção, na ordem dada, antes das entradas que já estavam", () => {
    const result = collectChangelog(changelog, [
      { name: "nova.md", text: "- Mais nova,\n  em duas linhas.\n" },
      { name: "outra.md", text: "\r\n- Uma.\r\n- Duas.\r\n" },
    ]);
    expect(result).toBe(
      [
        "# Changelog",
        "",
        "## Não publicado",
        "",
        "Entradas novas ficam em `changes/`.",
        "",
        "- Mais nova,",
        "  em duas linhas.",
        "- Uma.",
        "- Duas.",
        "- Entrada antiga,",
        "  em duas linhas.",
        "",
      ].join("\n"),
    );
  });

  it("preenche a seção vazia sem colar na seção seguinte", () => {
    const empty = "# Changelog\n\n## Não publicado\n\n## 1.0.0\n\n- Velha.\n";
    expect(collectChangelog(empty, [{ name: "a.md", text: "- Nova.\n" }])).toBe(
      "# Changelog\n\n## Não publicado\n\n- Nova.\n\n## 1.0.0\n\n- Velha.\n",
    );
  });

  it("sem fragmentos, devolve o arquivo como estava", () => {
    expect(collectChangelog(changelog, [])).toBe(changelog);
  });

  it("recusa nome fora do padrão, texto que não é lista e título", () => {
    expect(() => fragmentEntries("Minha Mudança.md", "- x")).toThrow("<slug>.md");
    expect(() => fragmentEntries("a.txt", "- x")).toThrow("<slug>.md");
    expect(() => fragmentEntries("a.md", "Texto solto.")).toThrow('("- ")');
    expect(() => fragmentEntries("a.md", "- x\n\n## Título")).toThrow("título");
    expect(() => collectChangelog("# Changelog\n", [{ name: "a.md", text: "- x" }])).toThrow(
      "Não publicado",
    );
  });

  it("cada fragmento de changes/ tem nome e formato que a coleta aceita", () => {
    // Só os fragmentos: o CHANGELOG.md continua documentação, que nenhum teste lê.
    for (const name of readdirSync(join(repoRoot, CHANGES_DIR)).filter((n) => n !== "README.md"))
      expect(() =>
        fragmentEntries(name, readFileSync(join(repoRoot, CHANGES_DIR, name), "utf8")),
      ).not.toThrow();
  });
});
