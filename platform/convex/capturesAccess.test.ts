import { beforeEach, afterEach, expect, it, vi } from "vite-plus/test";
import { internal, api } from "./_generated/api";
import { distributionXml, nsu } from "../../tests/helpers/distribution";
import { consoleProjectFor } from "../../tests/helpers/console";
import { fixture as corpus } from "../../tests/helpers/nfe-corpus";
import { human, fixture, claim, persist, moveStream } from "../../tests/helpers/captures";
import { stubBuildSha } from "../../tests/helpers/platform";

/**
 * Who reads and controls a capture, and the transfer of a stream between projects.
 * Companies, keys and documents are synthetic; nothing here reaches a tax authority.
 */
stubBuildSha("a".repeat(40));
beforeEach(() => {
  vi.useFakeTimers();
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5198",
    CONVEX_SITE_URL: "http://127.0.0.1:3255",
    BETTER_AUTH_SECRET: "synthetic-capture",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("preserves cursor on source conflict and exposes no other customer's identity", async () => {
  const f = await fixture();
  await f.command("activate");
  const token = await claim(f);
  await persist(f, token, distributionXml({ status: "656", last: 10, max: 10 }));
  await f.t.mutation(internal.operations.checkpoint, token);
  const stream = await f.command();
  expect(stream).toMatchObject({ checkpoint: nsu(0), state: "attention" });
  expect(stream.nextAllowedAt).toBeGreaterThan(Date.now());
  const events = await f.t.run((ctx) => ctx.db.query("outboxEvents").collect());
  expect(events[0]?.type).toBe("connection.attention_required");
  expect(events[0]?.body).not.toContain("cnpj");
});
it("revoked key, wrong scope and foreign company cannot read or resume", async () => {
  const f = await fixture();
  await f.command("activate");
  const other = await fixture(f.t);
  await expect(
    f.t.mutation(internal.captureRest.dispatch, { ...f.args, companyId: other.scope.companyId }),
  ).rejects.toThrow("NOT_FOUND");
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: ["documents:read"] }));
  await expect(f.command()).rejects.toThrow("SCOPE_DENIED");
  await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { revokedAt: Date.now() }));
  await expect(f.command()).rejects.toThrow("INVALID_API_KEY");
});

it("transfers only with both managers, once, preserving checkpoint/window and isolating old ownership", async () => {
  const f = await fixture(),
    other = await fixture(f.t);
  await f.command("activate");
  const token = await claim(f);
  await persist(
    f,
    token,
    distributionXml({
      last: 1,
      max: 3,
      envelopes: [{ nsu: 1, xml: corpus("summary-authorized") }],
    }),
  );
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  const before = await f.command();
  // Transfers are a console write: only a stream of the console project is released.
  await moveStream(f, await consoleProjectFor(f.t, f.scope.organizationId));
  const owner = await human(f.t, f.scope.organizationId, "owner");
  const recipient = await human(f.t, other.scope.organizationId, "owner");
  const viewer = await human(f.t, f.scope.organizationId, "viewer");
  const scope = {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox" as const,
  };
  const target = {
    ...scope,
    organizationId: other.scope.organizationId,
    companyId: other.scope.companyId,
  };
  await expect(
    viewer.client.mutation(api.captures.release, { ...scope, expectedVersion: before.version }),
  ).rejects.toThrow();
  await expect(
    viewer.client.mutation(api.captures.control, {
      ...scope,
      action: "pause",
      expectedVersion: before.version,
    }),
  ).rejects.toThrow();
  const released = await owner.client.mutation(api.captures.release, {
    ...scope,
    expectedVersion: before.version,
  });
  await expect(
    recipient.client.mutation(api.captures.activate, { ...target, transferToken: "wrong" }),
  ).rejects.toThrow("STREAM_CONFLICT");
  const transferred = await recipient.client.mutation(api.captures.activate, {
    ...target,
    transferToken: released.token,
  });
  expect(transferred).toMatchObject({
    state: "paused",
    checkpoint: before.checkpoint,
    nextAllowedAt: before.nextAllowedAt,
    received: 0,
    operationId: null,
  });
  // The same CNPJ's source: its end of queue goes with the checkpoint (#494). Guards against
  // a transfer resetting `sourceMaxNsu`, which would hide the queue from the receiver.
  expect(await recipient.client.query(api.captures.get, target)).toMatchObject({
    checkpoint: nsu(1),
    sourceMaxNsu: nsu(3),
  });
  expect(await owner.client.query(api.captures.get, scope)).toBeNull();
  await expect(
    owner.client.mutation(api.captures.activate, { ...scope, transferToken: released.token }),
  ).rejects.toThrow("STREAM_CONFLICT");
  const resumed = await recipient.client.mutation(api.captures.control, {
    ...target,
    action: "resume",
    expectedVersion: transferred.version,
  });
  const operation = await f.t.run((ctx) => ctx.db.get("operations", resumed.operationId!));
  expect(operation?.organizationId).toBe(other.scope.organizationId);
  expect(
    (await f.t.run((ctx) => ctx.db.get("certificates", operation!.certificate!.id)))?.companyId,
  ).toBe(other.scope.companyId);
});

it("blocks transfer during uncertain IO and rejects an expired authorization", async () => {
  const f = await fixture(),
    other = await fixture(f.t);
  const owner = await human(f.t, f.scope.organizationId, "owner"),
    recipient = await human(f.t, other.scope.organizationId, "owner");
  const scope = {
    organizationId: f.scope.organizationId,
    companyId: f.scope.companyId,
    environment: "sandbox" as const,
  };
  const state = await f.command("activate");
  const token = await claim(f);
  await f.t.mutation(internal.captureProcessing.prepare, token);
  // The worker's operation and the stream move together to the console project.
  await moveStream(f, await consoleProjectFor(f.t, f.scope.organizationId));
  const view = () => owner.client.query(api.captures.get, scope).then((row) => row!);
  await expect(
    owner.client.mutation(api.captures.release, { ...scope, expectedVersion: state.version }),
  ).rejects.toThrow("RECONCILIATION_REQUIRED");
  await persist(f, token, distributionXml());
  await f.t.mutation(internal.operations.checkpoint, token);
  await f.t.mutation(internal.operations.publish, token);
  const current = await view();
  expect(current.origin).toEqual({ kind: "console", integration: null });
  const released = await owner.client.mutation(api.captures.release, {
    ...scope,
    expectedVersion: current.version,
  });
  vi.setSystemTime(released.expiresAt + 1);
  await expect(
    recipient.client.mutation(api.captures.activate, {
      ...scope,
      organizationId: other.scope.organizationId,
      companyId: other.scope.companyId,
      transferToken: released.token,
    }),
  ).rejects.toThrow("STREAM_CONFLICT");
});
