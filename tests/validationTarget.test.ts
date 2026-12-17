import { afterEach, expect, it, vi } from "vite-plus/test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  requireIntegrationWriter,
  validateTarget,
  validationChildEnv,
  validationTarget,
} from "../scripts/lib/validation.mjs";

const key = "dev:modest-seal-118|synthetic-test-key";
afterEach(() => vi.restoreAllMocks());

it("rejects the wrong credential in the real deploy command before network I/O", () => {
  const script = fileURLToPath(new URL("../scripts/validation/validation.mjs", import.meta.url));
  const credential = "prod:elated-possum-295|never-a-real-key";
  const child = spawnSync(process.execPath, [script, "deploy", "--bootstrap"], {
    env: { ...process.env, VALIDATION_CONVEX_DEPLOY_KEY: credential },
    encoding: "utf8",
    timeout: 10_000,
  });
  expect(child.status).toBe(1);
  expect(child.stderr).toContain("A deployment-scoped dev key for validation is required");
  expect(child.stdout).not.toContain("target:");
  expect(child.stderr).not.toContain(credential);
});

it.each([{ CONVEX_DEPLOY_KEY: "prod:elated-possum-295|synthetic" }])(
  "rejects conflicting deployment inputs: %j",
  (overrides) => {
    expect(() => validateTarget({ VALIDATION_CONVEX_DEPLOY_KEY: key, ...overrides })).toThrow();
  },
);

it("does not trust a manifest changed to production or a temporary preview", () => {
  for (const change of [
    { deploymentName: "elated-possum-295" },
    { deploymentType: "prod" },
    { expiresAt: 1 },
  ]) {
    expect(() =>
      validateTarget({ VALIDATION_CONVEX_DEPLOY_KEY: key }, { ...validationTarget, ...change }),
    ).toThrow();
  }
});

it("removes inherited selectors and provider credentials from the Convex child", () => {
  const env = validationChildEnv(
    {
      PATH: "bin",
      CONVEX_DEPLOYMENT: "prod:other",
      CONVEX_PROVISION_HOST: "https://other.example",
      CONVEX_AGENT_MODE: "anonymous",
      FNFE_CERT_MASTER_KEY: "synthetic",
      VITE_CONVEX_URL: "https://other.example",
      RESEND_API_KEY: "synthetic",
      MAIL_API_URL: "https://mail.development.invalid",
      MAIL_API_KEY: "synthetic",
      ACCOUNT_EMAIL_RECIPIENTS: "private",
      AUTH_PROXY_SECRET: "private",
      VALIDATION_CONVEX_DEPLOY_KEY: key,
    },
    key,
  );
  expect(env).toEqual({ PATH: "bin", CONVEX_DEPLOY_KEY: key });
});

it.each([{ branch: "feat/fiscal-platform-v1" }])(
  "refuses manifest changes that weaken the shared environment contract: %j",
  (change) => {
    expect(() =>
      validateTarget({ VALIDATION_CONVEX_DEPLOY_KEY: key }, { ...validationTarget, ...change }),
    ).toThrow("fixed branch or environment invariants");
  },
);

it("only permits the integration pipeline and an explicit local bootstrap to write", () => {
  const pipeline = {
    GITHUB_ACTIONS: "true",
    GITHUB_REF: "refs/heads/main",
    GITHUB_REPOSITORY: "freecorps/freecorpsNFE",
    GITHUB_EVENT_NAME: "workflow_dispatch",
  };
  expect(() => requireIntegrationWriter(pipeline, false)).not.toThrow();
  expect(() => requireIntegrationWriter(pipeline, true)).toThrow();
  expect(() => requireIntegrationWriter({}, true)).not.toThrow();
  for (const overrides of [
    { GITHUB_REF: "refs/heads/feat/fiscal-platform-v1" },
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_REPOSITORY: "fork/repo" },
  ]) {
    expect(() => requireIntegrationWriter({ ...pipeline, ...overrides }, false)).toThrow();
    expect(() => requireIntegrationWriter({ ...pipeline, ...overrides }, true)).toThrow();
  }
  expect(() => requireIntegrationWriter({}, false)).toThrow();
});
