/**
 * Os hooks do Git num worktree recém-instalado (#1325), com o Git e o
 * `vp config` de verdade num repositório temporário.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { hooksProblem, repairHooksPath } from "../lib/worktree/hooks.mjs";
import { installDependencies, withGitHooks } from "../lib/worktree/install.mjs";
import { worktreePaths } from "../lib/worktree/paths.mjs";

const vp = resolve("node_modules/vite-plus/bin/vp");
let base: string;
let main: string;
let worktree: string;

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: worktree, encoding: "utf8" }).trim();
const hooksPath = () => git("config", "--local", "--get", "core.hooksPath");
const configFile = () => join(main, ".git", "config");
const dispatcher = (root: string) => join(root, ".vite-hooks", "_", "pre-push");
/** A instalação do worktree, com só o `prepare` da raiz no lugar do `bun install`. */
const install = (root = worktree) => {
  const paths = worktreePaths(root);
  mkdirSync(paths.convexDir, { recursive: true });
  return withGitHooks(paths, () =>
    installDependencies(paths, { command: process.execPath, args: [vp, "config", "--no-agent"] }),
  );
};

beforeEach(() => {
  for (const name of ["VP_GIT_HOOKS", "VITE_GIT_HOOKS", "HUSKY"]) vi.stubEnv(name, undefined);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  base = mkdtempSync(join(tmpdir(), "fnfe-hooks-"));
  // Sem a configuração da máquina: um core.hooksPath ou gpgsign global mudaria o resultado.
  writeFileSync(join(base, "gitconfig"), "");
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(base, "gitconfig"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  main = join(base, "main");
  worktree = join(base, "wt");
  const run = (...args: string[]) => execFileSync("git", args, { cwd: main });
  mkdirSync(join(main, ".vite-hooks"), { recursive: true });
  writeFileSync(join(main, ".vite-hooks", "pre-push"), "exit 7\n");
  run("init", "-q", "-b", "main");
  run("add", ".");
  run("-c", "user.name=Teste", "-c", "user.email=teste@example.com", "commit", "-qm", "base");
  run("worktree", "add", "-q", worktree, "-b", "tarefa");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

it("a instalação deixa o dispatcher mesmo com core.hooksPath no caminho absoluto de outro checkout", async () => {
  git("config", "core.hooksPath", join(main, ".vite-hooks", "_"));
  await install();
  expect(existsSync(dispatcher(worktree))).toBe(true);
  expect(hooksPath()).toBe(".vite-hooks/_");
  expect(hooksProblem(worktree)).toBeNull();
  expect(console.warn).not.toHaveBeenCalled();
  // O Git roda mesmo o hook do worktree, com o código dele.
  expect(() => git("hook", "run", "pre-push")).toThrow(/code 7/);
}, 30000);

it("conserta o caminho absoluto de um worktree já removido", async () => {
  git("config", "core.hooksPath", join(base, "removido", ".vite-hooks", "_"));
  await install();
  expect(hooksProblem(worktree)).toBeNull();
}, 30000);

it("instalações simultâneas consertam o caminho e deixam o dispatcher em cada worktree", async () => {
  const other = join(base, "wt2");
  git("worktree", "add", "-q", other, "-b", "outra");
  git("config", "core.hooksPath", join(main, ".vite-hooks", "_"));
  await Promise.all([install(), install(other)]);
  for (const root of [worktree, other]) expect(hooksProblem(root), root).toBeNull();
}, 30000);

it("não regrava o .git/config quando core.hooksPath já está certo", async () => {
  await install();
  const before = statSync(configFile(), { bigint: true });
  rmSync(join(worktree, ".vite-hooks", "_"), { recursive: true });
  await install();
  expect(existsSync(dispatcher(worktree))).toBe(true);
  const after = statSync(configFile(), { bigint: true });
  // O Git grava por arquivo novo e rename: uma regravação muda os dois.
  expect([after.ino, after.mtimeNs]).toEqual([before.ino, before.mtimeNs]);
}, 30000);

it("respeita quem desligou os hooks, por variável ou por vp hooks disable", async () => {
  const absolute = join(main, ".vite-hooks", "_");
  git("config", "core.hooksPath", absolute);
  vi.stubEnv("VP_GIT_HOOKS", "0");
  await install();
  expect(hooksPath()).toBe(absolute);
  expect(hooksProblem(worktree)).toBeNull();
  vi.stubEnv("VP_GIT_HOOKS", undefined);
  git("config", "vp.hooks.disabled", "true");
  await install();
  expect(hooksPath()).toBe(absolute);
  expect(existsSync(dispatcher(worktree))).toBe(false);
  expect(hooksProblem(worktree)).toBeNull();
  expect(console.warn).not.toHaveBeenCalled();
}, 30000);

it("preserva o caminho de outra ferramenta e avisa que os hooks não rodam", async () => {
  const foreign = join(base, "outra-ferramenta");
  git("config", "core.hooksPath", foreign);
  await install();
  expect(hooksPath()).toBe(foreign);
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(foreign));
}, 30000);

it("acusa o dispatcher ausente, o caminho vazio e o de outro checkout", async () => {
  await install();
  git("config", "core.hooksPath", join(main, ".vite-hooks", "_"));
  expect(hooksProblem(worktree)).toContain("O Git não usa os hooks deste checkout");
  git("config", "--unset", "core.hooksPath");
  expect(hooksProblem(worktree)).toContain("core.hooksPath é vazio");
  git("config", "core.hooksPath", ".vite-hooks/_");
  rmSync(join(worktree, ".vite-hooks", "_"), { recursive: true });
  expect(hooksProblem(worktree)).toContain("bun run worktree install");
}, 30000);

it("desiste sem erro quando outro processo segura o config.lock, e o arquivo fica intacto", () => {
  git("config", "core.hooksPath", join(main, ".vite-hooks", "_"));
  const before = readFileSync(configFile(), "utf8");
  writeFileSync(`${configFile()}.lock`, "");
  expect(repairHooksPath(worktree)).toBe(false);
  expect(readFileSync(configFile(), "utf8")).toBe(before);
}, 30000);
