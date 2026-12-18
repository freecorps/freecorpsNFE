import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { hashApiKey } from "./lib/apiKeyCrypto";
import {
  KEEP_MS,
  WINDOW_MS,
  distributionResult,
  httpResult,
  stateOf,
  transportFailure,
} from "./lib/authorityHealth";
import { countedCall, recordAuthorityCall } from "./lib/authorityRecord";
import { platformTest, type PlatformTest } from "../../tests/helpers/platform";

/**
 * #900: the public status page says whether Sefin Nacional and the DF-e distribution answer,
 * from the platform's own production calls, by company and without any customer data.
 */
const T0 = Date.UTC(2026, 11, 18, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5199",
    CONVEX_SITE_URL: "http://127.0.0.1:3257",
    BETTER_AUTH_SECRET: "synthetic-authority-test-only",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** One operation of a new synthetic company, in `environment`. */
async function operation(t: PlatformTest, environment: "sandbox" | "production") {
  const scope = await t.mutation(internal.testing.operationProof.prepare, {
    keyHash: await hashApiKey(`fnfe_${crypto.randomUUID().replaceAll("-", "").padEnd(43, "a")}`),
    suffix: crypto.randomUUID(),
  });
  return t.run((ctx) =>
    ctx.db.insert("operations", {
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      companyId: scope.companyId,
      environment,
      task: {
        name: "documents.cancel",
        workload: "issuance",
        scope: "documents:cancel",
        executor: "synthetic",
      },
      request: "{}",
      requestHash: "synthetic",
      projectEpoch: 0,
      grantEpoch: 0,
      state: "running",
      stage: "calling",
      generation: 1,
      fence: 1,
      attempts: 1,
      maxAttempts: 3,
      leaseUntil: T0,
      nextAttemptAt: 0,
      backoffMs: 1,
      jitterMs: 1,
      uncertain: false,
      createdAt: T0,
      updatedAt: T0,
    }),
  );
}

const record = (
  t: PlatformTest,
  operationId: Id<"operations">,
  result: "answered" | "failed",
  authority: "sefin-nacional" | "nfe-distribuicao" = "sefin-nacional",
) => t.mutation(internal.authorityHealth.record, { operationId, authority, result });

const page = async (t: PlatformTest) => {
  const response = await t.fetch("/status/authorities");
  expect(response.headers.get("cache-control")).toBe("no-store");
  return ((await response.json()) as { authorities: Record<string, string> }).authorities;
};
const rows = (t: PlatformTest) => t.run((ctx) => ctx.db.query("authorityCalls").collect());

describe("classificação de uma chamada", () => {
  it("conta como falha só o que diz que o autorizador não respondeu", () => {
    expect(transportFailure(new Error("CERTIFICATE_TIMEOUT"))).toBe("failed");
    expect(transportFailure(new Error("CERTIFICATE_NETWORK_ERROR"))).toBe("failed");
    // Recusas da própria plataforma nada dizem do autorizador.
    for (const code of ["HOST_DENIED", "REDIRECT_DENIED", "RESPONSE_LIMIT", "CERTIFICATE_CHANGED"])
      expect(transportFailure(new Error(code))).toBeNull();
    expect(transportFailure("CERTIFICATE_TIMEOUT")).toBeNull();
    expect(httpResult(200)).toBe("answered");
    expect(httpResult(400)).toBe("answered");
    expect(httpResult(503)).toBe("failed");
    expect(distributionResult("138")).toBe("answered");
    expect(distributionResult("137")).toBe("answered");
    expect(distributionResult("108")).toBe("failed");
    expect(distributionResult("109")).toBe("failed");
  });

  it("exige duas empresas e decide por empresa, não por chamada", () => {
    const ok = (source: string, answered = 1) => ({ source, answered, failed: 0 });
    const bad = (source: string, failed = 1) => ({ source, answered: 0, failed });
    expect(stateOf([])).toBe("sem-dados");
    // Uma empresa só, com mil falhas, não fala pelo autorizador.
    expect(stateOf([bad("a", 1_000)])).toBe("sem-dados");
    expect(stateOf([ok("a"), ok("b")])).toBe("operando");
    // Uma empresa com A1 recusado entre várias que respondem não marca instabilidade.
    expect(stateOf([bad("a", 50), ok("b"), ok("c")])).toBe("operando");
    expect(stateOf([bad("a"), bad("b")])).toBe("instavel");
    expect(stateOf([bad("a"), bad("b"), ok("c"), ok("d")])).toBe("instavel");
    expect(stateOf([bad("a"), bad("b"), ok("c"), ok("d"), ok("e")])).toBe("operando");
    // As somas de baldes diferentes da mesma empresa se juntam antes da decisão.
    expect(stateOf([bad("a"), ok("a", 2), bad("b"), ok("b", 2)])).toBe("operando");
  });
});

describe("registro e leitura", () => {
  it("conta produção por empresa e ignora o sandbox", async () => {
    const t = platformTest();
    const first = await operation(t, "production");
    const second = await operation(t, "production");
    const sandbox = await operation(t, "sandbox");
    expect(await page(t)).toEqual({
      "sefin-nacional": "sem-dados",
      "nfe-distribuicao": "sem-dados",
    });

    for (let i = 0; i < 3; i += 1) await record(t, sandbox, "failed");
    await record(t, first, "answered");
    await record(t, first, "answered");
    // Duas chamadas da mesma empresa ainda são uma fonte só.
    expect(await page(t)).toMatchObject({ "sefin-nacional": "sem-dados" });
    await record(t, second, "answered");
    expect(await page(t)).toEqual({
      "sefin-nacional": "operando",
      "nfe-distribuicao": "sem-dados",
    });

    const stored = await rows(t);
    expect(stored).toHaveLength(2);
    expect(stored.map((row) => row.answered).sort((x, y) => x - y)).toEqual([1, 2]);
    // A linha não guarda id, CNPJ nem nome: só um resumo opaco da empresa.
    for (const row of stored) {
      expect(Object.keys(row).sort()).toEqual(
        ["_creationTime", "_id", "answered", "authority", "bucket", "failed", "source"].sort(),
      );
      expect(row.source).toMatch(/^[0-9a-f]{16}$/);
    }
  });

  it("fica instável quando duas empresas falham e volta quando a janela passa", async () => {
    const t = platformTest();
    const a = await operation(t, "production");
    const b = await operation(t, "production");
    await record(t, a, "failed", "nfe-distribuicao");
    await record(t, b, "failed", "nfe-distribuicao");
    expect(await page(t)).toMatchObject({ "nfe-distribuicao": "instavel" });

    vi.setSystemTime(T0 + WINDOW_MS + 5 * 60_000);
    expect(await page(t)).toMatchObject({ "nfe-distribuicao": "sem-dados" });
    await record(t, a, "answered", "nfe-distribuicao");
    await record(t, b, "answered", "nfe-distribuicao");
    expect(await page(t)).toMatchObject({ "nfe-distribuicao": "operando" });
  });

  it("apaga as somas de mais de um dia quando grava uma nova", async () => {
    const t = platformTest();
    const a = await operation(t, "production");
    await record(t, a, "answered");
    await record(t, a, "answered", "nfe-distribuicao");
    vi.setSystemTime(T0 + KEEP_MS + 5 * 60_000);
    await record(t, a, "failed");
    const left = await rows(t);
    // A soma antiga da Sefin saiu; a da distribuição espera uma gravação da distribuição.
    expect(left.map((row) => [row.authority, row.failed])).toEqual(
      expect.arrayContaining([
        ["sefin-nacional", 1],
        ["nfe-distribuicao", 0],
      ]),
    );
    expect(left).toHaveLength(2);
  });

  it("perder o registro não muda a operação", async () => {
    const failing = {
      runMutation: () => Promise.reject(new Error("persistence unreachable")),
    } as unknown as Parameters<typeof recordAuthorityCall>[0];
    await expect(
      recordAuthorityCall(failing, "x" as Id<"operations">, "sefin-nacional", "failed"),
    ).resolves.toBeUndefined();
    const calls: unknown[] = [];
    const counting = {
      runMutation: (...args: unknown[]) => Promise.resolve(void calls.push(args)),
    } as unknown as Parameters<typeof recordAuthorityCall>[0];
    // Uma chamada sem sinal sobre o autorizador não grava nada.
    await recordAuthorityCall(counting, "x" as Id<"operations">, "sefin-nacional", null);
    expect(calls).toHaveLength(0);
  });

  it("a chamada da Sefin conta a resposta e o erro e os devolve intactos", async () => {
    const t = platformTest();
    const a = await operation(t, "production");
    const ctx = { runMutation: t.mutation } as Parameters<typeof countedCall>[0];
    const answer = { status: 502, body: "x" };
    expect(await countedCall(ctx, a, "sefin-nacional", () => Promise.resolve(answer))).toBe(answer);
    const timeout = new Error("CERTIFICATE_TIMEOUT");
    await expect(countedCall(ctx, a, "sefin-nacional", () => Promise.reject(timeout))).rejects.toBe(
      timeout,
    );
    await countedCall(ctx, a, "sefin-nacional", () =>
      Promise.reject(new Error("HOST_DENIED")),
    ).catch(() => null);
    await countedCall(ctx, a, "sefin-nacional", () => Promise.resolve({ status: 400 }));
    expect((await rows(t)).map((row) => [row.answered, row.failed])).toEqual([[1, 2]]);
    // Com o registro fora do ar, a resposta chega igual.
    const down = {
      runMutation: () => Promise.reject(new Error("persistence unreachable")),
    } as unknown as Parameters<typeof countedCall>[0];
    expect(await countedCall(down, a, "sefin-nacional", () => Promise.resolve(answer))).toBe(
      answer,
    );
  });
});
