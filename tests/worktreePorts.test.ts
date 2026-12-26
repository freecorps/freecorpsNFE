import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  WORKTREE_CONVEX_PORT_END,
  WORKTREE_CONVEX_PORT_START,
  WORKTREE_CONVEX_PORT_STRIDE,
} from "../scripts/lib/worktree-local.ts";
import { worktreePaths } from "../scripts/lib/worktree/paths.mjs";
import { resolveConvexPort } from "../scripts/lib/worktree/registry.mjs";

// Porta que o teste ocupa de verdade. Nas outras, a sondagem encontra sempre uma rede livre: o bind
// vai para uma porta efêmera e a conexão é recusada. Sem isso, um processo da máquina que pegasse a
// vaga seguinte mudaria a resposta certa.
const network = vi.hoisted(() => ({ occupied: null as number | null }));
vi.mock("node:net", async (original) => {
  const actual = await original<typeof import("node:net")>();
  const isReal = (port: number) => network.occupied === null || port === network.occupied;
  return {
    ...actual,
    createServer: () => {
      const server = actual.createServer();
      const listen = server.listen.bind(server);
      return Object.assign(server, {
        listen: (options: { host: string; port: number }, done: () => void) =>
          listen({ ...options, port: isReal(options.port) ? options.port : 0 }, done),
      });
    },
    connect: (options: { host: string; port: number }) => {
      if (isReal(options.port)) return actual.connect(options);
      const refused = Object.assign(new Error("ninguém escuta"), { code: "ECONNREFUSED" });
      return new actual.Socket().destroy(refused);
    },
  };
});

// Um processo alheio segurando a porta, como o backend Convex local de outro
// projeto (que escuta em `*:porta`). O teste nunca encerra nada além dos
// próprios servidores.
const servers: Server[] = [];

function listen(host: string, port = 0): Promise<Server | null> {
  return new Promise((resolveListen) => {
    const server = createServer();
    server.once("error", () => resolveListen(null));
    server.listen({ host, port }, () => {
      servers.push(server);
      resolveListen(server);
    });
  });
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((done) => server.close(() => done(null)))),
  );
});

describe("resolveConvexPort", () => {
  let repo: string | null = null;
  const previousStart = process.env.FNFE_WORKTREE_CONVEX_PORT_START;

  afterEach(() => {
    if (previousStart === undefined) delete process.env.FNFE_WORKTREE_CONVEX_PORT_START;
    else process.env.FNFE_WORKTREE_CONVEX_PORT_START = previousStart;
    if (repo) rmSync(repo, { force: true, recursive: true });
    repo = null;
    network.occupied = null;
  });

  it("pula o par ocupado por um processo fora do registro e não o encerra", async () => {
    // Exatamente o caso de um backend observado em outro projeto: `*:porta` em IPv4. Ocupar decide
    // que a porta estava livre, sem intervalo entre conferir e pegar.
    let holder: Server | null = null;
    let occupied = 0;
    for (
      let port = WORKTREE_CONVEX_PORT_END - 1 - 4 * WORKTREE_CONVEX_PORT_STRIDE;
      port >= WORKTREE_CONVEX_PORT_START && !holder;
      port -= WORKTREE_CONVEX_PORT_STRIDE
    ) {
      holder = await listen("0.0.0.0", port);
      occupied = port;
    }
    expect(holder).not.toBeNull();
    network.occupied = occupied;

    repo = mkdtempSync(join(tmpdir(), "fnfe-worktree-ports-"));
    execFileSync("git", ["init", "--quiet"], { cwd: repo });
    process.env.FNFE_WORKTREE_CONVEX_PORT_START = String(occupied);

    const claimed = await resolveConvexPort(repo, { preferred: occupied });

    expect(claimed).toBe(occupied + WORKTREE_CONVEX_PORT_STRIDE);
    expect(holder!.listening).toBe(true);
  });

  it("não entrega o par do banco de um worktree com o registro de aplicativo ilegível", async () => {
    network.occupied = 0;
    repo = mkdtempSync(join(tmpdir(), "fnfe-worktree-ports-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo!, stdio: "pipe" });
    git("init", "--quiet");
    const identity = ["-c", "user.name=Teste", "-c", "user.email=teste@example.com"];
    git(...identity, "-c", "commit.gpgsign=false", "commit", "-qm", "base", "--allow-empty");
    const broken = join(repo, "ilegivel");
    git("worktree", "add", "-q", "-b", "ilegivel", broken);
    const { appFile, localConfig } = worktreePaths(broken);
    for (const file of [appFile, localConfig]) mkdirSync(dirname(file), { recursive: true });
    const cloud = WORKTREE_CONVEX_PORT_START;
    writeFileSync(
      localConfig,
      JSON.stringify({ deploymentName: "local-fixture", ports: { cloud, site: cloud + 1 } }),
    );
    writeFileSync(appFile, '{"app":');

    expect(await resolveConvexPort(repo, { preferred: cloud })).toBe(
      cloud + WORKTREE_CONVEX_PORT_STRIDE,
    );
  });
});
