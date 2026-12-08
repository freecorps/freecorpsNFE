import { describe, expect, it } from "vite-plus/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TAIL_LINES,
  redactProviderOutput,
  runPublicationSubprocess,
  subprocessFailure,
  subprocessFailureDetails,
} from "../lib/publication-subprocess.mjs";
import { publishRevision } from "../lib/validation-deploy.mjs";
import { bootstrapRevision } from "../lib/platform-release.mjs";
import { subprocessEnvironment } from "../lib/subprocess-environment.mjs";

// Built at runtime so the repository scanner never sees a credential-shaped literal.
const deployKey = "prod:" + "fake-deployment-123|" + "Q".repeat(48);
const jobSecret = "synthetic-job-secret-value";

function failingProvider(body: string) {
  const root = mkdtempSync(join(tmpdir(), "fnfe-publication-"));
  writeFileSync(join(root, "provider.mjs"), body);
  return root;
}

function runFailing(root: string) {
  const logs: string[] = [];
  let thrown: unknown;
  try {
    runPublicationSubprocess(root, "provider.mjs", ["deploy"], {
      env: subprocessEnvironment(process.env),
      secrets: [jobSecret],
      log: (text: string) => logs.push(text),
    });
  } catch (error) {
    thrown = error;
  }
  return { logs, thrown };
}

describe("runPublicationSubprocess", () => {
  it("deixa no log o motivo do provedor e o código de saída, sem credencial", () => {
    const root = failingProvider(
      [
        `console.log("Deploying to ${deployKey}");`,
        `console.error("auth header ${jobSecret}");`,
        `console.error("Schema validation failed: Document with ID x does not match the schema");`,
        "process.exit(3);",
      ].join("\n"),
    );
    try {
      const { logs, thrown } = runFailing(root);
      expect(thrown).toBeInstanceOf(Error);
      const text = logs.join("\n");
      expect(text).toContain("Schema validation failed");
      expect(text).toContain('"kind":"exit"');
      expect(text).toContain('"status":3');
      expect(text).toContain("Deploying to [redigido]");
      expect(text).not.toContain(deployKey.split("|")[1]);
      expect(text).not.toContain(jobSecret);
      // The error, which reaches the receipt path, carries only the closed record.
      expect((thrown as Error).message).not.toContain("Schema validation");
      expect(subprocessFailureDetails(thrown)).toEqual({
        kind: "exit",
        script: "provider.mjs",
        status: 3,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("não mascara valor curto, que não é credencial", () => {
    expect(redactProviderOutput("deploy true ok", ["true", "", undefined])).toBe("deploy true ok");
    expect(redactProviderOutput(`x=${jobSecret}`, [jobSecret])).toBe("x=[redigido]");
  });

  it("não imprime nada quando o provedor termina bem", () => {
    const root = failingProvider('console.log("ok");');
    try {
      const { logs, thrown } = runFailing(root);
      expect(thrown).toBeUndefined();
      expect(logs).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("subprocessFailure", () => {
  it("separa timeout, sinal externo e recusa do provedor", () => {
    expect(
      subprocessFailure("s.mjs", {
        status: null,
        signal: "SIGTERM",
        error: Object.assign(new Error("spawnSync ETIMEDOUT"), { code: "ETIMEDOUT" }),
      }).failure,
    ).toEqual({ kind: "timeout", script: "s.mjs", signal: "SIGTERM" });
    expect(subprocessFailure("s.mjs", { status: null, signal: "SIGKILL" }).failure).toEqual({
      kind: "signal",
      script: "s.mjs",
      signal: "SIGKILL",
    });
    expect(
      subprocessFailure("s.mjs", {
        status: null,
        signal: "SIGTERM",
        error: Object.assign(new Error("spawnSync ENOBUFS"), { code: "ENOBUFS" }),
      }).failure,
    ).toEqual({ kind: "output-limit", script: "s.mjs", signal: "SIGTERM" });
    expect(
      subprocessFailure("s.mjs", {
        status: null,
        signal: null,
        error: Object.assign(new Error("spawnSync ENOENT"), { code: "ENOENT" }),
      }).failure,
    ).toEqual({ kind: "spawn", script: "s.mjs" });
    expect(subprocessFailure("s.mjs", { status: 1, signal: null }).failure).toEqual({
      kind: "exit",
      script: "s.mjs",
      status: 1,
    });
  });

  it("guarda só as últimas linhas de cada saída e corta chave privada", () => {
    const stderr = Array.from({ length: 100 }, (_, index) => `linha ${index}`).join("\n");
    const { log } = subprocessFailure("s.mjs", {
      status: 1,
      signal: null,
      stderr,
      stdout: "antes\n-----BEGIN " + "PRIVATE KEY-----\nMIIB",
    });
    expect(log).toContain(`linha 99`);
    expect(log).toContain(`linha ${100 - TAIL_LINES}`);
    expect(log).not.toContain(`linha ${99 - TAIL_LINES}\n`);
    expect(log).toContain("antes");
    expect(log).not.toContain("MIIB");
  });

  it("não imprime o corpo de uma chave privada cujo cabeçalho ficou fora da cauda", () => {
    const body = Array.from({ length: 60 }, (_, index) => `KEYBODY${index}`).join("\n");
    const { log } = subprocessFailure("s.mjs", {
      status: 1,
      signal: null,
      stderr: "-----BEGIN " + "PRIVATE KEY-----\n" + body,
    });
    expect(log).not.toContain("KEYBODY");
    expect(log).toContain("[redigido: chave privada]");
  });
});

describe("publishRevision com falha de subprocesso", () => {
  it("registra a categoria da falha no recibo, sem a saída do provedor", async () => {
    const root = failingProvider(
      'console.error("private-provider-output: refused"); process.exit(1);',
    );
    const receipts: Record<string, unknown>[] = [];
    try {
      await expect(
        publishRevision(
          "a".repeat(40),
          {
            preflight: async () => {},
            build: async () => {},
            eligible: async () => true,
            probe: async () => ({ key: "persistence-v1", nonce: "synthetic" }),
            backend: async () =>
              runPublicationSubprocess(root, "provider.mjs", [], {
                env: subprocessEnvironment(process.env),
                log: () => {},
              }),
            frontend: async () => {},
            smoke: async () => {},
          },
          (receipt: Record<string, unknown>) => receipts.push(receipt),
        ),
      ).rejects.toThrow(
        'failed in backend; state=partial; failure={"kind":"exit","script":"provider.mjs","status":1}',
      );
      expect(receipts.at(-1)).toMatchObject({
        state: "partial",
        phase: "backend",
        failure: { kind: "exit", script: "provider.mjs", status: 1 },
      });
      expect(JSON.stringify(receipts)).not.toContain("private-provider-output");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("bootstrapRevision com falha de subprocesso", () => {
  it("também registra a categoria da falha no recibo", async () => {
    const root = failingProvider(
      'console.error("private-provider-output: refused"); process.exit(2);',
    );
    const receipts: Record<string, unknown>[] = [];
    try {
      await expect(
        bootstrapRevision(
          "a".repeat(40),
          {
            preflight: async () => {},
            build: async () => {},
            eligible: async () => true,
            backend: async () =>
              runPublicationSubprocess(root, "provider.mjs", [], {
                env: subprocessEnvironment(process.env),
                log: () => {},
              }),
          },
          (receipt: Record<string, unknown>) => receipts.push(receipt),
        ),
      ).rejects.toThrow(
        'Bootstrap failed in backend; state=partial; failure={"kind":"exit","script":"provider.mjs","status":2}',
      );
      expect(receipts.at(-1)).toMatchObject({
        state: "partial",
        phase: "backend",
        failure: { kind: "exit", script: "provider.mjs", status: 2 },
      });
      expect(JSON.stringify(receipts)).not.toContain("private-provider-output");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
