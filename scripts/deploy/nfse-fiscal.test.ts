import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";
import {
  NFSE_WORKFLOW,
  NFSE_WORKFLOWS,
  healthGate,
  nfseCall,
  nfseInputs,
  nfseDivergence,
  nfseSummary,
} from "../lib/nfse-fiscal.mjs";
import { CAPTURE_WORKFLOWS } from "../lib/capture-release.mjs";
import { repoRoot, repoUrl } from "../lib/repo-root.mjs";

/**
 * The Freecorps workflow over the real NFS-e issuance of the hosted site (ADR 0013): emergency
 * withdraw and unblock of one company, and the read-only probe and verification of a released
 * company's production. Everything here is synthetic: no GitHub API, no Convex, no tax authority.
 */
const read = (path: string) => readFileSync(new URL(`${path}`, repoUrl), "utf8");
const code = (run: () => unknown) => {
  try {
    run();
    return "OK";
  } catch (error) {
    return (error as { code?: string }).code ?? "THROWN";
  }
};
const env = {
  GATE_ORGANIZATION_ID: "k57abcdefghijklmnopqrstuvwxyz012",
  GATE_COMPANY: "j97abcdefghijklmnopqrstuvwxyz345",
  GATE_REASON: "Certificado da empresa vazado, retirada imediata",
};
const ISSUANCE = "m11abcdefghijklmnopqrstuvwxyz678";
const SITE = { status: "ok", appEnv: "installation", productEnv: "sandbox" };

describe("entradas", () => {
  it("valida ids e motivo, e a emissão só na verificação", () => {
    expect(nfseInputs(env, "emergency_withdraw")).toEqual({
      organizationId: env.GATE_ORGANIZATION_ID,
      companyId: env.GATE_COMPANY,
      reason: env.GATE_REASON,
    });
    expect(code(() => nfseInputs(env, "verify_issued"))).toBe("INPUT_INVALID");
    expect(nfseInputs({ ...env, GATE_ISSUANCE_ID: ISSUANCE }, "verify_issued")).toMatchObject({
      issuanceId: ISSUANCE,
    });
    for (const action of ["probe", "emergency_withdraw", "unblock"])
      expect(
        code(() => nfseInputs({ ...env, GATE_ISSUANCE_ID: ISSUANCE }, action)),
        action,
      ).toBe("INPUT_UNEXPECTED");
  });

  it("recusa CNPJ, ids ausentes ou inválidos e motivo fora da regra", () => {
    for (const change of [
      { GATE_COMPANY: "11222333000181" },
      { GATE_COMPANY: "11.222.333/0001-81" },
      { GATE_COMPANY: "$(curl evil)" },
      { GATE_ORGANIZATION_ID: "" },
      { GATE_REASON: "curto" },
      { GATE_REASON: "Motivo com controle ‮ invertido" },
      { GATE_REASON: "x".repeat(501) },
    ])
      expect(
        code(() => nfseInputs({ ...env, ...change }, "unblock")),
        JSON.stringify(change),
      ).toBe("INPUT_INVALID");
  });
});

describe("chamada ao Convex", () => {
  const inputs = {
    organizationId: env.GATE_ORGANIZATION_ID,
    companyId: env.GATE_COMPANY,
    reason: env.GATE_REASON,
  };
  const run = { operator: "ana-freecorps", runId: "4242", runAttempt: 1 };

  it("a retirada e o desbloqueio chamam a mutation interna com o tipo fixado aqui", () => {
    for (const kind of ["emergency_withdraw", "unblock"])
      expect(nfseCall(kind, inputs, run)).toEqual({
        type: "mutation",
        path: "issuanceFiscal:set",
        args: { ...inputs, kind, operator: "ana-freecorps", runId: "4242", runAttempt: 1 },
      });
    expect(nfseCall("unblock", inputs, { ...run, actor: "bruno" }).args).toMatchObject({
      actor: "bruno",
    });
  });

  it("as leituras chamam as actions do probe, sempre na produção", () => {
    expect(nfseCall("probe", inputs, run)).toEqual({
      type: "action",
      path: "issuanceProbe:verify",
      args: { ...inputs, operator: "ana-freecorps", environment: "producao" },
    });
    // The cursor and the pages stay at the code's defaults: no input widens the reads.
    expect(nfseCall("distribution", inputs, run)).toEqual({
      type: "action",
      path: "issuanceProbe:distribution",
      args: { ...inputs, operator: "ana-freecorps" },
    });
    expect(nfseCall("verify_issued", { ...inputs, issuanceId: ISSUANCE }, run)).toEqual({
      type: "action",
      path: "issuanceProbe:verifyIssued",
      args: { ...inputs, issuanceId: ISSUANCE, operator: "ana-freecorps" },
    });
  });

  it("a distribuição mostra NSU, tipos e hashes, só o fim da chave e nunca o XML", () => {
    const key = "35503082211222333000181000000000000726100000000007";
    const shown = nfseSummary("distribution", {
      openapi: {
        httpStatus: 200,
        sha256: "a".repeat(64),
        paths: [{ path: "/DFe/{NSU}", methods: ["GET"], parameters: ["path:NSU*"] }],
      },
      reads: [
        {
          purpose: "page",
          nsu: 0,
          lote: false,
          outcome: "documents",
          httpStatus: 200,
          documents: [
            {
              nsu: 1,
              accessKey: key,
              documentType: "NFSE",
              xmlSha256: "b".repeat(64),
              xml: "<NFSe/>",
              roles: ["toma"],
              issuedHere: false,
            },
          ],
        },
      ],
      inclusive: false,
      lastNsu: 1,
      ended: false,
    });
    const text = JSON.stringify(shown);
    expect(text).not.toContain(key);
    expect(text).not.toContain("<NFSe");
    expect(shown).toMatchObject({
      openapi: { paths: ["GET /DFe/{NSU} (path:NSU*)"] },
      reads: [
        {
          documents: [{ nsu: 1, keySuffix: "000007", roles: ["toma"], issuedHere: false }],
        },
      ],
      inclusive: false,
      lastNsu: 1,
      ended: false,
      repeatMatches: null,
    });
  });

  it("o log mostra desfechos, nunca a chave de acesso nem corpos", () => {
    const shown = nfseSummary("verify_issued", {
      accessKey: "35503082211222333000181000000000000726100000000007",
      dps: { outcome: "found", accessKey: "355" },
      nfse: { outcome: "found", dpsMatches: true },
      single: true,
    });
    expect(shown).toEqual({
      single: true,
      dps: "found",
      nfse: "found",
      events: {
        outcome: null,
        code: null,
        items: [],
        cancelled: null,
        siteCancelled: null,
        matches: null,
      },
    });
    expect(nfseDivergence("verify_issued", shown)).toBeNull();
    const cancelled = nfseSummary("verify_issued", {
      accessKey: "35503082211222333000181000000000000726100000000007",
      single: true,
      dps: { outcome: "found" },
      nfse: { outcome: "found" },
      events: {
        outcome: "found",
        code: null,
        diagnostic: null,
        items: [
          { type: "101101", sequence: 1, processedAt: "2026-12-08T14:05:00-03:00", xml: "<x/>" },
        ],
        cancelled: true,
        siteCancelled: true,
        matches: true,
      },
    });
    expect(cancelled.events).toEqual({
      outcome: "found",
      code: null,
      items: [{ type: "101101", sequence: 1, processedAt: "2026-12-08T14:05:00-03:00" }],
      cancelled: true,
      siteCancelled: true,
      matches: true,
    });
    expect(JSON.stringify(cancelled)).not.toContain("3550308");
    expect(nfseDivergence("verify_issued", cancelled)).toBeNull();
    expect(
      nfseDivergence("verify_issued", {
        events: { cancelled: false, siteCancelled: true, matches: false },
      }),
    ).toContain("a Sefin não tem o evento");
    expect(
      nfseDivergence("verify_issued", {
        events: { cancelled: true, siteCancelled: false, matches: false },
      }),
    ).toContain("o site não o registrou");
    expect(
      nfseDivergence("verify_issued", {
        events: { cancelled: null, siteCancelled: true, matches: false },
      }),
    ).toBeNull();
    expect(
      JSON.stringify(
        nfseSummary("probe", {
          consultations: [
            {
              target: "sefin",
              outcome: "not-found",
              code: null,
              httpStatus: 404,
              diagnostic: { keys: ["x"] },
            },
          ],
          adhesion: [{ source: "adn", httpStatus: 200, aderenteEmissorNacional: 1, code: null }],
        }),
      ),
    ).not.toContain("diagnostic");
    expect(
      nfseSummary("emergency_withdraw", {
        organizationId: "o",
        companyId: "c",
        production: false,
        blocked: true,
        version: 3,
        cnpj: "11222333000181",
      }),
    ).toEqual({
      organizationId: "o",
      companyId: "c",
      production: false,
      blocked: true,
      version: 3,
    });
  });
});

describe("health do site", () => {
  it("o site confirmado libera toda ação", () => {
    for (const action of Object.keys(NFSE_WORKFLOWS))
      expect(healthGate(action, { ...SITE, sha: "a" })).toEqual({ verified: true });
  });

  it("sem confirmação, só a retirada segue, com aviso", () => {
    for (const health of [
      null,
      { ...SITE, productEnv: "production" },
      { status: "misconfigured" },
    ]) {
      expect(healthGate("emergency_withdraw", health)).toMatchObject({ verified: false });
      for (const action of ["probe", "verify_issued", "unblock"])
        expect(
          code(() => healthGate(action, health)),
          action,
        ).toBe("DEPLOYMENT_NOT_SITE");
    }
  });
});

describe("executor", () => {
  // One operation is enough: the check runs before any action-specific branch.
  it("recusa entradas ausentes antes de ler qualquer segredo ou chamar a rede", () => {
    const result = spawnSync(
      process.execPath,
      ["scripts/deploy/nfse-fiscal.mjs", "emergency_withdraw"],
      {
        cwd: repoRoot,
        // Without GH_TOKEN or a deploy key: reaching the network would fail differently.
        env: { PATH: process.env.PATH ?? "", SYSTEMROOT: process.env.SYSTEMROOT ?? "" },
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^INPUT_INVALID: organization_id/m);
  });
});

type Step = {
  uses?: string;
  run?: string;
  name?: string;
  env?: Record<string, string>;
};
type Job = {
  if?: string;
  environment?: string;
  permissions?: Record<string, string>;
  "runs-on"?: string;
  needs?: unknown;
  steps: Step[];
};
type Input = { required?: boolean; type?: string; default?: string; options?: string[] };
const expression = (value: unknown) =>
  String(value)
    .replace(/^\$\{\{([\s\S]*)\}\}$/, "$1")
    .replace(/\s+/g, "");

describe("workflow", () => {
  const workflow = parse(read(NFSE_WORKFLOW)) as {
    on: { workflow_dispatch: { inputs: Record<string, Input> } };
    permissions: Record<string, string>;
    concurrency: { group: string; "cancel-in-progress": boolean };
    jobs: Record<string, Job>;
  };
  const jobs = Object.values(workflow.jobs);
  const job = jobs[0]!;
  const runner = job.steps.find((step) => step.run?.startsWith("node scripts/"))!;

  it("só dispatch na main, um job com o environment do site, entradas por env", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(jobs).toHaveLength(1);
    expect(expression(job.if)).toBe("github.ref=='refs/heads/main'");
    expect(job.permissions).toEqual({ contents: "read", actions: "read" });
    // The site's key environment, the capture's, for every operation.
    expect(job.environment).toBe(CAPTURE_WORKFLOWS.emergency_withdraw.environment);
    for (const each of Object.values(NFSE_WORKFLOWS))
      expect(each.environment).toBe(job.environment);
    for (const step of job.steps) {
      if (step.uses) expect(step.uses).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
      if (step.run) expect(step.run).not.toContain("${{");
    }
    expect(job.steps.filter((step) => step.run?.startsWith("node scripts/"))).toHaveLength(1);
    expect(runner.run!.trim()).toBe('node scripts/deploy/nfse-fiscal.mjs "$NFSE_OPERATION"');
    expect(expression(runner.env!.NFSE_OPERATION)).toBe("inputs.operation");
    expect(expression(runner.env!.CONVEX_DEPLOY_KEY)).toBe("secrets.FNFE_SITE_DEPLOY_KEY");
  });

  it("as entradas do workflow são as que o runner lê", () => {
    const inputs = workflow.on.workflow_dispatch.inputs;
    expect(Object.keys(inputs).sort()).toEqual(
      ["company", "issuance_id", "operation", "organization_id", "reason"].sort(),
    );
    expect(inputs.issuance_id).toMatchObject({ required: false, type: "string" });
    // Every operation the runner knows is offered, the read-only probe first, and no other.
    expect(inputs.operation!.options).toEqual(Object.keys(NFSE_WORKFLOWS));
    expect(inputs.operation!.default).toBe("probe");
    expect(
      Object.fromEntries(
        Object.entries(runner.env!)
          .filter(([name]) => name.startsWith("GATE_"))
          .map(([name, value]) => [name, expression(value)]),
      ),
    ).toEqual({
      GATE_ORGANIZATION_ID: "inputs.organization_id",
      GATE_COMPANY: "inputs.company",
      GATE_ISSUANCE_ID: "inputs.issuance_id",
      GATE_REASON: "inputs.reason",
    });
  });

  it("roda num runner do GitHub, sem depender de download, numa fila por operação", () => {
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job.needs).toBeUndefined();
    expect(job.steps.map((step) => step.uses?.split("@")[0]).filter(Boolean)).toEqual([
      "actions/checkout",
      "actions/upload-artifact",
    ]);
    expect(job.steps.some((step) => step.run?.includes("process.versions.node"))).toBe(true);
    expect(workflow.concurrency.group.replace(/\s+/g, "")).toBe(
      "nfse-fiscal-${{inputs.operation}}",
    );
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
  });

  it("nenhum outro workflow chama a liberação da emissão nem usa a chave do segundo alvo", () => {
    const directory = new URL(".github/workflows/", repoUrl);
    const own = NFSE_WORKFLOW.split("/").at(-1);
    for (const name of readdirSync(directory).filter((n) => /\.ya?ml$/.test(n))) {
      const text = readFileSync(new URL(name, directory), "utf8");
      // The fiscal production deployment was retired (ADR 0013): its key is gone everywhere.
      expect(text, name).not.toContain("FNFE_ISSUANCE_DEPLOY_KEY");
      expect(text, name).not.toContain("setProductionGate");
      expect(text, name).not.toContain("issuance-gate.mjs");
      if (name === own) continue;
      expect(text, name).not.toContain("nfse-fiscal.mjs");
      expect(text, name).not.toContain("issuanceFiscal");
    }
    // The company releases in the console: no workflow releases the issuance.
    for (const gone of [
      "nfse-gate-enable.yml",
      "nfse-gate-emergency.yml",
      "nfse-production-probe.yml",
      "deploy-issuance-production.yml",
    ])
      expect(() => read(`.github/workflows/${gone}`), gone).toThrow();
  });
});
