import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

// As provas são scripts: importar o módulo roda a prova. Alvo, comandos e rede são simulados.
const edge = vi.hoisted(() => ({
  root: "",
  spawnSync: vi.fn(),
  spawn: vi.fn(),
  localConfig: vi.fn(),
  assertPort: vi.fn(),
}));
vi.mock("../lib/repo-root.mjs", () => ({
  get repoRoot() {
    return edge.root;
  },
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync: (command: string, args: string[]) =>
    command === "git" && args[0] === "rev-parse" ? "a".repeat(40) : "",
  spawnSync: edge.spawnSync,
  spawn: edge.spawn,
}));
vi.mock("../lib/fiscal-proof-plan.mjs", async (original) => ({
  ...(await original<typeof import("../lib/fiscal-proof-plan.mjs")>()),
  isSharedTarget: (name: string) => name === "shared-fictional-1",
}));
vi.mock("../lib/worktree/paths.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/paths.mjs")>()),
  worktreePaths: () => ({ app: "platform" }),
}));
vi.mock("../lib/worktree/deployment.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/deployment.mjs")>()),
  readLocalConfig: edge.localConfig,
}));
vi.mock("../lib/worktree/state.mjs", () => ({ assertLinkedWorktree: () => {} }));
vi.mock("../lib/worktree/env-file.mjs", async (original) => ({
  ...(await original<typeof import("../lib/worktree/env-file.mjs")>()),
  currentLocalSiteUrl: () => "http://localhost:5173",
}));
vi.mock("../lib/worktree/port-owner.mjs", () => ({
  assertBackendPortOwnedByCurrentUser: edge.assertPort,
}));

const fetchMock = vi.fn<typeof fetch>();
const argv = process.argv;
const commands = () => edge.spawnSync.mock.calls.map(([, args]) => (args as string[])[1]);
// O /health anônimo fora da instalação: `operatorSummary:deployment` inteiro.
const healthy = {
  status: "ok",
  appEnv: "validation",
  productEnv: "sandbox",
  fiscalEnv: "disabled",
  issuanceFiscal: "disabled",
  captureFiscal: "disabled",
  nfseCaptureFiscal: "disabled",
  manifestFiscal: "disabled",
  sha: "a".repeat(40),
};

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  edge.root = mkdtempSync(join(tmpdir(), "fnfe-hosted-proof-"));
  mkdirSync(join(edge.root, "platform/convex"), { recursive: true });
  writeFileSync(join(edge.root, "platform/convex/buildInfo.ts"), "original");
  edge.spawnSync.mockReturnValue({ status: 0 });
  // Túnel SSH simulado: anuncia o endereço assim que a prova passa a escutar a saída.
  edge.spawn.mockImplementation(() => {
    const stdout = new EventEmitter();
    stdout.once("newListener", () =>
      queueMicrotask(() =>
        stdout.emit("data", Buffer.from("tcp://synthetic.pinggy-free.link:443")),
      ),
    );
    return Object.assign(new EventEmitter(), { stdout, stderr: new EventEmitter(), kill() {} });
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  process.argv = argv;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(edge.root, { recursive: true, force: true });
});

const proofs = {
  certificates: {
    directory: ".ci-results/77",
    reference: "dev/issue-77-certificates-proof",
    run: () => import("./prove-certificates-hosted"),
  },
  deploy: {
    directory: ".ci-results/nfe",
    reference: "dev/issue-69-xml-proof",
    run: () => import("./deploy-nfe-proof.mjs"),
  },
  runtime: {
    directory: ".ci-results/nfe",
    reference: "dev/issue-69-xml-proof",
    run: () => {
      process.argv = ["node", "prove-nfe-runtime.mjs", "hosted"];
      return import("./prove-nfe-runtime.mjs");
    },
  },
};
type Proof = keyof typeof proofs;
function prepare(proof: Proof, name: string) {
  const { directory, reference } = proofs[proof];
  const output = join(edge.root, directory);
  mkdirSync(output, { recursive: true });
  writeFileSync(
    join(output, "hosted-target.json"),
    JSON.stringify({ name, type: "dev", reference }),
  );
  writeFileSync(join(output, "hosted.env"), `CONVEX_DEPLOY_KEY=dev:${name}|synthetic\n`);
  vi.stubEnv("NFE_PROOF_DEPLOY_KEY", `dev:${name}|synthetic`);
  return output;
}
const expectNothingWritten = () => {
  expect(edge.spawnSync).not.toHaveBeenCalled();
  expect(edge.spawn).not.toHaveBeenCalled();
  expect(readFileSync(join(edge.root, "platform/convex/buildInfo.ts"), "utf8")).toBe("original");
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toEqual([]);
};

it.each<Proof>(["certificates", "deploy", "runtime"])(
  "%s recusa o deployment compartilhado antes de qualquer comando ou chamada",
  async (proof) => {
    prepare(proof, "shared-fictional-1");
    fetchMock.mockImplementation(async () => Response.json(healthy));
    await expect(proofs[proof].run()).rejects.toThrow("compartilhado");
    expectNothingWritten();
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it.each<[Proof, string, () => Response]>([
  ["certificates", "de outro ambiente", () => Response.json({ ...healthy, appEnv: "development" })],
  ["certificates", "de produção", () => Response.json({ ...healthy, productEnv: "production" })],
  ["certificates", "que não responde", () => new Response("", { status: 503 })],
  ["deploy", "de outro ambiente", () => Response.json({ ...healthy, appEnv: "development" })],
  ["deploy", "com fisco ligado", () => Response.json({ ...healthy, fiscalEnv: "homologation" })],
])("%s confere o /health e não escreve em alvo %s", async (proof, _case, response) => {
  prepare(proof, "isolated-fictional-2");
  fetchMock.mockImplementation(async () => response());
  await expect(proofs[proof].run()).rejects.toThrow("nada foi escrito");
  expectNothingWritten();
});

it.each<[string, string, string[]]>([
  ["a troca de variáveis", "env", ["env"]],
  ["a publicação", "deploy", ["env", "deploy", "env"]],
])("certificates apaga backend.env quando %s falha", async (_case, failing, expected) => {
  const output = prepare("certificates", "isolated-fictional-2");
  // Deployment novo: ainda sem código publicado.
  fetchMock.mockImplementation(async () => new Response("", { status: 404 }));
  let seen = "";
  edge.spawnSync.mockImplementation((_node, args: string[]) => {
    if (args.includes("--from-file")) seen = readFileSync(join(output, "backend.env"), "utf8");
    return { status: args[1] === failing ? 1 : 0 };
  });
  await expect(proofs.certificates.run()).rejects.toThrow(`Convex ${failing} failed`);
  expect(commands()).toEqual(expected);
  expect(seen).toContain("BETTER_AUTH_SECRET=");
  expect(existsSync(join(output, "backend.env"))).toBe(false);
  expect(readFileSync(join(edge.root, "platform/convex/buildInfo.ts"), "utf8")).toBe("original");
});

it("deploy publica no alvo isolado novo", async () => {
  const output = prepare("deploy", "isolated-fictional-2");
  fetchMock
    .mockResolvedValueOnce(new Response("", { status: 404 }))
    .mockResolvedValueOnce(Response.json(healthy));
  await proofs.deploy.run();
  expect(commands()).toEqual(["deploy"]);
  expect(existsSync(join(output, "hosted-deploy.json"))).toBe(true);
});

it("deploy não aprova o recibo se a publicação ficou com uma captura fiscal ligada", async () => {
  const output = prepare("deploy", "isolated-fictional-2");
  fetchMock
    .mockResolvedValueOnce(new Response("", { status: 404 }))
    .mockResolvedValueOnce(Response.json({ ...healthy, captureFiscal: "enabled" }));
  await expect(proofs.deploy.run()).rejects.toThrow("captureFiscal");
  expect(existsSync(join(output, "hosted-deploy.json"))).toBe(false);
});

const local: Array<[string, () => Promise<unknown>]> = [
  [
    "prove-nfe-runtime",
    () => {
      process.argv = ["node", "prove-nfe-runtime.mjs", "local"];
      return import("./prove-nfe-runtime.mjs");
    },
  ],
  [
    "reference-local",
    () => {
      process.argv = ["node", "reference-local.mjs", "current", "ncm"];
      return import("./reference-local.mjs");
    },
  ],
];
it.each(local)("%s sem setup pede worktree:setup", async (_name, run) => {
  edge.localConfig.mockReturnValue(null);
  await expect(run()).rejects.toThrow("worktree:setup");
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each(local)("%s não envia a chave a uma porta que não é do usuário", async (_name, run) => {
  const output = join(edge.root, ".ci-results/nfe");
  mkdirSync(output, { recursive: true });
  writeFileSync(
    join(output, "independent.json"),
    JSON.stringify({ cases: [{ id: "synthetic" }], evaluatedAt: "2026-01-01" }),
  );
  const fixtures = join(edge.root, "tests/fixtures/nfe/4.00");
  mkdirSync(fixtures, { recursive: true });
  writeFileSync(join(fixtures, "synthetic.xml"), "<synthetic/>");
  edge.localConfig.mockReturnValue({ ports: { cloud: 3210, site: 3211 }, adminKey: "synthetic" });
  edge.assertPort.mockImplementation(() => {
    throw new Error("SYNTHETIC_FOREIGN_PORT");
  });
  fetchMock.mockImplementation(async () => Response.json({ status: "error" }));
  await expect(run()).rejects.toThrow("SYNTHETIC_FOREIGN_PORT");
  expect(fetchMock).not.toHaveBeenCalled();
  expect(edge.assertPort).toHaveBeenCalledWith(3210);
});
