import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  BUDGET_LABEL,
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
    for (const [path, content] of Object.entries(files)) writeFileSync(join(dist, path), content);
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
    expect(twins.total).toBe(principalSum + gz("a") + gz("b"));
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
