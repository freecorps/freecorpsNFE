// Each route downloads only its own code (#566): a static import between the modules the router
// loads lazily puts them back in the same chunk. This walks the static value imports of the
// source (what the bundler follows into a chunk; `import type` and `import()` stay out) and
// checks that the shared entry points do not reach the screens of another route. The bytes per
// route are measured on the build (docs/v1.0/evidence/566).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";

const src = dirname(fileURLToPath(import.meta.url));
const importPattern =
  /(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:([\s\S]*?)\s+from\s+)?["']([^"']+)["']/g;

function resolveModule(from: string, specifier: string) {
  if (!specifier.startsWith(".")) return null;
  const base = join(dirname(from), specifier);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ])
    if (/\.tsx?$/.test(candidate) && existsSync(candidate)) return candidate;
  return null;
}

/** Every source module `entry` reaches through static value imports. */
function staticGraph(entry: string) {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = readFileSync(file, "utf8");
    for (const [, typeOnly, clause, specifier] of code.matchAll(importPattern)) {
      if (typeOnly) continue;
      // `import { type A, type B } from` is erased like `import type`.
      const names = clause?.match(/^\{([\s\S]*)\}$/)?.[1];
      if (
        names &&
        names
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean)
          .every((name) => name.startsWith("type "))
      )
        continue;
      const target = resolveModule(file, specifier!);
      if (target) visit(target);
    }
  };
  visit(join(src, entry));
  return new Set([...seen].map((file) => relative(src, file).replace(/\\/g, "/")));
}

/** Modules the router or the shell load with `import()`, each in its own chunk. */
const lazyScreens = [
  "session/protected-layout.tsx",
  "organizations/app-shell.tsx",
  "organizations/organization-list.tsx",
  "organizations/organization-layout.tsx",
  "organizations/organization-home.tsx",
  "organizations/organization-settings.tsx",
  "organizations/accept-invitation.tsx",
  "organizations/shell-palette.tsx",
  "organizations/shortcuts-help.tsx",
  "ui/command-palette.tsx",
  "terms/terms-of-use.tsx",
  "documents/documents.tsx",
];

const reached = (entry: string, modules: string[]) => {
  const graph = staticGraph(entry);
  return modules.filter((module) => graph.has(module));
};

describe("divisão do código por rota (#566)", () => {
  it("o main, que o login baixa, não leva o shell, as telas da organização nem os termos", () => {
    expect(reached("main.tsx", lazyScreens)).toEqual([]);
  });

  it("o layout protegido leva o shell, sem a paleta, os atalhos e as páginas", () => {
    const graph = staticGraph("session/protected-layout.tsx");
    expect(graph.has("organizations/app-shell.tsx")).toBe(true);
    expect(
      reached(
        "session/protected-layout.tsx",
        lazyScreens.filter(
          (module) =>
            module !== "session/protected-layout.tsx" && module !== "organizations/app-shell.tsx",
        ),
      ),
    ).toEqual([]);
  });

  it("o layout da organização, que toda página de /app/<endereço> baixa, não leva os termos nem as outras telas", () => {
    expect(
      reached(
        "organizations/organization-layout.tsx",
        lazyScreens.filter((module) => module !== "organizations/organization-layout.tsx"),
      ),
    ).toEqual([]);
  });

  it("a página de documentos não leva o texto dos termos de uso nem a gestão da organização", () => {
    expect(
      reached("documents/documents.tsx", [
        "terms/terms-of-use.tsx",
        "organizations/organization-settings.tsx",
        "organizations/organization-list.tsx",
        "organizations/organization-home.tsx",
      ]),
    ).toEqual([]);
  });

  it("a lista de organizações leva os termos que o formulário de criação mostra", () => {
    expect(staticGraph("organizations/organization-list.tsx").has("terms/terms-of-use.tsx")).toBe(
      true,
    );
  });
});
