import { describe, expect, it } from "vite-plus/test";
import { affectedProjects, classify } from "../lib/check-changed.mjs";
import { affectedWorkspaces } from "../lib/ci-changes.mjs";

describe("classificação da mudança", () => {
  it("configuração ou código apagado pede o typecheck de todos os projetos", () => {
    expect(classify({ files: ["platform/convex/keys.ts"] }).everyProject).toBe(false);
    for (const file of ["tsconfig.json", "apps/docs/tsconfig.json", "bun.lock", "package.json"])
      expect(classify({ files: [file] }).everyProject, file).toBe(true);
    expect(classify({ files: [], deleted: ["scripts/lib/x.mjs"] }).everyProject).toBe(true);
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
