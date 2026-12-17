import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createHash } from "node:crypto";
import {
  existsSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import * as fs from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { acceptanceSteps, runLocalValidation, runProof } from "../lib/proof-runner.mjs";
import { acquireValidationLock, VALIDATION_LOCK_TOKEN } from "../lib/validation-lock.mjs";
import { subprocessEnvironment } from "../lib/subprocess-environment.mjs";
import { repoUrl } from "../lib/repo-root.mjs";

// Só o teste de substituição recusada troca a implementação real.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

const sha = (content: string) => createHash("sha256").update(content).digest("hex");
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "proof-runner-"));
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "scripts/prove-x.mjs"), "runner");
  writeFileSync(join(root, "schema.ts"), "schema");
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(fs.renameSync).mockReset();
  rmSync(root, { recursive: true, force: true });
});

// Git e subprocessos simulados: nenhuma prova real roda nestes testes.
function fakeGit(status: string[] = [""]) {
  const calls: string[][] = [];
  const git = (...args: string[]) => {
    calls.push(args);
    if (args[0] === "status") return (status.length > 1 ? status.shift() : status[0]) ?? "";
    if (args[0] === "rev-parse" && args[1] === "--verify") return BASE;
    if (args[0] === "rev-parse") return HEAD;
    if (args[0] === "diff" || args[0] === "ls-files") return "";
    throw new Error(`git ${args.join(" ")}`);
  };
  return { git, calls };
}

function fakeSpawn(outcomes: Record<string, { status: number; stdout?: string; error?: Error }>) {
  const calls: { file: string; args: string[]; env: Record<string, string> }[] = [];
  const spawn = (file: string, args: string[], options: { env: Record<string, string> }) => {
    calls.push({ file, args, env: options.env });
    const outcome = outcomes[args.join(" ")] ?? { status: 0 };
    return {
      status: outcome.status,
      signal: null,
      stdout: outcome.stdout ?? "",
      stderr: "",
      error: outcome.error,
    };
  };
  return { spawn, calls };
}

const steps = [
  { name: "first", command: ["bun", "run", "first"] },
  { name: "second", command: ["node", "second.mjs"], env: { CONTRACT_BASE: "origin/main" } },
  { name: "third", command: ["bun", "run", "third"] },
];

function prove(overrides: Partial<Parameters<typeof runProof>[0]> = {}) {
  return runProof({
    root,
    proof: "x",
    runner: "scripts/prove-x.mjs",
    output: "out",
    base: "origin/main",
    inputs: ["schema.ts"],
    steps,
    env: { PATH: "/bin", SECRET_TOKEN: "não pode vazar" },
    spawn: fakeSpawn({}).spawn,
    git: fakeGit().git,
    now: () => new Date("2026-10-20T12:00:00.000Z"),
    ...overrides,
  });
}

describe("runProof", () => {
  it("records revision, base, environment, commands, inputs and log hashes", () => {
    const { spawn, calls } = fakeSpawn({ "run first": { status: 0, stdout: "ok" } });
    const receipt = prove({ spawn });

    expect(receipt).toMatchObject({
      proof: "x",
      codeSha: HEAD,
      dirty: false,
      base: { ref: "origin/main", sha: BASE },
      runnerSha256: sha("runner"),
      inputs: { "schema.ts": sha("schema") },
      environment: "local-only",
      syntheticOnly: true,
      result: "passed",
    });
    expect(receipt.runtime.platform).toBe(process.platform);
    expect(receipt.commands.map((command: { name: string }) => command.name)).toEqual([
      "first",
      "second",
      "third",
    ]);
    expect(receipt.commands[0]).toMatchObject({
      command: "bun run first",
      exitCode: 0,
      logFile: "first.txt",
      logSha256: sha("ok\n"),
      result: "passed",
    });
    expect(readFileSync(join(root, "out/first.txt"), "utf8")).toBe("ok\n");
    expect(JSON.parse(readFileSync(join(root, "out/receipt.json"), "utf8"))).toEqual(receipt);
    // Runtime, ambiente da etapa e a posse desta execução chegam ao subprocesso.
    expect(calls[1]?.env).toEqual({
      PATH: "/bin",
      CONTRACT_BASE: BASE,
      [VALIDATION_LOCK_TOKEN]: expect.any(String),
    });
  });

  it("stops at the failing step and writes a failure receipt pointing to its log", () => {
    const { spawn, calls } = fakeSpawn({ "second.mjs": { status: 2, stdout: "quebrou" } });
    const receipt = prove({ spawn });

    expect(receipt.result).toBe("failed");
    expect(receipt.failedStep).toBe("second");
    expect(receipt.error).toBe("second falhou; veja out/second.txt");
    expect(calls).toHaveLength(2);
    expect(receipt.commands[1]).toMatchObject({
      exitCode: 2,
      result: "failed",
      logSha256: sha("quebrou\n"),
    });
    const written = JSON.parse(readFileSync(join(root, "out/receipt.json"), "utf8"));
    expect(written.result).toBe("failed");
    expect(written.failedStep).toBe("second");
  });

  it("refuses a dirty checkout before running anything", () => {
    const { spawn, calls } = fakeSpawn({});
    expect(prove({ spawn, git: fakeGit([" M file.ts"]).git })).toMatchObject({
      result: "failed",
      failedStep: "preconditions",
      error: expect.stringMatching(/commit/),
    });
    expect(calls).toHaveLength(0);
  });

  it("does not approve a proof that changed the checkout", () => {
    const receipt = prove({ git: fakeGit(["", " M generated.ts"]).git });
    expect(receipt.result).toBe("failed");
    expect(receipt.error).toBe("A prova alterou o checkout");
  });
});

function local(overrides: Partial<Parameters<typeof runProof>[0]> = {}) {
  return runLocalValidation({
    root,
    proof: "local",
    runner: "scripts/prove-x.mjs",
    output: "out",
    base: "origin/main",
    steps: acceptanceSteps("origin/main", { cache: true }),
    git: fakeGit().git,
    spawn: fakeSpawn({}).spawn,
    ...overrides,
  });
}

function initializeGit() {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-q");
  writeFileSync(join(root, ".gitignore"), ".ci-results/\nout/\n");
  git("add", ".");
  git(
    "-c",
    "user.name=Proof Test",
    "-c",
    "user.email=proof@example.invalid",
    "commit",
    "-qm",
    "fixture",
  );
  git("branch", "base");
  return git;
}

describe("local and candidate attempts", () => {
  it("accepts a staged change locally but refuses it as proof", () => {
    const git = initializeGit();
    writeFileSync(join(root, "schema.ts"), "changed");
    git("add", "schema.ts");
    const strict = prove({ git: undefined, base: "base", uniqueAttempt: true });
    expect(strict).toMatchObject({
      result: "failed",
      codeSha: null,
      failedStep: "preconditions",
      dirty: true,
    });
    const receipt = local({ git: undefined, base: "base" });
    expect(receipt).toMatchObject({
      result: "passed",
      mode: "local",
      codeSha: null,
      headReference: git("rev-parse", "HEAD"),
      checkout: { start: { dirty: true }, end: { dirty: true }, changed: false },
      cache: { policy: "eligible", observed: "not-measured" },
    });
    expect(receipt.output).not.toBe(strict.output);
  });

  it("proves a clean temporary candidate and pins a moving base before executing steps", () => {
    const git = initializeGit();
    git(
      "-c",
      "user.name=Proof Test",
      "-c",
      "user.email=proof@example.invalid",
      "commit",
      "--allow-empty",
      "-qm",
      "candidate",
    );
    const originalBase = git("rev-parse", "base");
    const bases: (string | undefined)[] = [];
    const receipt = prove({
      git: undefined,
      base: "base",
      uniqueAttempt: true,
      spawn: (_file, _args, options) => {
        bases.push(options.env.CONTRACT_BASE);
        git("branch", "-f", "base", "HEAD");
        return { status: 0 };
      },
    });
    expect(receipt.result).toBe("passed");
    expect(receipt.codeSha).toBe(git("rev-parse", "HEAD"));
    expect(receipt.base).toEqual({ ref: "base", sha: originalBase });
    expect(new Set(bases)).toEqual(new Set([originalBase]));
    expect(git("rev-parse", "base")).not.toBe(originalBase);
  });

  it("refuses a candidate whose HEAD moves during execution", () => {
    const git = initializeGit();
    const receipt = prove({
      git: undefined,
      base: "base",
      uniqueAttempt: true,
      spawn: () => {
        git(
          "-c",
          "user.name=Proof Test",
          "-c",
          "user.email=proof@example.invalid",
          "commit",
          "--allow-empty",
          "-qm",
          "moved",
        );
        return { status: 0 };
      },
    });
    expect(receipt).toMatchObject({ result: "failed", failedStep: "checkout" });
  });

  it("summarizes real failing processes and timeouts without copying their private output", () => {
    initializeGit();
    const receipt = prove({
      git: undefined,
      base: "base",
      uniqueAttempt: true,
      spawn: undefined,
      steps: [
        {
          name: "check",
          command: ["node", "-e", "console.error('PRIVATE_XML_SECRET'); process.exit(2)"],
        },
      ],
    });
    expect(receipt).toMatchObject({ result: "failed", failedStep: "check" });
    expect(receipt.commands[0]?.exitCode).toBe(2);
    const summary = readFileSync(join(root, receipt.output, "summary.md"), "utf8");
    expect(summary).toContain("[log](check.txt)");
    expect(summary).not.toContain("PRIVATE_XML_SECRET");
    const timeout = prove({
      git: undefined,
      base: "base",
      uniqueAttempt: true,
      spawn: undefined,
      steps: [
        { name: "timeout", command: ["node", "-e", "setTimeout(() => {}, 30000)"], timeoutMs: 50 },
      ],
    });
    expect(timeout).toMatchObject({ result: "failed", failedStep: "timeout", lockRetained: true });
    expect(existsSync(join(root, ".ci-results/validation.lock"))).toBe(true);
    expect(() => prove()).toThrow(/Validação indisponível/);
  });
});

// CLI real em checkout descartável; apenas o Vitest interno é substituído por
// um processo que produz um relatório sintético, sem disparar a suíte inteira.
function prepareCi() {
  for (const file of [
    "scripts/ci/ci.mjs",
    "scripts/lib/ci.mjs",
    "scripts/lib/repo-root.mjs",
    "scripts/lib/repository.mjs",
    "scripts/lib/test-projects.mjs",
    "scripts/lib/subprocess-environment.mjs",
    "scripts/lib/validation-lock.mjs",
    "scripts/lib/worktree/process-identity.mjs",
    "scripts/lib/worktree/posix-process-state.mjs",
    "scripts/lib/worktree/exec.mjs",
    "scripts/lib/worktree/paths.mjs",
  ]) {
    const target = join(root, file);
    mkdirSync(join(target, ".."), { recursive: true });
    copyFileSync(new URL(file, repoUrl), target);
  }
  mkdirSync(join(root, "node_modules/vite-plus/bin"), { recursive: true });
  writeFileSync(
    join(root, "node_modules/vite-plus/bin/vp"),
    `const fs = require('node:fs');
     const file = process.argv.find(arg => arg.startsWith('--outputFile.json=')).split('=')[1];
     fs.writeFileSync(file, JSON.stringify({ success: true, testResults: [] }));`,
  );
  initializeGit();
  mkdirSync(join(root, ".ci-results"), { recursive: true });
  writeFileSync(join(root, ".ci-results/revision.json"), JSON.stringify({ checkedSha: HEAD }));
  writeFileSync(join(root, ".ci-results/tests.json"), "sentinel");
  const preload = join(root, "pause-write.mjs");
  writeFileSync(
    preload,
    `import fs from 'node:fs';
     import { basename, join } from 'node:path';
     import { syncBuiltinESMExports } from 'node:module';
     const write = fs.writeFileSync;
     fs.writeFileSync = (file, ...args) => {
       const name = basename(String(file));
       if (process.env.PAUSE_CI_WRITE && ['revision.json', 'tests.json'].includes(name)) {
         // Rename, so the test never sees the marker before its content.
         const ready = join(process.cwd(), name + '.ready');
         write(ready + '.tmp', fs.readFileSync(join(process.cwd(), '.ci-results/validation.lock/owner.json')));
         fs.renameSync(ready + '.tmp', ready);
         const deadline = Date.now() + 20000;
         while (!fs.existsSync(join(process.cwd(), name + '.allow'))) {
           if (Date.now() > deadline) throw new Error('Timed out waiting for test');
           Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
         }
       }
       return write(file, ...args);
     };
     syncBuiltinESMExports();`,
  );
  return ["--import", pathToFileURL(preload).href, join(root, "scripts/ci/ci.mjs")];
}

function rawCi(command: string, env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [join(root, "scripts/ci/ci.mjs"), command], {
    cwd: root,
    env: { ...subprocessEnvironment(process.env), ...env },
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
  });
}

describe("shared CI writers", () => {
  it("rejects forged, released and replaced tokens before touching either report", () => {
    prepareCi();
    const previous = acquireValidationLock(root);
    const stale = previous.token;
    previous();
    const check = (token: string) => {
      const result = rawCi("identity-test", { [VALIDATION_LOCK_TOKEN]: token });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("Token de validação inválido");
      expect(JSON.parse(readFileSync(join(root, ".ci-results/revision.json"), "utf8"))).toEqual({
        checkedSha: HEAD,
      });
      expect(readFileSync(join(root, ".ci-results/tests.json"), "utf8")).toBe("sentinel");
    };
    check(stale);
    const release = acquireValidationLock(root);
    try {
      check("forged");
      const ownerFile = join(root, ".ci-results/validation.lock/owner.json");
      const owner = JSON.parse(readFileSync(ownerFile, "utf8"));
      writeFileSync(ownerFile, JSON.stringify({ ...owner, pid: 99999999 }));
      check(release.token);
    } finally {
      release();
    }
  }, 30000);
});

describe("checkout exclusion", () => {
  it("refuses concurrency before creating an attempt or modifying shared artifacts", () => {
    const release = acquireValidationLock(root);
    writeFileSync(join(root, ".ci-results/tests.json"), "sentinel");
    try {
      expect(() => local()).toThrow(/Validação indisponível/);
      expect(existsSync(join(root, "out"))).toBe(false);
      expect(readFileSync(join(root, ".ci-results/tests.json"), "utf8")).toBe("sentinel");
    } finally {
      release();
    }
    expect(local().result).toBe("passed");
  });
});
