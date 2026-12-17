/**
 * `preinstall` da raiz: recusa `bun install` ou `vp install` manual enquanto a
 * instalação que o T3 dispara ao criar o worktree, ou um setup, instala neste
 * checkout. Duas instalações no mesmo `node_modules` se corrompem. A instalação
 * do próprio `worktree install` ou setup carrega a marca e passa. Sem lock (o
 * checkout principal, o CI, o Dev Container), não faz nada. Só usa módulos do
 * Node: roda antes de existir `node_modules`.
 */
import { join } from "node:path";
import { OWNED_INSTALL_ENV } from "../lib/worktree/install.mjs";
import { readOperation } from "../lib/worktree/operation.mjs";
import { repoRoot } from "../lib/repo-root.mjs";

if (!process.env[OWNED_INSTALL_ENV]) {
  const operation = readOperation({ root: repoRoot, convexDir: join(repoRoot, ".convex") });
  if (["install", "setup"].includes(operation.command) && operation.state === "running") {
    console.error(
      `Este worktree já está instalando dependências (worktree ${operation.command}). Aguarde terminar; \`bun run worktree status\` mostra o andamento.`,
    );
    process.exit(1);
  }
}
