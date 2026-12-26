import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { repoRoot } from "../lib/repo-root.mjs";
import { extractZip, writeZip } from "../lib/offsite-backup-zip.mjs";
import { restoreIncremental } from "../lib/incremental-backup.mjs";
import { r2Client } from "../lib/offsite-backup.mjs";

/**
 * The whole `snapshot` command against a simulated production, R2, age and Convex CLI. The
 * publications happen where the test puts them: while the files are copied or during the export.
 */
const world = vi.hoisted(() => ({
  tool: (_bin: string, _args: string[]): { status: number; stdout: string } => {
    throw new Error("Simulação não preparada");
  },
  git: (_args: string[]): string => {
    throw new Error("Simulação não preparada");
  },
}));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawnSync: (bin: string, args: string[]) => world.tool(bin, args),
  execFileSync: (_bin: string, args: string[]) => world.git(args),
}));

const maxBytes = 10 * 1024 ** 2;
/** Published history, oldest first; `reshaped` changes what the backup inventories. */
let history: { first: string; second: string; third: string; fourth: string; reshaped: string };
let gitDirectory: string;
/** The job's checkout, shallow as `actions/checkout` leaves it: later revisions need a fetch. */
let checkout: "first" | "reshaped";
let git: (cwd: string, args: string[]) => string;
beforeAll(async () => {
  const { execFileSync } =
    await vi.importActual<typeof import("node:child_process")>("node:child_process");
  // A hook's own GIT_* variables would point these commands at the project.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  git = (cwd, args) =>
    execFileSync(
      "git",
      ["-c", "user.name=teste", "-c", "user.email=teste@example.com", "-C", cwd, ...args],
      { encoding: "utf8", stdio: "pipe", env },
    ).trim();
  gitDirectory = mkdtempSync(join(tmpdir(), "fnfe-offsite-git-"));
  const origin = join(gitDirectory, "origin");
  mkdirSync(join(origin, "scripts/lib"), { recursive: true });
  git(origin, ["init", "--quiet"]);
  const commit = (path: string, text: string) => {
    writeFileSync(join(origin, path), text);
    git(origin, ["add", "."]);
    git(origin, ["commit", "--quiet", "--no-verify", "-m", text]);
    return git(origin, ["rev-parse", "HEAD"]);
  };
  writeFileSync(join(origin, "scripts/lib/offsite-backup.mjs"), "envelopes");
  history = {
    first: commit("scripts/lib/incremental-backup.mjs", "campos"),
    second: commit("tela", "segunda"),
    third: commit("tela", "terceira"),
    fourth: commit("tela", "quarta"),
    reshaped: commit("scripts/lib/incremental-backup.mjs", "campos e um novo"),
  };
  for (const name of ["first", "reshaped"] as const) {
    const path = join(gitDirectory, name);
    mkdirSync(path);
    git(path, ["init", "--quiet"]);
    git(path, ["remote", "add", "origin", pathToFileURL(origin).href]);
    git(path, ["fetch", "--quiet", "--depth=1", "origin", history[name]]);
    git(path, ["checkout", "--quiet", "FETCH_HEAD"]);
  }
}, 60_000);
afterAll(() => rmSync(gitDirectory, { recursive: true, force: true }));

type Stored = { metadata: Record<string, unknown> & { _id: string }; bytes: Buffer };
const stored = (id: string, text: string): Stored => {
  const bytes = Buffer.from(text);
  return {
    bytes,
    metadata: {
      _id: id,
      _creationTime: 1,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("base64"),
      contentType: "application/xml",
    },
  };
};
const old = stored("arquivo_antigo", "<NFe>original copiado antes</NFe>");
const fresh = stored("arquivo_novo", "<NFe>original criado depois</NFe>");

let dir: string;
let production: { sha: string; files: Stored[] };
let bucket: Map<string, Buffer>;
let onDownload: () => void;
let onExport: (attempt: number) => void;
let exports: number;

/** The database export of a revision: one artifact row per stored file. */
async function exportZip(files: Stored[]) {
  const source = mkdtempSync(join(dir, "export-"));
  const file = (name: string, content: string) => {
    const path = join(source, name);
    writeFileSync(path, content);
    return path;
  };
  const rows = files.map(({ metadata }) => ({
    _id: `row_${metadata._id}`,
    storageId: metadata._id,
  }));
  const zip = join(source, "db.zip");
  await writeZip(
    new Map([
      ["_tables/documents.jsonl", file("tables", '{"name":"documentArtifacts"}\n')],
      [
        "documentArtifacts/documents.jsonl",
        file("artifacts", rows.map((row) => JSON.stringify(row) + "\n").join("")),
      ],
    ]),
    zip,
    maxBytes,
  );
  return readFileSync(zip);
}
let zips: Map<string, Buffer>;

async function bodyOf(body: unknown) {
  if (body === undefined) return Buffer.alloc(0);
  if (typeof body === "string" || body instanceof Uint8Array) return Buffer.from(body);
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Buffer>) chunks.push(chunk);
  return Buffer.concat(chunks);
}
const page = (items: unknown[]) => ({ page: items, isDone: true, continueCursor: "" });
const resolved = (file: Stored | undefined) =>
  file
    ? {
        metadata: file.metadata,
        url: `https://storage.invalid/${file.metadata._id}`,
        exportPart: false,
      }
    : null;
function query(path: string, args: any, component?: string) {
  if (path === "_system/cli/queryEnvironmentVariables")
    return [
      { name: "BETTER_AUTH_SECRET", value: "segredo-sintetico" },
      { name: "FNFE_WEBHOOK_MASTER_KEY", value: "chave-sintetica" },
      {
        name: "FNFE_PLATFORM_CERT_KEYS",
        value: JSON.stringify({ active: "v1", keys: { v1: "sintetica" } }),
      },
    ];
  if (path === "_system/cli/tables") return page(component ? [] : [{ name: "documentArtifacts" }]);
  if (path === "_system/cli/tableData")
    return page(production.files.map(({ metadata }) => ({ storageId: metadata._id })));
  if (path === "backupInventory:page") return page(production.files.map(resolved));
  if (path === "backupInventory:resolve")
    return args.ids.map((id: string) =>
      resolved(production.files.find(({ metadata }) => metadata._id === id)),
    );
  throw new Error(`Consulta inesperada: ${path}`);
}
async function simulatedFetch(input: string | URL, init: RequestInit = {}) {
  const url = new URL(input);
  if (url.pathname === "/health") return Response.json({ sha: production.sha });
  if (url.pathname === "/api/query") {
    const { path, args, componentPath } = JSON.parse(init.body as string);
    return Response.json({ status: "success", value: query(path, args, componentPath) });
  }
  if (url.hostname === "storage.invalid") {
    const file = production.files.find(({ metadata }) => url.pathname === `/${metadata._id}`);
    onDownload();
    return file ? new Response(new Uint8Array(file.bytes)) : new Response(null, { status: 404 });
  }
  if (!url.hostname.endsWith(".r2.cloudflarestorage.com"))
    throw new Error(`Destino inesperado: ${url.hostname}`);
  const key = decodeURIComponent(url.pathname.split("/").slice(2).join("/"));
  const object = bucket.get(key);
  if (init.method === "PUT") {
    if (object && new Headers(init.headers).get("if-none-match"))
      return new Response(null, { status: 412 });
    bucket.set(key, await bodyOf(init.body));
    return new Response(null);
  }
  if (init.method === "DELETE") {
    bucket.delete(key);
    return new Response(null, { status: 204 });
  }
  if (!object) return new Response(null, { status: 404 });
  return new Response(init.method === "HEAD" ? null : new Uint8Array(object), {
    headers: { "content-length": String(object.length) },
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "fnfe-offsite-test-"));
  production = { sha: history.first, files: [old] };
  bucket = new Map();
  exports = 0;
  onDownload = () => {};
  onExport = () => {};
  checkout = "first";
  zips = new Map([
    ["old", await exportZip([old])],
    ["fresh", await exportZip([fresh])],
  ]);
  world.tool = (_bin, args) => {
    const after = (flag: string) => args[args.indexOf(flag) + 1]!;
    if (args.includes("export")) {
      // The export is of the moment it starts; a publication during it comes after.
      writeFileSync(after("--path"), zips.get(production.files.includes(old) ? "old" : "fresh")!);
      onExport(++exports);
    } else if (args[0] === "-y") return { status: 0, stdout: "age1verificador\n" };
    else if (args[0] === "-o") writeFileSync(after("-o"), "identidade");
    else copyFileSync(args.at(-1)!, after("-o"));
    return { status: 0, stdout: "" };
  };
  world.git = (args) => git(join(gitDirectory, checkout), args);
  vi.stubGlobal("fetch", simulatedFetch);
  vi.stubEnv("CONVEX_DEPLOY_KEY", "prod:elated-possum-295|sintetica");
  vi.stubEnv("R2_ACCESS_KEY_ID", "sintetica");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "sintetica");
  vi.stubEnv("RUNNER_TEMP", dir);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

async function runSnapshot() {
  const { argv, exitCode } = process;
  process.argv = [argv[0]!, "backup-offsite.mjs", "snapshot"];
  vi.resetModules();
  try {
    await import("./backup-offsite.mjs");
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
  }
  return JSON.parse(
    readFileSync(join(repoRoot, ".ci-results/offsite-backup/snapshot.json"), "utf8"),
  );
}
const manifests = () =>
  [...bucket]
    .filter(([key]) => key.endsWith("/manifest.json"))
    .map(([, body]) => JSON.parse(body.toString("utf8")));
const publish = (sha: string, files = production.files) => {
  production = { sha, files };
};
/** Recovers the published copy from the bucket alone, as a custodian does. */
async function recovered(manifest: any) {
  const scratch = join(dir, "recuperacao");
  mkdirSync(scratch);
  const database = join(scratch, "database.zip");
  writeFileSync(
    database,
    bucket.get(`elated-possum-295/snapshots/${manifest.id}/snapshot.zip.age`)!,
  );
  const entries = await extractZip(database, join(scratch, "entries"), maxBytes);
  await restoreIncremental({
    manifest,
    entries,
    client: r2Client({
      accountId: "conta",
      bucket: "balde",
      credentials: { accessKeyId: "sintetica", secretAccessKey: "sintetica" },
    }),
    directory: scratch,
    decrypt: (from: string, to: string) => copyFile(from, to),
    zip: join(scratch, "restored.zip"),
    maxBytes,
  });
  const text = (name: string) => readFileSync(entries.get(name)!, "utf8");
  return { text, has: (name: string) => entries.has(name) };
}

it("aceita a publicação feita durante a cópia dos arquivos e registra a revisão do export", async () => {
  // The new revision also replaces the file: the copied one is gone, the export names another.
  onDownload = () => {
    if (production.sha === history.first) publish(history.second, [fresh]);
  };
  const receipt = await runSnapshot();
  expect(receipt).toMatchObject({ result: "passed", codeSha: history.second });
  expect(exports).toBe(1);
  const [manifest] = manifests();
  expect(manifest.codeSha).toBe(history.second);
  const restored = await recovered(manifest);
  expect(restored.text("documentArtifacts/documents.jsonl")).toContain(fresh.metadata._id);
  expect(restored.text(`_storage/${fresh.metadata._id}`)).toBe(fresh.bytes.toString());
  expect(restored.text(`_storage/${old.metadata._id}`)).toBe(old.bytes.toString());
});

it("repete só o export quando a publicação acontece durante ele", async () => {
  let downloads = 0;
  onDownload = () => void downloads++;
  onExport = (attempt) => {
    if (attempt === 1) publish(history.second, [fresh]);
  };
  const receipt = await runSnapshot();
  expect(receipt).toMatchObject({ result: "passed", codeSha: history.second, exportAttempts: 2 });
  // One download per file: the retry copies nothing again.
  expect(downloads).toBe(2);
  const [manifest] = manifests();
  expect(manifest.codeSha).toBe(history.second);
  const restored = await recovered(manifest);
  expect(restored.text("documentArtifacts/documents.jsonl")).not.toContain(old.metadata._id);
});

it("falha sem manifesto quando toda tentativa de export coincide com uma publicação", async () => {
  onExport = (attempt) => publish([history.second, history.third, history.fourth][attempt - 1]!);
  const receipt = await runSnapshot();
  expect(receipt).toMatchObject({
    result: "failed",
    error: "Houve publicação durante o export; repetir",
    exportAttempts: 3,
  });
  expect(exports).toBe(3);
  // Only the immutable copies stay: no snapshot, no manifest and no lease.
  expect([...bucket.keys()].filter((key) => !key.includes("/objects/"))).toEqual([]);
});

it("não repete o export quando a execução já não tem folga no tempo do job", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onExport = () => {
    publish(history.second);
    vi.setSystemTime(Date.now() + 31 * 60_000);
  };
  expect(await runSnapshot()).toMatchObject({
    result: "failed",
    error: "Houve publicação durante o export; repetir",
    exportAttempts: 1,
  });
  expect(manifests()).toEqual([]);
});

it.each([
  ["feita durante a cópia", () => (onDownload = () => publish(history.reshaped))],
  ["feita entre o checkout e o início do backup", () => publish(history.reshaped)],
  ["que o git não encontra", () => publish("f".repeat(40))],
])("não exporta a revisão que o checkout não conhece: publicação %s", async (_when, happen) => {
  happen();
  expect(await runSnapshot()).toMatchObject({
    result: "failed",
    error: "A produção tem uma publicação que este checkout não conhece; o próximo disparo repete",
  });
  expect(exports).toBe(0);
  expect(manifests()).toEqual([]);
});

it("copia a produção anterior ao checkout, como depois de um deploy que falhou", async () => {
  checkout = "reshaped";
  expect(await runSnapshot()).toMatchObject({ result: "passed", codeSha: history.first });
});
