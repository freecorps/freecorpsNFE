/**
 * Os hooks do Git em cada checkout (#1325). Quem instala o dispatcher é o
 * `vp config` do `prepare`; aqui ficam o conserto do `core.hooksPath` que o
 * impede e a conferência de que o Git vai achar os hooks.
 */
import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { sleepSync, tryGit } from "./exec.mjs";
import { normalizePath } from "./paths.mjs";
import { isLinkedWorktree } from "./registry.mjs";

/** Relativo, para cada checkout usar o próprio: `core.hooksPath` é um só para todos. */
export const HOOKS_PATH = ".vite-hooks/_";
const LOCK_RETRY_MS = [50, 100, 200, 400, 800];

const canonical = (path) => {
  try {
    return normalizePath(realpathSync.native(path));
  } catch {
    return normalizePath(path);
  }
};

/** Desligados por escolha: as variáveis que o Vite+ lê ou `vp hooks disable`. */
function hooksDisabled(root, env) {
  if ([env.VP_GIT_HOOKS, env.VITE_GIT_HOOKS, env.HUSKY].includes("0")) return true;
  const preference = ["config", "--local", "--type=bool", "--get", "vp.hooks.disabled"];
  return tryGit(preference, { cwd: root }).stdout === "true";
}

/**
 * Troca pelo relativo o `core.hooksPath` que aponta, por caminho absoluto, para
 * o dispatcher de um checkout, mesmo já removido. Com ele, o `vp config` de
 * outro worktree diz "already set, skipping", não instala nada e sai com 0; o
 * `vp hooks enable` também. O valor certo não é regravado: o `.git/config` é
 * um só, e vários worktrees instalam ao mesmo tempo. Um caminho de outra
 * ferramenta fica como está, para `hooksProblem` acusar.
 */
export function repairHooksPath(root, env = process.env) {
  if (hooksDisabled(root, env)) return false;
  const needsRepair = () => {
    const current = tryGit(["config", "--local", "--get", "core.hooksPath"], { cwd: root }).stdout;
    return isAbsolute(current) && normalizePath(current).endsWith(`/${HOOKS_PATH}`);
  };
  for (const delay of [...LOCK_RETRY_MS, 0]) {
    if (!needsRepair()) return false;
    const write = ["config", "--local", "--replace-all", "core.hooksPath", HOOKS_PATH];
    if (tryGit(write, { cwd: root }).ok) return true;
    // Outro processo segura o `config.lock`; ele pode estar gravando o mesmo.
    sleepSync(delay);
  }
  return false;
}

/** Por que o Git não roda os hooks deste checkout; `null` se roda, ou se foram desligados. */
export function hooksProblem(root, env = process.env) {
  if (!tryGit(["rev-parse", "--git-dir"], { cwd: root }).ok) return null;
  if (hooksDisabled(root, env)) return null;
  // O principal não tem `worktree install`, que conserta o caminho sozinho.
  const fix = isLinkedWorktree(root)
    ? "`bun run worktree install`"
    : `\`git config core.hooksPath ${HOOKS_PATH}\` e depois \`vp install --frozen-lockfile\``;
  const own = join(root, HOOKS_PATH);
  // O caminho vem antes: com o de outra ferramenta, o Vite+ não instala nada, e
  // repetir a instalação não resolveria.
  const current = tryGit(["config", "--type=path", "--get", "core.hooksPath"], {
    cwd: root,
  }).stdout;
  if (!current || canonical(resolve(root, current)) !== canonical(own))
    return `O Git não usa os hooks deste checkout, e commit e push sairiam sem a conferência local: core.hooksPath é ${current ? `"${current}"` : "vazio"}, e não "${HOOKS_PATH}". Rode ${fix}. Se o caminho é de outra ferramenta, remova-o antes da configuração do Git, ou desligue os hooks com \`vp hooks disable\`.`;
  if (!["h", "pre-commit", "pre-push"].every((name) => existsSync(join(own, name))))
    return `Os hooks do Git não estão instalados neste checkout (falta ${HOOKS_PATH}), e commit e push sairiam sem a conferência local. Rode ${fix}.`;
  return null;
}
