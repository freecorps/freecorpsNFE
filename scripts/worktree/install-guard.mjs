/**
 * `preinstall` da raiz: recusa `bun install` ou `vp install` manual enquanto a
 * instalação que o T3 dispara ao criar o worktree, ou um setup, instala neste
 * checkout. Duas instalações no mesmo `node_modules` se corrompem. A instalação
 * do próprio `worktree install` ou setup carrega a marca e passa. Sem lock (o
 * checkout principal, o CI, o Dev Container), não faz nada. Só usa módulos do
 * Node: roda antes de existir `node_modules`.
 */
import { join } from "node:path";
import { competingInstall } from "../lib/worktree/install.mjs";
import { repoRoot } from "../lib/repo-root.mjs";

const running = competingInstall({ root: repoRoot, convexDir: join(repoRoot, ".convex") });
if (running) {
  console.error(
    `Este worktree já está instalando dependências (worktree ${running}). Aguarde terminar; \`bun run worktree status\` mostra o andamento.`,
  );
  process.exit(1);
}
