import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import {
  ensureBackendEnvFile,
  parseEnv,
  writeRuntimeEnv,
} from "../scripts/lib/worktree/env-file.mjs";
import { localNodeEnv } from "../scripts/lib/worktree/convex-local.mjs";
import { worktreePaths } from "../scripts/lib/worktree/paths.mjs";
import { assertPrivateDirectories } from "../scripts/lib/worktree/operation.mjs";
import { readLocalConfig } from "../scripts/lib/worktree/deployment.mjs";

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "fnfe-worktree-test-"));
  roots.push(root);
  const paths = worktreePaths(root);
  mkdirSync(paths.convexDir);
  return paths;
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("reaplica crons off e retira credenciais extras mesmo em setup repetido", () => {
  const paths = fixture();
  writeFileSync(
    paths.backendEnv,
    "FNFE_CRONS=on\nFNFE_ALLOW_PRODUCTION=true\nRESEND_API_KEY=private\n",
  );
  ensureBackendEnvFile(paths, "http://localhost:5182");
  const env = parseEnv(readFileSync(paths.backendEnv, "utf8"));
  expect(env.get("FNFE_CRONS")).toBe("off");
  expect(env.has("FNFE_ALLOW_PRODUCTION")).toBe(false);
  expect(env.get("FNFE_WEBHOOK_MASTER_KEY")).toMatch(/^[0-9a-f]{64}$/);
  ensureBackendEnvFile(paths, "http://localhost:5182");
  expect(parseEnv(readFileSync(paths.backendEnv, "utf8")).get("FNFE_WEBHOOK_MASTER_KEY")).toBe(
    env.get("FNFE_WEBHOOK_MASTER_KEY"),
  );
});

it("o subprocesso Convex descarta chaves herdadas e usa o deployment deste worktree", () => {
  const paths = fixture();
  mkdirSync(dirname(paths.localConfig), { recursive: true });
  const config = { deploymentName: "local-fixture", ports: { cloud: 3214, site: 3215 } };
  writeFileSync(paths.localConfig, JSON.stringify(config));
  vi.stubEnv("CONVEX_DEPLOY_KEY", "private");
  vi.stubEnv("CONVEX_SELF_HOSTED_URL", "https://remote.invalid");
  vi.stubEnv("CONVEX_DEPLOYMENT", "prod:remote");
  for (const key of ["AUTH_PROXY_SECRET", "ACCOUNT_EMAIL_RECIPIENTS", "MAIL_API_KEY"])
    vi.stubEnv(key, "private");
  const env = localNodeEnv(paths);
  for (const key of ["AUTH_PROXY_SECRET", "ACCOUNT_EMAIL_RECIPIENTS", "MAIL_API_KEY"])
    expect(env[key]).toBeUndefined();
  expect(env.CONVEX_DEPLOY_KEY).toBeUndefined();
  expect(env.CONVEX_SELF_HOSTED_URL).toBeUndefined();
  expect(env.CONVEX_DEPLOYMENT).toBe("local:local-fixture");
  writeRuntimeEnv(paths, config, "http://localhost:5176");
  expect(parseEnv(readFileSync(paths.runtimeEnv, "utf8")).get("VITE_CONVEX_URL")).toBe(
    "http://127.0.0.1:3214",
  );
});

it("recusa junção de node_modules sem alterar o destino", () => {
  const paths = fixture();
  const other = fixture();
  const marker = join(other.root, "preservar.txt");
  writeFileSync(marker, "intacto");
  const link = join(paths.root, "node_modules");
  symlinkSync(other.root, link, "junction");
  try {
    expect(() => assertPrivateDirectories(paths)).toThrow(/junção ou symlink/);
    expect(readFileSync(marker, "utf8")).toBe("intacto");
  } finally {
    // Remove somente a ligação, antes da limpeza das raízes temporárias.
    // `rmSync` do Node 23 segue o symlink e recusa o diretório de destino.
    if (process.platform === "win32") rmdirSync(link);
    else unlinkSync(link);
  }
});

it("recusa configuração de nuvem e pares de portas inválidos", () => {
  const paths = fixture();
  mkdirSync(dirname(paths.localConfig), { recursive: true });
  for (const config of [
    { deploymentName: "production", ports: { cloud: 3210, site: 3211 } },
    { deploymentName: "anonymous-agent", ports: { cloud: 3210, site: 3213 } },
  ]) {
    writeFileSync(paths.localConfig, JSON.stringify(config));
    expect(() => readLocalConfig(paths)).toThrow(/inválida/);
  }
});
it("a tabela de docs/worktrees.md lista as variáveis que o setup grava", () => {
  const paths = fixture();
  writeRuntimeEnv(
    paths,
    { deploymentName: "local-fixture", ports: { cloud: 3214, site: 3215 } },
    "http://localhost:5176",
  );
  ensureBackendEnvFile(paths, "http://localhost:5176");
  const generated = [paths.runtimeEnv, paths.backendEnv].flatMap((file) => {
    const shown = relative(paths.root, file).replaceAll(sep, "/");
    return [...parseEnv(readFileSync(file, "utf8")).keys()].map((name) => `${name} ${shown}`);
  });
  const docs = readFileSync(join(import.meta.dirname, "../docs/worktrees.md"), "utf8");
  const documented = [...docs.matchAll(/^\| `([A-Z_]+)` +\| `([^`]+)` +\|/gm)].map(
    ([, name, file]) => `${name} ${file}`,
  );
  expect(documented.toSorted()).toEqual(generated.toSorted());
});
