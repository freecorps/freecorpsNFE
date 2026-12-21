import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vite-plus/test";
import {
  directoryIdentity,
  prune,
  removeDetachedDirectory,
  settledCandidate,
} from "../lib/worktree/lifecycle.mjs";
import { cleanup } from "../lib/worktree/session.mjs";
import { withOperation } from "../lib/worktree/operation.mjs";
import { worktreePaths } from "../lib/worktree/paths.mjs";

const root = mkdtempSync(join(tmpdir(), "fnfe-auto-"));
const repo = join(root, "principal");
vi.mock("../lib/worktree/paths.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/paths.mjs")>()),
  get currentRoot() {
    return repo;
  },
}));
vi.mock("../lib/worktree/orphans.mjs", () => ({ reapDeletedWorktrees: vi.fn() }));

afterAll(() => rmSync(root, { recursive: true, force: true }));

it("remove o resíduo original sem seguir junções, respeitando outro checkout no caminho", () => {
  const dir = join(root, "resto");
  const outside = join(root, "fora");
  mkdirSync(outside);
  writeFileSync(join(outside, "prova"), "intacto");
  mkdirSync(dir);
  symlinkSync(outside, join(dir, "link"), "junction");
  const id = directoryIdentity(dir);
  writeFileSync(join(dir, ".git"), "novo");
  expect(removeDetachedDirectory(dir, id)).toBe(false);
  rmSync(join(dir, ".git"));
  expect(removeDetachedDirectory(dir, "outra identidade")).toBe(false);
  expect(removeDetachedDirectory(dir, id)).toBe(true);
  expect(readFileSync(join(outside, "prova"), "utf8")).toBe("intacto");
});

it("coleta só a sessão encerrada e integrada, mantém a branch e respeita reutilização e arquivos locais", async () => {
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "status.showUntrackedFiles", "no");
  writeFileSync(join(repo, ".gitignore"), ".convex/\nnode_modules/\n");
  git("add", ".gitignore");
  git(
    "-c",
    "user.email=teste@example.com",
    "-c",
    "user.name=Teste",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "base",
  );
  const head = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", head);
  const path = join(root, "tarefa");
  git("worktree", "add", "-q", "-b", "tarefa", path);
  const paths = worktreePaths(path);
  mkdirSync(paths.convexDir);
  const entry = { path, branch: "tarefa", head };
  const collect = () => prune({ settledOnly: true, fetch: false });
  expect((await collect()).pruned).toEqual([]);
  await cleanup({ root: path, settle: true });
  expect(settledCandidate({ ...entry, locked: true }, repo)).toBe(false);
  expect(settledCandidate({ ...entry, head: "outro" }, repo)).toBe(false);
  expect(settledCandidate({ ...entry, branch: "outra" }, repo)).toBe(false);
  await withOperation(paths, "install", async () => {});
  expect((await collect()).pruned).toEqual([]);
  await cleanup({ root: path, settle: true });
  writeFileSync(join(path, "local"), "guardar");
  expect((await collect()).pruned).toEqual([]);
  rmSync(join(path, "local"));
  expect((await collect()).pruned).toEqual(["tarefa"]);
  expect(existsSync(path)).toBe(false);
  expect(git("rev-parse", "refs/heads/tarefa")).toBe(head);
  expect((await collect()).pruned).toEqual([]);
}, 30000);
