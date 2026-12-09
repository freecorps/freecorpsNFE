import { describe, expect, it } from "vite-plus/test";
import {
  collectChangelog,
  fragmentEntries,
  fragmentFiles,
  newestFirst,
} from "../lib/changelog.mjs";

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

  it("não traz de novo um fragmento que já está no arquivo", () => {
    const once = collectChangelog(changelog, [{ name: "a.md", text: "- Nova.\n" }]);
    const again = collectChangelog(once, [
      { name: "a.md", text: "- Nova.\n" },
      { name: "b.md", text: "- Outra.\n" },
    ]);
    expect(again.match(/- Nova\./g)).toHaveLength(1);
    expect(again).toContain("- Outra.\n- Nova.\n");
    expect(collectChangelog(once, [{ name: "a.md", text: "- Nova." }])).toBe(once);
  });

  it("lê de changes/ só os fragmentos, sem README.md nem ocultos, e mantém o nome inválido", () => {
    expect(fragmentFiles(["README.md", ".gitkeep", ".DS_Store", "a.md", "Errado.md"])).toEqual([
      "a.md",
      "Errado.md",
    ]);
  });

  it("ordena do mais novo para o mais antigo, com o sem commit primeiro e empate pelo nome", () => {
    const order = newestFirst([
      { name: "velho.md", at: 100 },
      { name: "b.md", at: 200 },
      { name: "a.md", at: 200 },
      { name: "sem-commit-b.md", at: Number.POSITIVE_INFINITY },
      { name: "sem-commit-a.md", at: Number.POSITIVE_INFINITY },
    ]).map(({ name }) => name);
    expect(order).toEqual(["sem-commit-a.md", "sem-commit-b.md", "a.md", "b.md", "velho.md"]);
  });
});
