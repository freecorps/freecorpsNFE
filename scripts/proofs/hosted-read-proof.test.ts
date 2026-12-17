import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  checkHostedEnvironment,
  parsePreviewKey,
  readPreviewKey,
  redact,
  resolvePreviewTarget,
  verifyPreviewEnvironment,
} from "../lib/hosted-read-proof.mjs";

const root = resolve(".");
// Synthetic keys built at runtime, so no key-shaped literal reaches the repository scanner.
const secret = "s".repeat(24) + "Q".repeat(24);
const projectKey = ["preview", "freecorps", "freecorpsnfe"].join(":") + "|" + secret;
const adminKey = ["preview", "happy-otter-123"].join(":") + "|" + "a".repeat(48);
const denied = ["modest-seal-118", "elated-possum-295"];

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hosted-read-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
const keyFile = async (content: string, name = "preview.env") => {
  const path = join(dir, name);
  await writeFile(path, content);
  return path;
};
const code = async (promise: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof promise === "function" ? promise() : promise);
  } catch (error) {
    return (error as Error).message;
  }
  return "accepted";
};

describe("argumentos", () => {
  it("recusa chave ou seletor Convex herdado do terminal", async () => {
    expect(await code(() => checkHostedEnvironment({}))).toBe("accepted");
    for (const name of [
      "CONVEX_DEPLOY_KEY",
      "CONVEX_DEPLOYMENT",
      "CONVEX_SELF_HOSTED_URL",
      "CONVEX_SELF_HOSTED_ADMIN_KEY",
      "CONVEX_PROVISION_HOST",
    ])
      expect(await code(() => checkHostedEnvironment({ [name]: "x" }))).toBe(
        "INHERITED_CONVEX_SELECTOR",
      );
  });
});

describe("arquivo da chave", () => {
  it("recusa chaves de produção, dev, projeto, legadas e malformadas sem ecoar o valor", async () => {
    for (const key of [
      `prod:elated-possum-295|${secret}`,
      `dev:modest-seal-118|${secret}`,
      `project:freecorps:freecorpsnfe|${secret}`,
      secret,
      `custom:happy-otter-123|${secret}`,
    ]) {
      const message = await code(() => parsePreviewKey(key));
      expect(message).toBe("PREVIEW_KEY_REQUIRED");
      const file = await keyFile(`CONVEX_DEPLOY_KEY=${key}\n`);
      expect(await code(() => readPreviewKey(file, root))).toBe("PREVIEW_KEY_REQUIRED");
    }
  });
  it("recusa arquivo dentro de qualquer árvore Git, com .git pasta ou arquivo de worktree", async () => {
    for (const [repo, makeGit] of [
      ["repo", (path: string) => mkdir(path)],
      ["worktree", (path: string) => writeFile(path, "gitdir: /elsewhere\n")],
    ] as const) {
      await mkdir(join(dir, repo, "deep", "er"), { recursive: true });
      await makeGit(join(dir, repo, ".git"));
      const path = join(dir, repo, "deep", "er", "preview.env");
      await writeFile(path, `CONVEX_DEPLOY_KEY=${projectKey}`);
      expect(await code(() => readPreviewKey(path, root))).toBe("KEY_FILE_INSIDE_GIT");
    }
    // The same file outside any tree is accepted.
    expect(readPreviewKey(await keyFile(`CONVEX_DEPLOY_KEY=${projectKey}`), root).kind).toBe(
      "project",
    );
  });
});

describe("alvo", () => {
  const authorized = (body: unknown, status = 200) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    };
    return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
  };
  const preview = {
    deploymentType: "preview",
    deploymentName: "happy-otter-123",
    url: "https://happy-otter-123.convex.cloud",
    adminKey,
  };

  it("recusa resposta que não é o mesmo preview, alvo proibido e falha de autorização", async () => {
    const parsed = parsePreviewKey(projectKey);
    for (const body of [
      { ...preview, deploymentType: "prod" },
      { ...preview, url: "https://happy-otter-123.convex.site" },
      { ...preview, url: "https://other-otter-9.convex.cloud" },
      { ...preview, adminKey: `preview:other-otter-9|${secret}` },
      {
        ...preview,
        deploymentName: "modest-seal-118",
        url: "https://modest-seal-118.convex.cloud",
        adminKey: `preview:modest-seal-118|${secret}`,
      },
      null,
    ])
      expect(
        await code(
          resolvePreviewTarget(parsed, "fnfe-642-a", {
            ...authorized(body),
            clientVersion: "1",
            denied,
          }),
        ),
      ).toBe("PREVIEW_TARGET_INVALID");
    expect(
      await code(
        resolvePreviewTarget(parsed, "fnfe-642-a", {
          ...authorized({ error: secret }, 401),
          clientVersion: "1",
          denied,
        }),
      ),
    ).toBe("PREVIEW_AUTHORIZATION_FAILED");
    const throwing = (async () => {
      throw new Error(`network failed for ${projectKey}`);
    }) as unknown as typeof fetch;
    const message = await code(
      resolvePreviewTarget(parsed, "fnfe-642-a", {
        fetchImpl: throwing,
        clientVersion: "1",
        denied,
      }),
    );
    expect(message).toBe("PREVIEW_AUTHORIZATION_FAILED");
    expect(
      await code(
        resolvePreviewTarget(parsePreviewKey(`preview:modest-seal-118|${secret}`), undefined, {
          clientVersion: "1",
          denied,
        }),
      ),
    ).toBe("PREVIEW_TARGET_INVALID");
  });
});

describe("ambiente do preview", () => {
  const backend = (variables: Record<string, string>, crons: unknown[] = []) => {
    const paths: string[] = [];
    const call = async (_kind: string, path: string) => {
      paths.push(path);
      return path === "_system/cli/queryEnvironmentVariables"
        ? Object.entries(variables).map(([name, value]) => ({ name, value }))
        : crons;
    };
    return { paths, call };
  };
  const expected = { FNFE_HOSTED_PROOF: "preview-642", FNFE_CRONS: "off", FISCAL_ENV: "disabled" };
  it("recusa perfil da plataforma, credenciais, valores divergentes e crons registrados", async () => {
    const secretValue = "x".repeat(32);
    for (const [variables, names] of [
      [{}, "FISCAL_ENV,FNFE_CRONS,FNFE_HOSTED_PROOF"],
      [{ ...expected, APP_ENV: "development" }, "APP_ENV"],
      [{ ...expected, BETTER_AUTH_SECRET: secretValue }, "BETTER_AUTH_SECRET"],
      [{ ...expected, FISCAL_ENV: "homologation" }, "FISCAL_ENV"],
    ] as const) {
      // Names only: a value, even a secret one, never reaches the message.
      const message = await code(verifyPreviewEnvironment(backend(variables).call));
      expect(message).toBe(`PREVIEW_ENVIRONMENT_INVALID ${names}`);
      expect(message).not.toContain(secretValue);
    }
    expect(await code(verifyPreviewEnvironment(backend(expected, [{ name: "x" }]).call))).toBe(
      "PREVIEW_CRONS_PRESENT",
    );
  });
});

describe("redação", () => {
  it("remove a chave conhecida e qualquer valor com forma de chave Convex", () => {
    const text = `falhou ${projectKey} e ${adminKey}; prod:a-b-1|${secret}, project:t:p|${secret}`;
    const clean = redact(text, [projectKey]);
    for (const value of [projectKey, adminKey, secret]) expect(clean).not.toContain(value);
    expect(clean).toContain("falhou [redigido]");
  });
});

describe("CLI", () => {
  const run = async (args: string[], env: Record<string, string> = {}) => {
    const clean = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("CONVEX_")),
    );
    try {
      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        ["scripts/proofs/prove-document-content-hosted.mjs", ...args],
        { cwd: root, env: { ...clean, ...env } },
      );
      return { status: 0, output: stdout + stderr };
    } catch (error) {
      const failure = error as { code: number; stdout: string; stderr: string };
      return { status: failure.code, output: failure.stdout + failure.stderr };
    }
  };

  it("recusa antes da rede e sem imprimir a chave", async () => {
    const fixtures = join(dir, "fixtures.json");
    await writeFile(fixtures, "[]");
    const production = await keyFile(`CONVEX_DEPLOY_KEY=prod:elated-possum-295|${secret}`);
    const preview = await keyFile(`CONVEX_DEPLOY_KEY=${projectKey}`, "preview2.env");
    for (const [args, env, expected] of [
      [["--read", fixtures], {}, "HOSTED_ARGUMENTS_INVALID"],
      [
        ["--key-file", preview, "--read", fixtures],
        { CONVEX_DEPLOY_KEY: projectKey },
        "INHERITED_CONVEX_SELECTOR",
      ],
      // Fixtures are checked before the key file is even opened.
      [["--key-file", production, "--read", fixtures], {}, "READ_FIXTURES_INVALID"],
    ] as const) {
      const result = await run([...args], env);
      expect(result.status).toBe(1);
      expect(result.output.trim()).toBe(expected);
      expect(result.output).not.toContain(secret);
    }
    // With a complete synthetic matrix, a production key is the refusal, still offline.
    const valid = join(dir, "valid.json");
    await writeFile(
      valid,
      JSON.stringify(
        ["invoice", "service-invoice-batch", ...Array<string>(3).fill("service-invoice")].map(
          (kind, index) => ({
            model: kind === "invoice" ? "55" : "nfse",
            kind,
            content: {
              result: JSON.stringify({
                document: { kind, number: String(index) },
                documentCount: 3,
              }),
              items: [],
              ...(kind === "invoice" ? { fiscalEvidence: "{}", snapshot: "{}" } : {}),
            },
          }),
        ),
      ),
    );
    const refused = await run(["--key-file", production, "--read-node", valid]);
    expect(refused).toEqual({ status: 1, output: "PREVIEW_KEY_REQUIRED\n" });
  });
});
