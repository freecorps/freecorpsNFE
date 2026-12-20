import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { deployKeyFor, gateConfig, hasUnsafeText, verifiedRun } from "../lib/issuance-gate.mjs";
import { NFSE_WORKFLOWS } from "../lib/nfse-fiscal.mjs";
import { hasUnsafeText as convexUnsafeText } from "../../platform/convex/lib/issuanceGate";
import { repoUrl } from "../lib/repo-root.mjs";

/**
 * Run checks shared by the Freecorps workflows over the site's fiscal features (ADR 0013 and ADR
 * 0007). Everything here is synthetic: no GitHub API, no Convex, no tax authority.
 */
const read = (path: string) => readFileSync(new URL(`${path}`, repoUrl), "utf8");
const config = { version: 1, authorizedActors: ["ana-freecorps", "bruno"] };
const code = (run: () => unknown) => {
  try {
    run();
    return "OK";
  } catch (error) {
    return (error as { code?: string }).code ?? "THROWN";
  }
};

describe("entradas e chave", () => {
  it("recusa caracteres inseguros como a validação do Convex", () => {
    for (const text of [
      "ok texto",
      "tab\tno meio",
      "bidi ⁦ aqui",
      "c1 \u0085",
      "del \u007f",
      "árvore ç",
    ])
      expect(hasUnsafeText(text), text).toBe(convexUnsafeText(text));
  });

  it("a chave de deploy precisa ser a do deployment do plano", () => {
    expect(deployKeyFor("prod:brave-otter-123|abc", "brave-otter-123")).toBe(
      "prod:brave-otter-123|abc",
    );
    for (const key of [
      "prod:elated-possum-295|abc",
      "dev:brave-otter-123|abc",
      "prod:brave-otter-123|",
      "",
      undefined,
    ])
      expect(code(() => deployKeyFor(key, "brave-otter-123"))).toBe("DEPLOY_KEY_MISMATCH");
  });

  it("a lista de pessoas autorizadas é de logins válidos e sem repetição", () => {
    expect(
      gateConfig(JSON.parse(read("deploy/issuance-gate.json"))).authorizedActors.length,
    ).toBeGreaterThan(0);
    for (const bad of [
      { version: 1, authorizedActors: [] },
      { version: 1, authorizedActors: ["-ruim"] },
      { version: 1, authorizedActors: ["ana", "ANA"] },
      { version: 2, authorizedActors: ["ana"] },
    ])
      expect(code(() => gateConfig(bad))).toBe("GATE_CONFIG_INVALID");
  });
});

describe("run lido da API do GitHub", () => {
  type Action = keyof typeof NFSE_WORKFLOWS;
  const envFor = (action: Action) => ({
    GITHUB_REPOSITORY: "freecorps/freecorpsNFE",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_WORKFLOW_REF: `freecorps/freecorpsNFE/${NFSE_WORKFLOWS[action].file}@refs/heads/main`,
    GITHUB_RUN_ID: "4242",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_SHA: "a".repeat(40),
  });
  const runFor = (action: Action, overrides: Record<string, unknown> = {}) => ({
    id: 4242,
    run_attempt: 1,
    event: "workflow_dispatch",
    head_branch: "main",
    head_sha: "a".repeat(40),
    path: NFSE_WORKFLOWS[action].file,
    status: "in_progress",
    repository: { full_name: "freecorps/freecorpsNFE" },
    actor: { login: "ana-freecorps" },
    triggering_actor: { login: "ana-freecorps" },
    ...overrides,
  });
  const verify = (
    action: Action,
    overrides: Record<string, unknown> = {},
    env: Record<string, string | undefined> = {},
  ) =>
    verifiedRun({
      action,
      env: { ...envFor(action), ...env },
      run: runFor(action, overrides),
      config,
      workflows: NFSE_WORKFLOWS,
    });

  it("o run precisa ser este workflow, na main, por dispatch, em andamento", () => {
    expect(verify("emergency_withdraw")).toEqual({
      operator: "ana-freecorps",
      runId: "4242",
      runAttempt: 1,
    });
    for (const overrides of [
      { id: 4243 },
      { run_attempt: 2 },
      { event: "push" },
      { head_branch: "feature" },
      { head_sha: "b".repeat(40) },
      { path: ".github/workflows/capture-fiscal.yml" },
      { status: "completed" },
      { repository: { full_name: "external/fork" } },
      { triggering_actor: { login: "-ruim" } },
      { actor: null },
    ])
      expect(
        code(() => verify("emergency_withdraw", overrides)),
        JSON.stringify(overrides),
      ).toBe("RUN_INVALID");
    for (const env of [
      { GITHUB_REF: "refs/heads/feature" },
      { GITHUB_EVENT_NAME: "pull_request" },
      { GITHUB_REPOSITORY: "external/fork" },
      { GITHUB_RUN_ID: "0" },
      // The capture's workflow can never run an NFS-e operation.
      {
        GITHUB_WORKFLOW_REF:
          "freecorps/freecorpsNFE/.github/workflows/capture-fiscal.yml@refs/heads/main",
      },
    ])
      expect(
        code(() => verify("emergency_withdraw", {}, env)),
        JSON.stringify(env),
      ).toBe("RUN_INVALID");
  });

  it("uma ação fora do mapa do workflow é recusada, sem cair num mapa padrão", () => {
    expect(
      code(() =>
        verifiedRun({
          action: "enable",
          env: envFor("probe"),
          run: runFor("probe"),
          config,
          workflows: NFSE_WORKFLOWS,
        }),
      ),
    ).toBe("ACTION_INVALID");
    expect(
      code(() =>
        verifiedRun({
          action: "toString",
          env: envFor("probe"),
          run: runFor("probe"),
          config,
          workflows: NFSE_WORKFLOWS,
        }),
      ),
    ).toBe("ACTION_INVALID");
  });

  // The allowlist check does not depend on the operation: one representative is enough.
  it.each(["emergency_withdraw"])("%s: só quem está em authorizedActors, sem aprovação", (name) => {
    const action = name as Action;
    const run = (login: string, actor = login) =>
      verify(action, { triggering_actor: { login }, actor: { login: actor } });
    expect(run("bruno")).toEqual({ operator: "bruno", runId: "4242", runAttempt: 1 });
    expect(run("Bruno", "ana-freecorps")).toEqual({
      operator: "Bruno",
      actor: "ana-freecorps",
      runId: "4242",
      runAttempt: 1,
    });
    expect(code(() => run("intruso"))).toBe("ACTOR_NOT_AUTHORIZED");
    expect(code(() => run("bruno", "intruso"))).toBe("ACTOR_NOT_AUTHORIZED");
  });
});

describe("CODEOWNERS", () => {
  it("cobre workflows, planos e o código do gate, só com o dono do projeto", () => {
    const rules = read(".github/CODEOWNERS")
      .split("\n")
      .filter((line) => line.trim() && !line.startsWith("#"))
      .map((line) => line.trim().split(/\s+/));
    const owners = new Set(rules.flatMap(([, ...names]) => names));
    // The project owner only, by his decision of 26/10/2026 (ADR 0007, #424).
    expect([...owners].sort((a, b) => a.localeCompare(b))).toEqual(["@wolf-stievano"]);
    const paths = rules.map(([path]) => path);
    for (const path of [
      "/.github/workflows/",
      "/.github/CODEOWNERS",
      "/deploy/",
      "/scripts/deploy/nfse-fiscal.mjs",
      "/scripts/lib/nfse-fiscal.mjs",
      "/scripts/lib/issuance-gate.mjs",
      "/platform/convex/issuance.ts",
      "/platform/convex/lib/issuanceGate.ts",
      "/platform/convex/issuanceFiscal.ts",
      "/platform/convex/lib/issuanceRelease.ts",
    ])
      expect(paths, path).toContain(path);
    for (const [, ...names] of rules) expect(names).toEqual(["@wolf-stievano"]);
  });
});
