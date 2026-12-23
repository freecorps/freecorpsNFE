import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  BUDGET_GUIDE,
  BUDGET_LABEL,
  BUDGET_ROUTES,
  PRINCIPAL_CHUNKS,
  compareBudget,
  consoleViolations,
  measureConsole,
  updatedCeilings,
} from "../lib/budget.mjs";

const base = {
  console: { gzipBytes: { "assets/main.js": 1000, total: 5000 } },
  benchmarks: { home: { bytesRead: 100, documentsRead: 10 } },
};

describe("medição do console", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function build(files: Record<string, string>) {
    const dist = mkdtempSync(join(tmpdir(), "fnfe-budget-"));
    dirs.push(dist);
    mkdirSync(join(dist, "assets"));
    mkdirSync(join(dist, ".vite"));
    mkdirSync(join(dist, "docs/assets"), { recursive: true });
    for (const [path, content] of Object.entries({ ...routes, ...docs, ...files }))
      writeFileSync(join(dist, path), content);
    return dist;
  }
  const gz = (text: string) => gzipSync(Buffer.from(text), { level: 9 }).length;
  // theme.js fica na raiz, sem hash; os demais em assets/, com hash.
  const principal = Object.fromEntries(
    PRINCIPAL_CHUNKS.map((name) => [
      name.startsWith("assets/") ? name.replace(/(\.\w+)$/, "-Ab1_-Xy9$1") : name,
      `/* ${name} */`.repeat(20),
    ]),
  );

  // Cada chave de rota com seu chunk, todos importando o chunk comum; o manifesto traz os hashes.
  const keys = [...new Set(Object.values(BUDGET_ROUTES).flat())];
  const file = (key: string) => `assets/r${keys.indexOf(key)}-Ab1_-Xy9.js`;
  const manifest = (dynamic: Record<string, string[]> = {}) =>
    JSON.stringify({
      ...Object.fromEntries(
        keys.map((key) => [
          key.replace(/^(_.*)(\.js)$/, "$1-Ab1_-Xy9$2"),
          { file: file(key), imports: ["_comum-Ab1_-Xy9.js"], dynamicImports: dynamic[key] ?? [] },
        ]),
      ),
      "_comum-Ab1_-Xy9.js": { file: "assets/comum-Ab1_-Xy9.js" },
      "src/secao.tsx": { file: "assets/secao-Ab1_-Xy9.js" },
    });
  const routes = {
    ".vite/manifest.json": manifest(),
    "assets/comum-Ab1_-Xy9.js": "comum",
    ...Object.fromEntries(keys.map((key) => [file(key), key])),
  };

  const guide = `${BUDGET_GUIDE.slice(1)}.html`;
  const docs = {
    [guide]:
      '<link rel="modulepreload" href="/docs/assets/entry-Ab1_-Xy9.js"/><link rel="stylesheet" href="/docs/assets/root-Ab1_-Xy9.css"/>',
    "docs/assets/entry-Ab1_-Xy9.js": "entrada do guia",
    "docs/assets/root-Ab1_-Xy9.css": "folha do site",
    "docs/assets/busca-Ab1_-Xy9.js": "diálogo que só carrega ao abrir a busca",
  };

  it("mede o que o guia anuncia e tudo o que o site tem, fora do total do painel", () => {
    const measured = measureConsole(build(principal));
    expect(measured[BUDGET_GUIDE]).toBe(gz("entrada do guia"));
    expect(measured["docs/total"]).toBe(
      gz("entrada do guia") + gz("folha do site") + gz("diálogo que só carrega ao abrir a busca"),
    );
    const busier = measureConsole(
      build({ ...principal, "docs/assets/busca-Ab1_-Xy9.js": "outra biblioteca" }),
    );
    expect(busier.total).toBe(measured.total);
    expect(() => measureConsole(build({ ...principal, [guide]: "<head></head>" }))).toThrow(
      BUDGET_GUIDE,
    );
  });

  it("soma em cada rota o fechamento por import estático, uma vez cada arquivo", () => {
    const dist = build({
      ...principal,
      "assets/secao-Ab1_-Xy9.js": "seção que a página só baixa quando aberta",
      ".vite/manifest.json": manifest({ "src/companies/companies.tsx": ["src/secao.tsx"] }),
    });
    const measured = measureConsole(dist);
    for (const [route, own] of Object.entries(BUDGET_ROUTES))
      expect(measured[route], route).toBe(gz("comum") + own.reduce((sum, key) => sum + gz(key), 0));
  });

  it("reprova a rota que cresce acima do teto, mesmo com o resto na faixa", () => {
    const measured = measureConsole(build(principal));
    const ceilings = { ...updatedCeilings(undefined, measured), total: 1e6 };
    const grown = "src/companies/companies.tsx";
    const text = Array.from({ length: 600 }, (_, index) => index.toString(36)).join();
    const after = measureConsole(build({ ...principal, [file(grown)]: text }));
    expect(
      consoleViolations({ ...ceilings, total: after.total! }, after).map(
        ({ name, problem }) => `${name}: ${problem}`,
      ),
    ).toEqual(["/app/:org/companies: acima"]);
  });

  it("recusa rota cuja chave saiu do manifesto", () => {
    const { "src/documents/documents.tsx": _, ...rest } = JSON.parse(manifest());
    expect(() =>
      measureConsole(build({ ...principal, ".vite/manifest.json": JSON.stringify(rest) })),
    ).toThrow("src/documents/documents.tsx");
  });

  it("mede o pacote carimbado com um commit como o build de SHA em zeros", () => {
    const stamped = (sha: string) =>
      build({
        ...principal,
        "assets/console-shared-Ab1_-Xy9.js": `v="${sha}",short="${sha.slice(0, 7)}",x=1`,
      });
    const zeros = measureConsole(stamped("0".repeat(40)));
    for (const sha of [
      "3f9c1e7ab2d4856097fedcba1234567890abcdef",
      "24164526c0ffee00112233445566778899aabbcc",
    ]) {
      expect(measureConsole(stamped(sha), sha)).toEqual(zeros);
      expect(measureConsole(stamped(sha))).not.toEqual(zeros);
    }
    expect(() => measureConsole(build(principal), "")).toThrow("commit do build");
  });

  it("recusa chunk principal ausente ou repetido e aceita rotas com o mesmo nome estável", () => {
    const { "assets/console-shared-Ab1_-Xy9.js": _, ...withoutShared } = principal;
    expect(() => measureConsole(build(withoutShared))).toThrow("assets/console-shared.js");
    expect(() =>
      measureConsole(build({ ...principal, "assets/main-Zz9_-Yy8.js": "outro" })),
    ).toThrow("assets/main.js");
    const twins = measureConsole(
      build({ ...principal, "assets/client-Qw3rTy12.js": "a", "assets/client-Zx9-_Kp4.js": "b" }),
    );
    const principalSum = PRINCIPAL_CHUNKS.reduce((sum, name) => sum + twins[name]!, 0);
    const routeSum = keys.reduce((sum, key) => sum + gz(key), gz("comum"));
    expect(twins.total).toBe(principalSum + routeSum + gz("a") + gz("b"));
  });
});

describe("tetos do console", () => {
  it("aponta o medido acima do teto, o teto folgado e o nome sem par", () => {
    expect(
      consoleViolations({ a: 10_000, b: 10_000, c: 3 }, { a: 10_001, b: 9_487, d: 4 }),
    ).toEqual([
      { name: "a", ceiling: 10_000, measured: 10_001, problem: "acima" },
      { name: "b", ceiling: 10_000, measured: 9_487, problem: "folgado" },
      { name: "c", ceiling: 3, measured: undefined, problem: "ausente" },
      { name: "d", ceiling: undefined, measured: 4, problem: "ausente" },
    ]);
  });

  it("deixa duas PRs que crescem dentro da folga entrarem sem tocar o arquivo", () => {
    const base = { "assets/main.js": 79_801, total: 865_087 };
    const ceilings = updatedCeilings(undefined, base);
    const first = { "assets/main.js": 79_801 + 300, total: 865_087 + 900 };
    const both = { "assets/main.js": 79_801 + 600, total: 865_087 + 1_800 };
    expect(updatedCeilings(ceilings, first)).toEqual(ceilings);
    expect(consoleViolations(ceilings, both)).toEqual([]);
  });
});

describe("compare contra a base no Git", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** Repositório com a base num commit e o budget.json da PR na árvore. */
  function repository(baseBudget: unknown, headBudget: unknown) {
    const root = mkdtempSync(join(tmpdir(), "fnfe-budget-git-"));
    dirs.push(root);
    const git = (...args: string[]) =>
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
        },
      );
    git("init", "-q");
    if (baseBudget === null) writeFileSync(join(root, "outro.txt"), "x");
    else writeFileSync(join(root, "budget.json"), JSON.stringify(baseBudget));
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    if (headBudget === null) rmSync(join(root, "budget.json"), { force: true });
    else writeFileSync(join(root, "budget.json"), JSON.stringify(headBudget));
    return root;
  }
  const raised = { ...base, console: { gzipBytes: { "assets/main.js": 1001, total: 5000 } } };
  const run = (root: string, labels: string[], ref = "HEAD") => {
    let read = 0;
    const lines: string[] = [];
    const result = compareBudget({
      root,
      base: ref,
      log: (line) => lines.push(line),
      readLabels: () => {
        read += 1;
        return labels;
      },
    });
    return { result, lines, reads: () => read };
  };

  it("reprova o aumento sem a label e aprova com ela", async () => {
    const root = repository(base, raised);
    const without = run(root, ["size/M"]);
    await expect(without.result).rejects.toThrow(BUDGET_LABEL);
    expect(without.lines).toContain("console.gzipBytes.assets/main.js: 1000 -> 1001");
    const withLabel = run(root, [BUDGET_LABEL]);
    await expect(withLabel.result).resolves.toBeUndefined();
    expect(withLabel.lines.at(-1)).toBe(`Aumento aceito pela label ${BUDGET_LABEL}`);
  });

  it("recusa uma base que não resolve num commit", async () => {
    await expect(run(repository(base, base), [], "nao-existe").result).rejects.toThrow(
      "não é um commit",
    );
  });
});
