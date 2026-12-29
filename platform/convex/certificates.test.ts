import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { randomBytes } from "node:crypto";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { syntheticCertificate } from "../../tests/helpers/certificates";
import { settle } from "../../tests/helpers/closure";
import { consoleProjectFor } from "../../tests/helpers/console";
import { certificateUsable } from "./lib/certificateAccess";
import { abandonBeforeEffect, executionAllowed } from "./lib/operationCore";
import { validatePendingCertificate } from "./certificateWorker";
import { REWRAPS_PER_MINUTE } from "./certificates";
import { MAX_PASSWORD_BYTES, MAX_PFX_BYTES } from "./lib/certificateValues";
import { loginAgain, platformTest, signedIn } from "../../tests/helpers/platform";
const ring = {
  active: "v1",
  keys: { v1: randomBytes(32).toString("hex"), v2: randomBytes(32).toString("hex") },
};
beforeEach(() => {
  vi.useFakeTimers();
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5197",
    CONVEX_SITE_URL: "http://127.0.0.1:3253",
    BETTER_AUTH_SECRET: "synthetic-certificate-test",
    FNFE_PLATFORM_CERT_KEYS: JSON.stringify(ring),
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
async function fixture(options?: Parameters<typeof syntheticCertificate>[0]) {
  const t = platformTest(),
    owner = await signedIn(t);
  const org = await owner.client.mutation(api.organizations.create, {
    name: "Certificados de teste",
    slug: `cert-${crypto.randomUUID()}`,
  });
  const company = await owner.client.mutation(api.companies.create, {
    organizationId: org.organizationId,
    cnpj: "00000000000191",
    name: "Empresa sintética",
    address: {
      street: "Rua teste",
      number: "1",
      complement: "",
      district: "Centro",
      city: "São Paulo",
      state: "SP",
      postalCode: "01000000",
    },
  });
  const scope = { organizationId: org.organizationId, companyId: company.companyId };
  const material = syntheticCertificate(options);
  const upload = async (password = material.password.toString()) =>
    owner.client.action(api.certificateWorker.upload, {
      ...scope,
      pfx: Uint8Array.from(material.pfx).buffer,
      password,
    });
  const list = () =>
    owner.client.query(api.certificates.list, {
      ...scope,
      contextKey: "proof",
      paginationOpts: { numItems: 20, cursor: null },
    });
  return { t, owner, scope, material, upload, list };
}
it("does not reject a valid PFX when persisting validation fails", async () => {
  const f = await fixture();
  const id = await f.upload();
  const cert = await f.t.run((ctx) => ctx.db.get("certificates", id));
  const runMutation = vi.fn().mockRejectedValue(new Error("commit unavailable"));
  await expect(
    validatePendingCertificate(
      {
        runQuery: vi.fn().mockResolvedValueOnce(cert).mockResolvedValueOnce("00000000000191"),
        runMutation,
      },
      { id },
    ),
  ).rejects.toThrow("commit unavailable");
  expect(runMutation).toHaveBeenCalledTimes(1);
  expect(runMutation.mock.calls[0]?.[1]).toMatchObject({
    id,
    metadata: { cnpj: "00000000000191" },
  });
  expect((await f.t.run((ctx) => ctx.db.get("certificates", id)))?.state).toBe("validating");
});
it("reports missing server key without persisting upload secrets", async () => {
  const f = await fixture();
  vi.stubEnv("FNFE_PLATFORM_CERT_KEYS", "");
  await expect(f.upload()).rejects.toThrow("CERTIFICATE_KEY_UNAVAILABLE");
  const certs = await f.t.run((ctx) => ctx.db.query("certificates").collect());
  expect(certs).toHaveLength(1);
  expect(certs[0]).toMatchObject({ state: "rejected", code: "CERTIFICATE_KEY_UNAVAILABLE" });
  expect(certs[0]?.envelope).toBeUndefined();
});
it("uploads encrypted material, validates asynchronously and exposes metadata only", async () => {
  const f = await fixture(),
    id = await f.upload();
  expect((await f.list()).page[0]?.state).toBe("validating");
  const encrypted = await f.t.query(internal.certificates.encrypted, { id });
  expect(encrypted?.envelope).toBeDefined();
  expect(Buffer.from(encrypted!.envelope!.pfx).includes(f.material.pfx)).toBe(false);
  await f.t.action(internal.certificateWorker.validate, { id });
  const page = (await f.list()).page;
  expect(page[0]).toMatchObject({
    state: "active",
    version: 1,
    metadata: { cnpj: "00000000000191" },
  });
  expect(JSON.stringify(page)).not.toMatch(/password|envelope|wrappedKey|pfx|privateKey/i);
  const scheduled = await f.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(JSON.stringify(scheduled)).not.toContain(f.material.password.toString());
  expect(JSON.stringify(scheduled)).not.toContain(f.material.pfx.toString("base64"));
});
it("rejects wrong password and retains the previous active certificate", async () => {
  const f = await fixture(),
    first = await f.upload();
  await f.t.action(internal.certificateWorker.validate, { id: first });
  const second = await f.upload("wrong");
  await f.t.action(internal.certificateWorker.validate, { id: second });
  expect((await f.list()).page.map((c) => c.state)).toEqual(["rejected", "active"]);
  expect(
    (await f.t.query(internal.certificates.encrypted, { id: second }))?.envelope,
  ).toBeUndefined();
});
it("isolates organizations and refuses viewer, removed member and anonymous writes", async () => {
  const f = await fixture(),
    stranger = await signedIn(f.t),
    id = await f.upload();
  const args = { ...f.scope, contextKey: "forged", paginationOpts: { numItems: 10, cursor: null } };
  await expect(stranger.client.query(api.certificates.list, args)).rejects.toThrow("ACCESS_DENIED");
  await expect(f.t.query(api.certificates.list, args)).rejects.toThrow("UNAUTHENTICATED");
  await expect(
    stranger.client.mutation(api.certificates.revoke, { ...f.scope, id }),
  ).rejects.toThrow("ACCESS_DENIED");
  const member = await f.t.run((ctx) =>
    ctx.db.insert("memberships", {
      organizationId: f.scope.organizationId,
      authUserId: stranger.user._id,
      name: "Viewer",
      email: stranger.user.email,
      role: "viewer",
      state: "active",
      version: 1,
      joinedAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  await expect(
    stranger.client.action(api.certificateWorker.upload, {
      ...f.scope,
      pfx: Uint8Array.from(f.material.pfx).buffer,
      password: "nope",
    }),
  ).rejects.toThrow("ACCESS_DENIED");
  await f.t.run((ctx) => ctx.db.patch("memberships", member, { role: "admin", state: "removed" }));
  await expect(stranger.client.query(api.certificates.list, args)).rejects.toThrow("ACCESS_DENIED");
});
it("enviar A1 pede login recente e não reserva nada sem ele", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  try {
    const f = await fixture();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await expect(f.upload()).rejects.toThrow("RECENT_LOGIN_REQUIRED");
    expect((await f.list()).page).toHaveLength(0);
    const again = await loginAgain(f.t, f.owner.user._id);
    await again.action(api.certificateWorker.upload, {
      ...f.scope,
      pfx: Uint8Array.from(f.material.pfx).buffer,
      password: f.material.password.toString(),
    });
    expect((await f.list()).page.map((cert) => cert.state)).toEqual(["validating"]);
  } finally {
    vi.useRealTimers();
  }
});

it("revoked upload permission cannot activate an already queued validation", async () => {
  const f = await fixture(),
    id = await f.upload();
  const cert = (await f.t.query(internal.certificates.encrypted, { id }))!;
  await f.t.run((ctx) =>
    ctx.db.patch("memberships", cert.membershipId, { state: "removed", version: 2 }),
  );
  await f.t.action(internal.certificateWorker.validate, { id });
  expect(await f.t.query(internal.certificates.encrypted, { id })).toMatchObject({
    state: "rejected",
    code: "ACCESS_REVOKED",
  });
});
it("out-of-order validation cannot replace a newer certificate", async () => {
  const f = await fixture(),
    first = await f.upload(),
    second = await f.upload();
  await f.t.action(internal.certificateWorker.validate, { id: second });
  await f.t.action(internal.certificateWorker.validate, { id: first });
  expect((await f.list()).page.map((c) => c.state)).toEqual(["active", "rejected"]);
});
it("rotation, revocation and expiration invalidate pinned work independently of the expiry job", async () => {
  const f = await fixture(),
    first = await f.upload();
  await f.t.action(internal.certificateWorker.validate, { id: first });
  const usable = (id: typeof first, version: number, now = Date.now()) =>
    f.t.run((ctx) => certificateUsable(ctx, f.scope, { id, version }, now));
  expect(await usable(first, 1)).toBe(true);
  const second = await f.upload();
  await f.t.action(internal.certificateWorker.validate, { id: second });
  expect(await usable(first, 1)).toBe(false);
  expect(await usable(second, 2)).toBe(true);
  const cert = (await f.t.query(internal.certificates.encrypted, { id: second }))!;
  // Expiration at the deadline, asked without moving the clock: time only goes forward.
  expect(await usable(second, 2, cert.metadata!.notAfter)).toBe(false);
  expect(await usable(second, 2)).toBe(true);
  await f.owner.client.mutation(api.certificates.revoke, { ...f.scope, id: second });
  expect(await usable(second, 2)).toBe(false);
  expect(
    (await f.t.query(internal.certificates.encrypted, { id: second }))?.envelope,
  ).toBeUndefined();
});
it("keeps expired history when a new certificate is activated", async () => {
  const f = await fixture({ now: Date.now() - 86400_000 + 60_000 });
  const first = await f.upload();
  await f.t.action(internal.certificateWorker.validate, { id: first });
  vi.setSystemTime(Date.now() + 60_001);
  await f.t.mutation(internal.certificates.expire, { id: first });
  expect(
    (await f.t.run((ctx) => ctx.db.query("certificateHeads").first()))?.activeId,
  ).toBeUndefined();
  const fresh = syntheticCertificate();
  const second = await f.owner.client.action(api.certificateWorker.upload, {
    ...f.scope,
    pfx: Uint8Array.from(fresh.pfx).buffer,
    password: fresh.password.toString(),
  });
  await f.t.action(internal.certificateWorker.validate, { id: second });
  expect((await f.list()).page.map((cert) => cert.state)).toEqual(["active", "expired"]);
  expect((await f.t.run((ctx) => ctx.db.query("certificateHeads").first()))?.activeId).toBe(second);
});
it("rewrap preserves certificate identity and records the new master key version", async () => {
  const f = await fixture(),
    id = await f.upload();
  await f.t.action(internal.certificateWorker.validate, { id });
  const previous = (await f.t.query(internal.certificates.encrypted, { id }))!;
  vi.stubEnv("FNFE_PLATFORM_CERT_KEYS", JSON.stringify({ ...ring, active: "v2" }));
  await f.owner.client.action(api.certificateWorker.rewrap, { ...f.scope, id });
  const next = (await f.t.query(internal.certificates.encrypted, { id }))!;
  expect(next.envelope?.keyVersion).toBe("v2");
  expect(next.version).toBe(previous.version);
  expect(next.envelope?.pfx).toEqual(previous.envelope?.pfx);
  const events = await f.t.run((ctx) =>
    ctx.db
      .query("certificateAudit")
      .withIndex("by_companyId", (q) => q.eq("companyId", f.scope.companyId))
      .collect(),
  );
  expect(events.at(-1)).toMatchObject({
    action: "key_rotation",
    keyVersion: "v2",
    actor: f.owner.user._id,
  });
  expect(JSON.stringify(events)).not.toContain(f.material.password.toString());
});
it("o vencimento apaga o envelope do ativo e do substituído, preserva o histórico e não toca nos outros (#1502)", async () => {
  const f = await fixture({ now: Date.now() - 86400_000 + 60_000 });
  const activate = async (material = f.material) => {
    const id = await f.owner.client.action(api.certificateWorker.upload, {
      ...f.scope,
      pfx: Uint8Array.from(material.pfx).buffer,
      password: material.password.toString(),
    });
    await f.t.action(internal.certificateWorker.validate, { id });
    return id;
  };
  const read = (id: Id<"certificates">) => f.t.query(internal.certificates.encrypted, { id });
  const expire = async (...ids: Id<"certificates">[]) => {
    for (const id of ids) await f.t.mutation(internal.certificates.expire, { id });
  };
  const audits = () =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("certificateAudit").collect())
        .filter((row) => row.action === "expiration")
        .map((row) => [row.certificateId, row.result, row.keyVersion]),
    );
  const replaced = await activate();
  const active = await activate();
  const outsider = await signedIn(f.t);
  const other = await outsider.client.mutation(api.organizations.create, {
    name: "Outra organização",
    slug: `other-${crypto.randomUUID()}`,
  });
  // As expired as this one: only its own job may touch it.
  const foreign = await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get("certificates", active))!;
    return ctx.db.insert("certificates", { ...row, organizationId: other.organizationId });
  });
  const untouched = await read(foreign);
  // Still valid: an early job changes nothing.
  await expire(replaced, active);
  expect((await read(replaced))!.envelope).toBeDefined();
  expect((await read(active))!.envelope).toBeDefined();
  expect(await audits()).toEqual([]);

  vi.setSystemTime(Date.now() + 60_001);
  await expire(replaced, active);
  const valid = await activate(syntheticCertificate());
  await expire(replaced, active, valid);
  for (const [id, state] of [
    [replaced, "replaced"],
    [active, "expired"],
  ] as const) {
    const row = (await read(id))!;
    expect(row).toMatchObject({ state, metadata: { cnpj: "00000000000191" } });
    expect(row.envelope).toBeUndefined();
  }
  expect(await audits()).toEqual([
    [replaced, "envelope_removed", "v1"],
    [active, "expired", "v1"],
  ]);
  expect(await read(valid)).toMatchObject({ state: "active", envelope: { keyVersion: "v1" } });
  expect(await read(foreign)).toEqual(untouched);

  // A rewrap finds nothing to protect in the one without an envelope, and is no error.
  const before = await read(active);
  await f.owner.client.action(api.certificateWorker.rewrap, { ...f.scope, id: active });
  expect(await read(active)).toEqual(before);
});
it("envio vazio ou acima do teto é recusado sem versão, auditoria nem reserva (#1049)", async () => {
  const f = await fixture();
  const send = (pfx: ArrayBuffer, password: string) =>
    f.owner.client.action(api.certificateWorker.upload, { ...f.scope, pfx, password });
  const valid = Uint8Array.from(f.material.pfx).buffer;
  // Six refusals, past the five reservations a minute: none of them spends one.
  for (let i = 0; i < 2; i++) {
    await expect(send(new ArrayBuffer(0), "x")).rejects.toThrow("CERTIFICATE_SIZE");
    await expect(send(new ArrayBuffer(MAX_PFX_BYTES + 1), "x")).rejects.toThrow("CERTIFICATE_SIZE");
    // The limit is in bytes: half as many accented letters already pass it.
    await expect(send(valid, "é".repeat(MAX_PASSWORD_BYTES / 2 + 1))).rejects.toThrow(
      "CERTIFICATE_SIZE",
    );
  }
  expect(
    await f.t.run(async (ctx) => [
      ...(await ctx.db.query("certificates").collect()),
      ...(await ctx.db.query("certificateHeads").collect()),
      ...(await ctx.db.query("certificateAudit").collect()),
    ]),
  ).toEqual([]);
  await f.upload();
  expect((await f.list()).page[0]).toMatchObject({ state: "validating", version: 1 });
});
it("limita a recifragem por organização, sem regravar nem auditar a recusada (#1049)", async () => {
  const f = await fixture(),
    id = await f.upload();
  // The start of a window, so the calls below share one.
  vi.setSystemTime(Math.ceil(Date.now() / 60_000) * 60_000);
  const rewrap = () => f.owner.client.action(api.certificateWorker.rewrap, { ...f.scope, id });
  const state = () =>
    f.t.run(async (ctx) => ({
      revision: (await ctx.db.get("certificates", id))!.envelopeRevision,
      audit: (await ctx.db.query("certificateAudit").collect()).length,
    }));
  for (let i = 0; i < REWRAPS_PER_MINUTE; i++) await rewrap();
  const before = await state();
  expect(before.revision).toBe(REWRAPS_PER_MINUTE);
  await expect(rewrap()).rejects.toThrow("RATE_LIMITED");
  expect(await state()).toEqual(before);
  vi.setSystemTime(Date.now() + 61_000);
  await rewrap();
  expect((await state()).revision).toBe(REWRAPS_PER_MINUTE + 1);
});
it("rewrap recusa estranho, sessão ausente, operador sem gestão, certificado de outra empresa e revisão antiga sem regravar nem auditar (#134)", async () => {
  const f = await fixture(),
    id = await f.upload(),
    operator = await signedIn(f.t);
  await f.t.action(internal.certificateWorker.validate, { id });
  // Another company of the same organization, with its own certificate.
  const sibling = await f.owner.client.mutation(api.companies.create, {
    organizationId: f.scope.organizationId,
    cnpj: "11222333000181",
    name: "Outra empresa sintética",
    address: {
      street: "Rua teste",
      number: "2",
      complement: "",
      district: "Centro",
      city: "São Paulo",
      state: "SP",
      postalCode: "01000000",
    },
  });
  const foreign = await f.owner.client.action(api.certificateWorker.upload, {
    organizationId: f.scope.organizationId,
    companyId: sibling.companyId,
    pfx: Uint8Array.from(f.material.pfx).buffer,
    password: f.material.password.toString(),
  });
  // An operator with the company granted: only the manager requirement refuses it.
  await f.t.run(async (ctx) => {
    const membershipId = await ctx.db.insert("memberships", {
      organizationId: f.scope.organizationId,
      authUserId: operator.user._id,
      name: "Operador",
      email: operator.user.email,
      role: "operator",
      state: "active",
      version: 1,
      joinedAt: Date.now(),
      updatedAt: Date.now(),
    });
    await ctx.db.insert("companyGrants", {
      ...f.scope,
      membershipId,
      membershipEpoch: 0,
      active: true,
      version: 1,
      updatedAt: Date.now(),
    });
  });
  const outsider = await signedIn(f.t);
  const effects = () =>
    f.t.run(async (ctx) => ({
      certificates: await Promise.all(
        [id, foreign].map(async (cert) => {
          const row = (await ctx.db.get("certificates", cert))!;
          return [row.envelope?.keyVersion, row.envelopeRevision];
        }),
      ),
      audit: (await ctx.db.query("certificateAudit").collect()).length,
    }));
  const before = await effects();
  // A rewrap that went through would move both envelopes to v2.
  vi.stubEnv("FNFE_PLATFORM_CERT_KEYS", JSON.stringify({ ...ring, active: "v2" }));
  // Refused before any decryption: a refusal from the save would surface as
  // CERTIFICATE_ROTATION_FAILED instead.
  for (const [client, code] of [
    [outsider.client, "ACCESS_DENIED"],
    [operator.client, "ACCESS_DENIED"],
    [f.t, "UNAUTHENTICATED"],
  ] as const)
    await expect(client.action(api.certificateWorker.rewrap, { ...f.scope, id })).rejects.toThrow(
      code,
    );
  // The certificate id is a selector: under this company's scope, the sibling's is not found.
  await expect(
    f.owner.client.action(api.certificateWorker.rewrap, { ...f.scope, id: foreign }),
  ).rejects.toThrow("ACCESS_DENIED");
  // A rewrap computed from an envelope that changed meanwhile is not saved.
  const current = (await f.t.query(internal.certificates.encrypted, { id }))!;
  await expect(
    f.owner.client.mutation(internal.certificates.saveRewrap, {
      id,
      revision: current.envelopeRevision - 1,
      envelope: current.envelope!,
    }),
  ).rejects.toThrow("CERTIFICATE_CHANGED");
  expect(await effects()).toEqual(before);
});
it("an operation with an old pin is denied even when its access grants still exist", async () => {
  const f = await fixture(),
    id = await f.upload();
  await f.t.action(internal.certificateWorker.validate, { id });
  // A person reserves in the organization's console project, with no project grant.
  const projectId = await consoleProjectFor(f.t, f.scope.organizationId);
  const { operationId } = await f.owner.client.mutation(internal.operations.reserve, {
    ...f.scope,
    projectId,
    environment: "sandbox",
    key: crypto.randomUUID(),
    request: "{}",
    certificate: { id, version: 1 },
    task: {
      name: "cert.proof",
      scope: "documents:read",
      workload: "capture",
      executor: "testing/operationProof:execute",
    },
  });
  const allowed = () =>
    f.t.run(async (ctx) => executionAllowed(ctx, (await ctx.db.get("operations", operationId))!));
  expect(await allowed()).toBe(true);
  const running = (await f.t.mutation(internal.operations.claim, { operationId, generation: 1 }))!;
  const claim = { operationId, generation: running.generation, fence: running.fence };
  expect(await f.t.mutation(internal.certificateUse.authorize, claim)).toMatchObject({ _id: id });
  expect(await f.t.mutation(internal.operations.beginEffect, claim)).toBe(true);
  await f.owner.client.mutation(api.certificates.revoke, { ...f.scope, id });
  expect(await allowed()).toBe(false);
  expect(
    await f.t.mutation(internal.certificateUse.complete, { ...claim, result: "success" }),
  ).toBe(false);
  expect(
    await f.t.mutation(internal.operations.recordOutcome, {
      ...claim,
      outcome: { kind: "success", response: "late" },
    }),
  ).toBe(false);
  const paused = (await f.t.query(internal.certificates.encrypted, { id }))!;
  expect(paused.state).toBe("revoked");
  // Simulate revocation specifically after a checkpoint committed, before publishing it.
  await f.t.run((ctx) =>
    ctx.db.patch("operations", operationId, {
      state: "running",
      stage: "checkpoint",
      generation: 1,
      fence: 1,
      leaseUntil: Date.now() + 60_000,
    }),
  );
  expect(await f.t.mutation(internal.operations.publish, claim)).toBe(false);
  expect(
    await f.t.run((ctx) =>
      ctx.db
        .query("operationReceipts")
        .withIndex("by_operationId_and_kind", (q) => q.eq("operationId", operationId))
        .collect(),
    ),
  ).toHaveLength(0);
  await f.t.run((ctx) => ctx.db.patch("operations", operationId, { state: "paused" }));
  await expect(
    f.owner.client.mutation(api.operations.control, {
      action: "retry",
      expectedGeneration: 2,
      operationId,
    }),
  ).rejects.toThrow("ACCESS_REVOKED");
});
it("an attempt whose certificate use was completed cannot be abandoned as one that sent nothing", async () => {
  const f = await fixture(),
    id = await f.upload();
  await f.t.action(internal.certificateWorker.validate, { id });
  const projectId = await consoleProjectFor(f.t, f.scope.organizationId);
  const { operationId } = await f.owner.client.mutation(internal.operations.reserve, {
    ...f.scope,
    projectId,
    environment: "sandbox",
    key: crypto.randomUUID(),
    request: "{}",
    certificate: { id, version: 1 },
    task: {
      name: "cert.proof",
      scope: "documents:read",
      workload: "capture",
      executor: "testing/operationProof:execute",
      reconciler: "testing/operationProof:execute",
    },
  });
  const read = async () => (await f.t.run((ctx) => ctx.db.get("operations", operationId)))!;
  const attemptRow = (claim: { generation: number; fence: number }) =>
    f.t.run((ctx) =>
      ctx.db
        .query("operationAttempts")
        .withIndex("by_operationId_and_generation_and_fence", (q) =>
          q
            .eq("operationId", operationId)
            .eq("generation", claim.generation)
            .eq("fence", claim.fence),
        )
        .unique(),
    );
  /** Claims the next attempt, opens the vault and enters `calling`. */
  const calling = async () => {
    const op = await read();
    vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
    const running = (await f.t.mutation(internal.operations.claim, {
      operationId,
      generation: op.generation,
    }))!;
    const claim = { operationId, generation: running.generation, fence: running.fence };
    expect(await f.t.mutation(internal.certificateUse.authorize, claim)).toMatchObject({ _id: id });
    expect(await f.t.mutation(internal.operations.beginEffect, claim)).toBe(true);
    return claim;
  };
  const abandon = () =>
    f.t.run(async (ctx) =>
      abandonBeforeEffect(ctx, (await ctx.db.get("operations", operationId))!, "PLAN_REQUIRED"),
    );
  /** The worker died: the watchdog takes the attempt back as uncertain. */
  const lose = async () => {
    vi.setSystemTime((await read()).leaseUntil);
    await f.t.mutation(internal.operations.recoverOne, { operationId });
  };

  // The request answered: the attempt stays in `calling`, and abandoning it is refused.
  const first = await calling();
  expect(
    await f.t.mutation(internal.certificateUse.complete, { ...first, result: "success" }),
  ).toBe(true);
  expect((await attemptRow(first))?.effectAt).toBeTypeOf("number");
  const before = await read();
  await expect(abandon()).rejects.toThrow("may have left");
  expect(await read()).toEqual(before);
  await lose();
  expect(await read()).toMatchObject({ state: "reconciling", uncertain: true });

  // A failed request may have left too; a stale completion marks nothing on the current attempt.
  const second = await calling();
  expect(
    await f.t.mutation(internal.certificateUse.complete, { ...first, result: "success" }),
  ).toBe(false);
  expect((await attemptRow(second))?.effectAt).toBeUndefined();
  expect(
    await f.t.mutation(internal.certificateUse.complete, { ...second, result: "failed" }),
  ).toBe(true);
  await expect(abandon()).rejects.toThrow("may have left");
  expect(await read()).toMatchObject({ state: "running", stage: "calling" });
  await lose();

  // The mark belongs to its attempt: a new one refused before the vault completes may abandon,
  // keeping the uncertainty the earlier requests left.
  await calling();
  await abandon();
  const paused = await read();
  expect(paused).toMatchObject({
    state: "paused",
    stage: "ready",
    code: "PLAN_REQUIRED",
    uncertain: true,
  });

  // The certificate revoked while the request was out: the completion is stale for the vault,
  // but the request may still have left, so the attempt cannot be abandoned either.
  await f.owner.client.mutation(api.operations.control, {
    action: "retry",
    expectedGeneration: paused.generation,
    operationId,
  });
  const fourth = await calling();
  await f.owner.client.mutation(api.certificates.revoke, { ...f.scope, id });
  expect(
    await f.t.mutation(internal.certificateUse.complete, { ...fourth, result: "success" }),
  ).toBe(false);
  expect((await attemptRow(fourth))?.effectAt).toBeTypeOf("number");
  await expect(abandon()).rejects.toThrow("may have left");
});
it("closing the organization revokes its certificates at the start of the export window, and only its own (#1364)", async () => {
  const f = await fixture();
  const validate = (id: Id<"certificates">) =>
    f.t.action(internal.certificateWorker.validate, { id });
  const replaced = await f.upload();
  await validate(replaced);
  const active = await f.upload();
  await validate(active);
  const wrong = await f.upload("wrong");
  await validate(wrong);
  // Enough versions for more than one page, and an upload still being validated at the closure.
  await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get("certificates", replaced))!;
    for (let version = 10; version < 40; version++)
      await ctx.db.insert("certificates", { ...row, version, state: "expired" });
  });
  const pending = await f.upload();
  // A certificate of another organization, copied from this one.
  const outsider = await signedIn(f.t);
  const other = await outsider.client.mutation(api.organizations.create, {
    name: "Outra organização",
    slug: `other-${crypto.randomUUID()}`,
  });
  const foreign = await f.t.run(async (ctx) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get("certificates", active))!;
    return ctx.db.insert("certificates", { ...row, organizationId: other.organizationId });
  });
  const { organizationId, companyId } = f.scope;
  const own = () =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("certificates").collect()).filter(
        (cert) => cert.organizationId === organizationId,
      ),
    );
  const revocations = () =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("certificateAudit").collect()).filter(
        (row) => row.action === "revocation",
      ),
    );
  const { slug } = (await f.t.run((ctx) => ctx.db.get("organizations", organizationId)))!;
  await f.owner.client.mutation(api.organizationClosure.close, {
    organizationId,
    confirmation: slug,
  });
  await settle(f);

  const closed = await own();
  expect(closed).toHaveLength(34);
  expect(closed.filter((cert) => cert.envelope)).toEqual([]);
  // A refused upload never had a usable credential: its history stays as it was.
  expect(closed.filter((cert) => cert.state !== "revoked").map((cert) => cert._id)).toEqual([
    wrong,
  ]);
  expect(closed.find((cert) => cert._id === active)!.metadata).toMatchObject({
    cnpj: "00000000000191",
  });
  const head = await f.t.run((ctx) =>
    ctx.db
      .query("certificateHeads")
      .withIndex("by_companyId", (q) => q.eq("companyId", companyId))
      .unique(),
  );
  expect(head?.activeId).toBeUndefined();
  expect(await revocations()).toHaveLength(33);
  expect((await revocations()).every((row) => row.result === "revoked")).toBe(true);

  // The validation already queued finds nothing to activate, and running the job again adds nothing.
  await f.t.mutation(internal.certificates.finish, {
    id: pending,
    metadata: closed.find((cert) => cert._id === active)!.metadata!,
  });
  const closure = (await f.t.run((ctx) => ctx.db.query("organizationClosures").first()))!;
  expect(closure).toMatchObject({ state: "closing", revoked: true });
  await f.t.run((ctx) => ctx.db.patch("organizationClosures", closure._id, { revoked: false }));
  await f.t.mutation(internal.organizationClosure.revoke, {
    closureId: closure._id,
    phase: 0,
    cursor: null,
  });
  await settle(f);
  expect(await own()).toEqual(closed);
  expect(await revocations()).toHaveLength(33);
  const untouched = await f.t.run((ctx) => ctx.db.get("certificates", foreign));
  expect(untouched).toMatchObject({ state: "active" });
  expect(untouched!.envelope).toBeDefined();
});
