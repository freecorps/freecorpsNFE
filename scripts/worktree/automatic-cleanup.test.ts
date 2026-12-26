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
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  directoryIdentity,
  finish,
  list,
  prune,
  remove,
  removeDetachedDirectory,
  settledCandidate,
} from "../lib/worktree/lifecycle.mjs";
import { finishedMarkerContent } from "../lib/worktree/merged.mjs";
import { cleanup } from "../lib/worktree/session.mjs";
import { withOperation } from "../lib/worktree/operation.mjs";
import { worktreePaths } from "../lib/worktree/paths.mjs";
import { assignPort, readAssignments } from "../lib/worktree/registry.mjs";

const root = mkdtempSync(join(tmpdir(), "fnfe-auto-"));
const repo = join(root, "principal");
/** O checkout de onde o comando roda. */
let current = repo;
vi.mock("../lib/worktree/paths.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/paths.mjs")>()),
  get currentRoot() {
    return current;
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

/** Tudo que o comando imprimiu, uma linha por chamada. */
function captureOutput() {
  const lines: string[] = [];
  const spies = (["log", "warn"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation((...args) => void lines.push(args.join(" "))),
  );
  onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));
  return () => lines.splice(0).join("\n");
}

it.each(['{"app":', "null", '{"app":"outro"}'])(
  "registro de aplicativo ilegível (%s) aparece com caminho e saída, sem travar nem apagar",
  async (content) => {
    const output = captureOutput();
    const broken = join(root, "ilegivel");
    const neighbor = join(root, "vizinha");
    for (const path of [broken, neighbor]) {
      git("worktree", "add", "-q", "-B", path === broken ? "ilegivel" : "vizinha", path);
      await cleanup({ root: path, settle: true });
    }
    const file = worktreePaths(broken).appFile;
    writeFileSync(file, content);
    output();

    const rows = list();
    expect(rows.map((row) => row.app)).toEqual(["platform", "ilegível", "platform"]);
    const listed = output();
    expect(listed).toContain(file);
    expect(listed).toMatch(/apague/i);

    // A coleta do `install` segue com os outros e diz por que este ficou.
    expect((await collect()).pruned).toEqual(["vizinha"]);
    expect(output()).toContain(file);
    await expect(remove(broken, { force: true })).rejects.toThrow(file);
    expect(existsSync(join(broken, ".git"))).toBe(true);

    // Seguir a instrução devolve o worktree à coleta.
    rmSync(file);
    expect((await collect()).pruned).toEqual(["ilegivel"]);
  },
  60000,
);

it("finish e settle dizem só as portas que liberaram", async () => {
  const output = captureOutput();
  const path = join(root, "portas");
  git("worktree", "add", "-q", "-b", "portas", path);
  onTestFinished(() => {
    current = repo;
  });
  const paths = worktreePaths(path);
  const reserved = () => Object.keys(readAssignments(repo));
  const commandsUnderTest = [
    () => cleanup({ root: path, settle: true }),
    async () => {
      current = path;
      await finish({ fetch: false, sweep: false });
      current = repo;
    },
  ];
  for (const command of commandsUnderTest) {
    // Sem banco local, só há a porta do frontend.
    assignPort(path, { cwd: repo });
    output();
    await command();
    expect(output()).toMatch(/Porta do frontend liberada\.(?!.*Convex)/);
    expect(reserved()).toEqual([]);
  }
  mkdirSync(dirname(paths.localConfig), { recursive: true });
  writeFileSync(
    paths.localConfig,
    JSON.stringify({ deploymentName: "local-fixture", ports: { cloud: 3344, site: 3345 } }),
  );
  writeFileSync(join(repo, ".git", "info", "exclude"), "platform/\n");
  for (const command of commandsUnderTest) {
    output();
    await command();
    expect(output()).toMatch(/Porta do frontend liberada\..*3344\/3345 continuam reservadas/);
  }
}, 60000);

it("finish não diz que parou os processos quando outra operação segura o worktree", async () => {
  const output = captureOutput();
  const path = join(root, "ocupada");
  git("worktree", "add", "-q", "-b", "ocupada", path);
  current = path;
  onTestFinished(() => {
    current = repo;
  });
  await withOperation(worktreePaths(path), "sync", () => finish({ fetch: false, sweep: false }));
  const text = output();
  expect(text).not.toMatch(/Processos parados/);
  expect(text).toMatch(/worktree status/);
}, 30000);
