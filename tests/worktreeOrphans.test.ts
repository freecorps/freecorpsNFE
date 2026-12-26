import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  findOrphanedProcesses,
  listUserProcesses,
  owningWorktree,
  parseLsofFields,
  parsePsProcesses,
  reapOrphanedWorktrees,
} from "../scripts/lib/worktree/orphans.mjs";
import { processIsRunning, stopWorktreeNodeExecutors } from "../scripts/lib/worktree/exec.mjs";

// Caminhos absolutos na forma da plataforma: no Windows, `/work` vira `C:\work`.
const p = (path: string) => resolve(path);
const parents = [p("/home/me/.t3/worktrees/freecorpsNFE"), p("/work/freecorpsNFE-worktrees")];

const privateNode = (worktree: string) =>
  join(worktree, ".convex", "runtime", "node_modules", "node-linux-x64", "bin", "node");
const vp = (worktree: string) => join(worktree, "node_modules", ".bin", "vp");
const storage = (worktree: string) =>
  join(worktree, "platform", ".convex", "local", "default", "convex_local_storage");

describe("worktree orphan detection", () => {
  it("maps a nested path to the worktree that owns it", () => {
    expect(
      owningWorktree(p("/home/me/.t3/worktrees/freecorpsNFE/t3-ab/.convex/runtime/node"), parents),
    ).toBe(p("/home/me/.t3/worktrees/freecorpsNFE/t3-ab"));
    expect(owningWorktree(p("/work/freecorpsNFE-worktrees/feat/apps/web"), parents)).toBe(
      p("/work/freecorpsNFE-worktrees/feat"),
    );
  });

  it("ignores paths outside worktree parents, the parents themselves and relative paths", () => {
    expect(owningWorktree(p("/work/freecorpsNFE/apps/web"), parents)).toBeNull();
    expect(owningWorktree(p("/work/freecorpsNFE-worktrees"), parents)).toBeNull();
    expect(owningWorktree(p("/work/freecorpsNFE-worktrees-old/x"), parents)).toBeNull();
    expect(owningWorktree("node", parents)).toBeNull();
  });

  // Argumentos lidos de um `bun run dev` real no devcontainer (Linux).
  const gone = p("/work/freecorpsNFE-worktrees/gone");
  const alive = p("/work/freecorpsNFE-worktrees/alive");
  const backend = "/home/me/.cache/convex/binaries/precompiled-1/convex-local-backend";
  const executor = [
    "/tmp/.tmpA/local.cjs",
    "--ipc-path",
    "/tmp/.tmpA/.executor.sock",
    "--tempdir",
    "/tmp/.tmpA",
  ];
  const row = (pid: number, cwd: string, executable: string, ...argv: string[]) => ({
    pid,
    executable,
    cwd,
    argv,
  });
  const session = (worktree: string) => {
    const node = privateNode(worktree);
    const platform = join(worktree, "platform");
    const console = join(worktree, "apps", "console");
    return [
      row(101, platform, node, node, join(worktree, "node_modules/convex/bin/main.js"), "dev"),
      row(102, platform, backend, backend, "--port", "3210", "--local-storage", storage(worktree)),
      row(103, platform, node, "node", ...executor),
      row(104, console, "/usr/bin/node", "node", vp(worktree), "dev", "--port", "5174"),
      // No macOS o executável do executor pode chegar só como `node`.
      row(105, platform, "node", "node", ...executor),
    ];
  };

  it("selects the dev session of a deleted worktree and says what each process is", () => {
    const exists = (path: unknown) => path === join(alive, ".git");
    expect(findOrphanedProcesses(session(gone), parents, exists)).toEqual([
      { pid: 101, worktree: gone, kind: "Node da sessão de dev" },
      { pid: 102, worktree: gone, kind: "backend Convex" },
      { pid: 103, worktree: gone, kind: "executor Node do Convex" },
      { pid: 104, worktree: gone, kind: "Vite" },
      { pid: 105, worktree: gone, kind: "executor Node do Convex" },
    ]);
    expect(findOrphanedProcesses(session(alive), parents, exists)).toEqual([]);
  });

  it("leaves shells, editors, agents and anything unidentified alone in a deleted worktree", () => {
    const dev = `${vp(gone)} dev --port 5174 --strictPort`;
    const processes = [
      row(201, gone, "/usr/bin/bash", "-bash"),
      row(202, gone, "/usr/bin/bash", "bash", "-c", `node ${dev}`),
      row(203, gone, "/usr/share/code/code", "/usr/share/code/code", gone),
      row(204, gone, "/usr/bin/node", "node", "/usr/local/bin/claude", dev),
      row(205, gone, "/usr/bin/vim", "vim", "convex-local-backend", "--local-storage", gone),
      row(206, gone, "/usr/bin/node", "node", vp(gone), "lint", "--lsp"),
      row(207, gone, join(gone, "node_modules", "oxlint"), "oxlint", "--lsp"),
      row(208, gone, "/usr/bin/node", "node", "server.js"),
      // Backend iniciado ali com o banco de outro lugar, ou sem dizer qual.
      row(209, gone, backend, backend, "--local-storage", storage(p("/work/outro"))),
      row(210, gone, backend, backend, "--port", "3210"),
      // Argumentos ilegíveis.
      row(211, gone, "/usr/bin/node"),
    ];
    expect(findOrphanedProcesses(processes, parents, () => false)).toEqual([]);
  });

  it("reads a macOS backend path with spaces whole, so a live worktree keeps its backend", () => {
    const spaced = p("/work/freecorpsNFE-worktrees/minha tarefa");
    const line = `12 ${backend} --port 3210 --local-storage ${storage(spaced)} --beacon-tag x\n`;
    const processes = parsePsProcesses(`12 ${backend}\n`, line).map((entry) => ({
      ...entry,
      cwd: join(spaced, "platform"),
    }));
    expect(
      findOrphanedProcesses(processes, parents, (path) => path === join(spaced, ".git")),
    ).toEqual([]);
    expect(findOrphanedProcesses(processes, parents, () => false)).toEqual([
      { pid: 12, worktree: spaced, kind: "backend Convex" },
    ]);
  });

  it("spares everything when the working directory is unreadable", () => {
    const processes = session(gone).map((entry) => ({ ...entry, cwd: "" }));
    expect(findOrphanedProcesses(processes, parents, () => false)).toEqual([]);
  });

  it("finds the session after Vite recreates its cache in the deleted directory", () => {
    const recreated = [gone, join(gone, "apps"), join(gone, "apps", "console")];
    const exists = (path: unknown) => recreated.includes(String(path));
    expect(findOrphanedProcesses(session(gone), parents, exists)).toHaveLength(5);
  });

  it("keeps the session of a worktree nested one level deeper, or of a folder without Git", () => {
    const nested = join(p("/work/freecorpsNFE-worktrees"), "grupo", "vivo");
    for (const marker of [".git", "package.json"]) {
      const exists = (path: unknown) => path === join(nested, marker);
      expect(findOrphanedProcesses(session(nested), parents, exists)).toEqual([]);
    }
  });

  it("spares a session whose worktree moved, or whose files are still there", () => {
    const moved = session(gone).map((entry) => ({ ...entry, cwd: join(alive, "platform") }));
    const exists = (path: unknown) => path === join(alive, ".git");
    expect(findOrphanedProcesses(moved, parents, exists)).toEqual([]);
    const group = p("/work/freecorpsNFE-worktrees/grupo");
    const sibling = session(join(group, "antigo")).map((entry) => ({
      ...entry,
      cwd: join(group, "novo", "platform"),
    }));
    expect(
      findOrphanedProcesses(sibling, parents, (path) => path === join(group, "novo", ".git")),
    ).toEqual([]);
    // Pasta sem Git em uso, como o estado do Convex de outro projeto.
    expect(findOrphanedProcesses([session(gone)[1]], parents, (x) => x === storage(gone))).toEqual(
      [],
    );
  });

  it("spares the executor of another Node and a backend path that cannot be read whole", () => {
    const cut = storage(p("/work/freecorpsNFE-worktrees/a --b"));
    const processes = [
      row(301, gone, "/usr/bin/node", "node", ...executor),
      row(302, gone, backend, ...`${backend} --local-storage ${cut}`.split(" ")),
    ];
    expect(findOrphanedProcesses(processes, parents, () => false)).toEqual([]);
  });

  it("never flags the current process", () => {
    const node = privateNode(gone);
    const processes = [row(process.pid, gone, node, node)];
    expect(findOrphanedProcesses(processes, parents, () => false)).toEqual([]);
  });

  it("parses lsof field output", () => {
    expect(parseLsofFields("p12\nfcwd\nn/a/b\np34\nfcwd\nn/c d\n")).toEqual(
      new Map([
        [12, "/a/b"],
        [34, "/c d"],
      ]),
    );
  });

  it("parses macOS ps output, where the executable may contain spaces", () => {
    expect(
      parsePsProcesses(
        "  12 /opt/My Tools/node\n  34 -zsh\n  56 /usr/local/bin/node\n  90 saiu\n",
        "  12 /opt/My Tools/node a.js dev\n  34 -zsh\n  56 node b.js\n",
      ),
    ).toEqual([
      { pid: 12, executable: "/opt/My Tools/node", argv: ["/opt/My Tools/node", "a.js", "dev"] },
      { pid: 34, executable: "-zsh", argv: ["-zsh"] },
      { pid: 56, executable: "/usr/local/bin/node", argv: ["node", "b.js"] },
      { pid: 90, executable: "saiu", argv: [] },
    ]);
  });
});

// macOS refuses to launch a relocated copy of most system binaries, so the
// stand-in for a worktree's private Convex runtime is compiled on the spot.
const hasCompiler = process.platform !== "win32" && spawnSync("cc", ["--version"]).status === 0;

describe.skipIf(!hasCompiler)("worktree Node runtime processes", () => {
  let root = "";
  const children: number[] = [];
  afterEach(() => {
    for (const pid of children.splice(0)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    rmSync(root, { recursive: true, force: true });
  });

  function compile(executable: string, ignoreTerm: boolean) {
    mkdirSync(dirname(executable), { recursive: true });
    const source = join(root, ignoreTerm ? "stubborn.c" : "plain.c");
    writeFileSync(
      source,
      "#include <signal.h>\n#include <unistd.h>\n" +
        `int main(void) { ${ignoreTerm ? "signal(SIGTERM, SIG_IGN);" : ""} sleep(30); return 0; }\n`,
    );
    expect(spawnSync("cc", ["-o", executable, source]).status).toBe(0);
    return executable;
  }

  async function start(executable: string, args: string[] = [], cwd = root) {
    const child = spawn(executable, args, { cwd, stdio: "ignore" });
    children.push(child.pid!);
    await vi.waitFor(() => {
      // O `spawn` volta antes de o kernel publicar os argumentos.
      const listed = listUserProcesses().find(({ pid }) => pid === child.pid);
      expect(listed?.argv).toEqual([executable, ...args]);
    });
    return child.pid!;
  }

  it("stops only the dev session of a deleted worktree and names what it stopped", async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "wt-orphans-")));
    const worktree = join(root, "gone");
    const node = compile(join(worktree, ".convex", "runtime", "bin", "node"), true);
    const backendCopy = compile(join(root, "cache", "convex-local-backend"), false);
    const script = vp(worktree);
    mkdirSync(dirname(script), { recursive: true });
    const loaded = join(root, "vite-loaded");
    writeFileSync(
      script,
      `require("node:fs").writeFileSync(${JSON.stringify(loaded)}, "");\nsetInterval(() => {}, 1000);\n`,
    );

    const dev = [
      await start(node, [], worktree),
      await start(backendCopy, ["--local-storage", storage(worktree)], worktree),
      await start(process.execPath, [script, "dev", "--port", "5174"], worktree),
    ];
    const bystanders = [
      await start("/bin/sh", ["-c", "sleep 30; :"], worktree),
      await start(process.execPath, ["-e", "setInterval(()=>{},1000)"], worktree),
    ];
    // Os argumentos aparecem antes de o Node ler o script: apagado antes disso, ele sairia sozinho.
    await vi.waitFor(() => expect(existsSync(loaded)).toBe(true), { timeout: 20_000 });
    rmSync(worktree, { recursive: true, force: true });
    // O Vite vivo recria o cache no diretório apagado.
    mkdirSync(join(worktree, "apps", "console", ".vite", "deps"), { recursive: true });

    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    reapOrphanedWorktrees(root, { parents: [root] });

    await vi.waitFor(() => expect(dev.filter(processIsRunning)).toEqual([]));
    expect(bystanders.filter(processIsRunning)).toEqual(bystanders);
    const message = log.mock.calls.flat().join("\n");
    expect(message).toContain(`Node da sessão de dev (PID ${dev[0]}, gone)`);
    expect(message).toContain(`backend Convex (PID ${dev[1]}, gone)`);
    expect(message).toContain(`Vite (PID ${dev[2]}, gone)`);
  });

  it("stops the worktree's executors, escalating to SIGKILL when SIGTERM is ignored", async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "wt-orphans-")));
    const node = compile(join(root, "alive", ".convex", "runtime", "bin", "node"), true);
    const pid = await start(node);

    stopWorktreeNodeExecutors(node);
    await vi.waitFor(() => expect(processIsRunning(pid)).toBe(false));
  });
});
