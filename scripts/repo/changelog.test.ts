import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  collectChangelog,
  collectFragments,
  listEntries,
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

  it("traz a entrada que só começa igual a uma existente", () => {
    const base =
      "# Changelog\n\n## Não publicado\n\n- Ajusta o login. (#12)\n- Outra,\n  com mais.\n";
    const result = collectChangelog(base, [
      { name: "a.md", text: "- Ajusta o login.\n" },
      { name: "b.md", text: "- Outra,\n" },
    ]);
    expect(result).toContain("- Ajusta o login.\n- Outra,\n- Ajusta o login. (#12)");
  });

  it("compara só com Não publicado e insere só as entradas que faltam", () => {
    const released =
      "# Changelog\n\n## Não publicado\n\n- Já aqui.\n\n## 1.0.0\n\n- Corrige o login.\n";
    const result = collectChangelog(released, [
      { name: "a.md", text: "- Corrige o login.\n" },
      { name: "b.md", text: "- Já aqui.\n- Nova.\n- Nova.\n" },
    ]);
    expect(result).toBe(
      "# Changelog\n\n## Não publicado\n\n- Corrige o login.\n- Nova.\n- Já aqui.\n\n## 1.0.0\n\n- Corrige o login.\n",
    );
  });

  it("separa as entradas com as linhas recuadas e sem o texto solto", () => {
    expect(listEntries("Intro.\n\n- A,\n  a2.\n\n- B.\n## Título\n  recuo solto\n")).toEqual([
      "- A,\n  a2.",
      "- B.",
    ]);
  });
});

describe("changelog:collect num repositório", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function repository() {
    const root = mkdtempSync(join(tmpdir(), "fnfe-changelog-"));
    dirs.push(root);
    const git = (date: string, ...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@example.invalid",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        {
          cwd: root,
          stdio: "ignore",
          env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
        },
      );
    git("2026-01-01T00:00:00Z", "init", "-q");
    mkdirSync(join(root, "changes"));
    writeFileSync(join(root, "CHANGELOG.md"), changelog);
    writeFileSync(join(root, "changes/README.md"), "# Fragmentos\n");
    return { root, git };
  }
  const add = (root: string, name: string, text: string) =>
    writeFileSync(join(root, "changes", name), text);

  it("traz do mais novo ao mais antigo pelo commit que criou cada um e apaga só os fragmentos", () => {
    const { root, git } = repository();
    add(root, "antigo.md", "- Antigo.\n");
    git("2026-01-02T00:00:00Z", "add", "-A");
    git("2026-01-02T00:00:00Z", "commit", "-qm", "antigo");
    add(root, "novo.md", "- Novo.\n");
    git("2026-01-03T00:00:00Z", "add", "-A");
    git("2026-01-03T00:00:00Z", "commit", "-qm", "novo");
    // Editar o antigo depois não muda a data que conta, a do commit que o criou.
    add(root, "antigo.md", "- Antigo, revisto.\n");
    git("2026-01-04T00:00:00Z", "commit", "-qam", "revisão");
    add(root, "sem-commit.md", "- Sem commit.\n");
    writeFileSync(join(root, "changes/.DS_Store"), "x");

    expect(collectFragments(root)).toEqual({
      added: ["sem-commit.md", "novo.md", "antigo.md"],
      present: [],
    });
    expect(readFileSync(join(root, "CHANGELOG.md"), "utf8")).toContain(
      "- Sem commit.\n- Novo.\n- Antigo, revisto.\n- Entrada antiga,",
    );
    for (const name of ["sem-commit.md", "novo.md", "antigo.md"])
      expect(existsSync(join(root, "changes", name)), name).toBe(false);
    expect(existsSync(join(root, "changes/README.md"))).toBe(true);
    expect(existsSync(join(root, "changes/.DS_Store"))).toBe(true);
    expect(collectFragments(root)).toEqual({ added: [], present: [] });

    // Uma coleta que gravou e não apagou: na seguinte, o fragmento só sai da pasta.
    add(root, "novo.md", "- Novo.\n");
    const before = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    expect(collectFragments(root)).toEqual({ added: [], present: ["novo.md"] });
    expect(readFileSync(join(root, "CHANGELOG.md"), "utf8")).toBe(before);
    expect(existsSync(join(root, "changes/novo.md"))).toBe(false);
  });

  it("recusa um fragmento inválido sem gravar nem apagar nada", () => {
    const { root } = repository();
    add(root, "bom.md", "- Bom.\n");
    add(root, "Ruim.md", "- Ruim.\n");
    expect(() => collectFragments(root)).toThrow("<slug>.md");
    expect(readFileSync(join(root, "CHANGELOG.md"), "utf8")).toBe(changelog);
    expect(existsSync(join(root, "changes/bom.md"))).toBe(true);
  });
});
