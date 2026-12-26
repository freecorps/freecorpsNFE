import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  directoryIdentity,
  prune,
  removeDetachedDirectory,
  settledCandidate,
} from "../lib/worktree/lifecycle.mjs";
import { finishedMarkerContent } from "../lib/worktree/merged.mjs";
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
// No Windows, cada busca por backends abre um PowerShell que lista os processos da máquina. Os
// checkouts daqui não têm backend; quem prova a busca é tests/worktreeProcesses.test.ts.
vi.mock("../lib/worktree/convex-local.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/convex-local.mjs")>()),
  stopWorktreeBackends: vi.fn(async () => []),
}));

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
const collect = () => prune({ settledOnly: true, fetch: false });
let head: string;

beforeAll(() => {
  mkdirSync(repo);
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
  head = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", head);
}, 30000);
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
  const path = join(root, "tarefa");
  git("worktree", "add", "-q", "-b", "tarefa", path);
  const paths = worktreePaths(path);
  // Sem `.convex`: o checkout instalado por fora do `worktree install` também é coletado.
  expect(existsSync(paths.convexDir)).toBe(false);
  const entry = { path, branch: "tarefa", head };
  expect((await collect()).pruned).toEqual([]);
  await cleanup({ root: path, settle: true });
  expect(settledCandidate(entry, repo)).toBe(true);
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

it("a marca do finish só vale para a branch concluída e depois do prazo", async () => {
  const path = join(root, "concluida");
  git("worktree", "add", "-q", "-b", "concluida", path);
  const paths = worktreePaths(path);
  const marker = join(
    execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
      cwd: path,
      encoding: "utf8",
    }).trim(),
    "freecorps-finished",
  );
  const now = Date.UTC(2026, 11, 25, 12);
  vi.useFakeTimers({ toFake: ["Date"], now });
  onTestFinished(() => void vi.useRealTimers());
  const finishedAt = (branch: string, hours: number) => {
    const date = new Date(now - hours * 60 * 60 * 1000);
    writeFileSync(marker, finishedMarkerContent(branch, date));
    utimesSync(marker, date, date);
  };
  finishedAt("concluida", 1);
  expect((await collect()).pruned).toEqual([]);
  finishedAt("outra", 25);
  expect((await collect()).pruned).toEqual([]);
  finishedAt("concluida", 25);
  await withOperation(paths, "dev", async () => {});
  expect((await collect()).pruned).toEqual([]);
  finishedAt("concluida", 25);
  writeFileSync(join(path, "local"), "guardar");
  expect((await collect()).pruned).toEqual([]);
  rmSync(join(path, "local"));
  expect((await collect()).pruned).toEqual(["concluida"]);
  expect(git("rev-parse", "refs/heads/concluida")).toBe(head);
}, 30000);
