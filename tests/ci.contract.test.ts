import { expect, it } from "vite-plus/test";
import {
  approvedTests,
  collectTests,
  publicationSha,
  revision,
  testEnvironment,
} from "../scripts/lib/ci.mjs";
import { testProjects } from "../scripts/lib/test-projects.mjs";

const head = "a".repeat(40);
const checked = "b".repeat(40);
it("only issues a publication SHA for a manual validation run of main", () => {
  const env = {
    GITHUB_SHA: checked,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_REPOSITORY: "freecorps/freecorpsNFE",
    GITHUB_WORKFLOW_REF:
      "freecorps/freecorpsNFE/.github/workflows/deploy-validation.yml@refs/heads/main",
  };
  expect(publicationSha(env, checked)).toBe(checked);
  for (const overrides of [
    { GITHUB_EVENT_NAME: "pull_request" },
    // The production push on main calls the same CI and must not get a SHA.
    {
      GITHUB_EVENT_NAME: "push",
      GITHUB_WORKFLOW_REF: "freecorps/freecorpsNFE/.github/workflows/deploy.yml@refs/heads/main",
    },
    { GITHUB_REF: "refs/heads/feat/fiscal-platform-v1" },
    { GITHUB_REPOSITORY: "external/fork" },
  ])
    expect(publicationSha({ ...env, ...overrides }, checked)).toBe("");
  expect(() => publicationSha(env, head)).toThrow();
  expect(() => publicationSha(env, "")).toThrow();
});
it("does not carry provider credentials into the test subprocess", () => {
  expect(
    testEnvironment({
      PATH: "bin",
      CONVEX_DEPLOY_KEY: "private",
      BETTER_AUTH_SECRET: "private",
      GH_TOKEN: "private",
      VITE_CONVEX_URL: "shared",
      FNFE_CERT_MASTER_KEY: "private",
      ACTIONS_RUNTIME_TOKEN: "private",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "private",
      CUSTOM_RUNNER_CREDENTIAL: "private",
      npm_config_registry: "private",
      CF_API_TOKEN: "private",
      NODE_OPTIONS: "--require=private",
    }),
  ).toEqual({ PATH: "bin" });
});

const areas = testProjects.map(({ name }) => name);
const passing = (area: string, files = 2) => ({
  schemaVersion: 1,
  area,
  result: "passed",
  files,
  passed: 3,
  failed: 0,
  pending: 0,
  ranOn: { sha: head, runId: "1" },
});
const everyArea = (files = 2): Record<string, ReturnType<typeof passing>> =>
  Object.fromEntries(areas.map((area) => [area, passing(area, files)]));
const expected = (files = 2) => Object.fromEntries(areas.map((area) => [area, files]));
it("approves the checkout only with a passing receipt for every area under its revision", () => {
  const metadata = revision({}, {}, checked);
  const report = collectTests(metadata, everyArea(), expected());
  expect(report.result).toBe("passed");
  expect(Object.keys(report.areas)).toEqual(areas);
  expect(approvedTests(metadata, report)).toBe(true);
  // Another checkout's tests.json does not approve this one.
  expect(approvedTests(revision({}, {}, head), report)).toBe(false);
  for (const area of areas) {
    const missing = everyArea();
    delete missing[area];
    const failed = { ...everyArea(), [area]: { ...passing(area), result: "failed", failed: 1 } };
    const fewer = { ...everyArea(), [area]: passing(area, 1) };
    const other = { ...everyArea(), [area]: passing(areas.find((name) => name !== area)!) };
    for (const receipts of [missing, failed, fewer, other]) {
      const collected = collectTests(metadata, receipts, expected());
      expect(collected.result, area).toBe("failed");
      expect(collected.areas[area]!.result).not.toBe("passed");
      expect(approvedTests(metadata, collected)).toBe(false);
    }
  }
});
