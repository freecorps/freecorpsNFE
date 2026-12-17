import { describe, expect, it } from "vite-plus/test";
import { affectedProjects, classify, steps } from "../lib/check-changed.mjs";
import { affectedWorkspaces } from "../lib/ci-changes.mjs";

describe("classificação da mudança", () => {
  it("só documentação roda a formatação e os testes que leem toda a documentação", () => {
    const change = classify({ files: ["docs/plataforma/EXEMPLO.md"] });
    expect(change.mode).toBe("docs");
    expect(steps(change, { base: "abc" }).map((step) => step.name)).toEqual([
      "formatação",
      "testes da documentação",
    ]);
  });

  it("formata o que existe e faz lint só de JS e TS", () => {
    const change = classify({
      files: ["platform/convex/keys.ts", "docs/plataforma/EXEMPLO.md", "apps/console/src/a.tsx"],
      deleted: ["platform/convex/old.ts"],
    });
    expect(change.format).toEqual([
      "platform/convex/keys.ts",
      "docs/plataforma/EXEMPLO.md",
      "apps/console/src/a.tsx",
    ]);
    expect(change.lint).toEqual(["platform/convex/keys.ts", "apps/console/src/a.tsx"]);
  });

  it("configuração ou código apagado pede o typecheck de todos os projetos", () => {
    expect(classify({ files: ["platform/convex/keys.ts"] }).everyProject).toBe(false);
    for (const file of ["tsconfig.json", "apps/docs/tsconfig.json", "bun.lock", "package.json"])
      expect(classify({ files: [file] }).everyProject, file).toBe(true);
    expect(classify({ files: [], deleted: ["scripts/lib/x.mjs"] }).everyProject).toBe(true);
  });

  it("confere as fronteiras só quando um pacote ou o que a checagem lê muda", () => {
    expect(classify({ files: ["packages/sdk/src/index.ts"] }).boundaries).toBe(true);
    expect(classify({ files: ["scripts/build/package-boundaries.json"] }).boundaries).toBe(true);
    expect(classify({ files: ["platform/convex/keys.ts"] }).boundaries).toBe(false);
  });
});

describe("projetos e pacotes afetados", () => {
  const programs = {
    "tsconfig.platform.json": ["platform/convex/keys.ts", "scripts/lib/a.mjs"],
    "apps/console/tsconfig.json": ["apps/console/src/a.tsx", "platform/convex/keys.ts"],
    "apps/docs/tsconfig.json": ["apps/docs/app/x.tsx"],
  };

  it("checa o projeto cujo programa contém o arquivo, inclusive por import relativo", () => {
    expect(affectedProjects(["platform/convex/keys.ts"], programs, false)).toEqual([
      "tsconfig.platform.json",
      "apps/console/tsconfig.json",
    ]);
    expect(affectedProjects(["apps/docs/app/x.tsx"], programs, false)).toEqual([
      "apps/docs/tsconfig.json",
    ]);
    expect(affectedProjects(["README.md"], programs, false)).toEqual([]);
    expect(affectedProjects(["README.md"], programs, true)).toEqual(Object.keys(programs));
  });

  it("soma os dependentes de cada pacote alterado, por transitividade", () => {
    const manifests = {
      "packages/fiscal-core": { name: "@freecorps/fiscal-core" },
      "packages/contracts": {
        name: "@freecorps/contracts",
        dependencies: { "@freecorps/fiscal-core": "workspace:*" },
      },
      "packages/sdk": {
        name: "@freecorps/sdk",
        devDependencies: { "@freecorps/contracts": "workspace:*" },
      },
      platform: { name: "platform", dependencies: { "@freecorps/contracts": "workspace:*" } },
    };
    const dirs = Object.keys(manifests);
    expect(affectedWorkspaces(["packages/fiscal-core/src/cnpj.ts"], dirs, manifests)).toEqual({
      changed: ["packages/fiscal-core"],
      dependents: ["packages/contracts", "packages/sdk", "platform"],
    });
    expect(affectedWorkspaces(["packages/sdk/src/index.ts"], dirs, manifests)).toEqual({
      changed: ["packages/sdk"],
      dependents: [],
    });
    expect(affectedWorkspaces(["scripts/lib/a.mjs"], dirs, manifests)).toEqual({
      changed: [],
      dependents: [],
    });
  });
});

describe("etapas", () => {
  it("sem código para lint nem typecheck não compila os pacotes", () => {
    const change = classify({ files: ["AGENTS.md"] });
    expect(steps(change, { base: "abc" }).map((step) => step.name)).toEqual([
      "formatação",
      "testes alcançados",
    ]);
  });
});
