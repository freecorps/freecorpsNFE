import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "../_generated/api";
import { person, stubBuildSha } from "../../../tests/helpers/platform";
import { development, stub, siteFixture, streamOf } from "../../../tests/helpers/siteCapture";
import {
  attentionEvents,
  opOf,
  headOf,
  consoleStart,
  cycle,
  claimAt,
  renew,
  scheduledResume,
} from "../../../tests/helpers/siteCaptureContinuity";

stubBuildSha("a".repeat(40));

beforeEach(() => {
  vi.useFakeTimers();
  stub(development);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/**
 * #418: a production capture never stops in silence. Each pause turns the stream to attention,
 * with its code and one `connection.attention_required`; the next queries follow the company's
 * release and its current A1, not the person who clicked "Iniciar"; a quota pause comes back by
 * itself when the quota does.
 */
describe("continuidade da captura em Produção", () => {
  it("renovação do A1 da própria empresa: a consulta seguinte usa o certificado novo", async () => {
    const f = await siteFixture();
    const { streamId, operationId } = await consoleStart(f);
    const next = await cycle(f, streamId, operationId);
    const renewed = await renew(f);
    const token = await claimAt(f, next);
    expect(token).not.toBeNull();
    expect((await opOf(f, next)).certificate?.id).toBe(renewed);
    expect((await f.t.mutation(internal.certificateUse.authorize, token!))?._id).toBe(renewed);
    expect(await f.t.mutation(internal.captureProcessing.prepare, token!)).not.toBeNull();
    expect(await streamOf(f, streamId)).toMatchObject({ state: "active" });
    expect(await attentionEvents(f)).toHaveLength(0);
  });

  it("A1 ativo de outro CNPJ ou vencido não passa: a captura entra em atenção", async () => {
    for (const change of ["foreign", "expired"] as const) {
      vi.unstubAllEnvs();
      stub(development);
      const f = await siteFixture();
      const { streamId, operationId } = await consoleStart(f);
      const next = await cycle(f, streamId, operationId);
      if (change === "foreign") await renew(f, "99888777000166");
      else {
        const head = await headOf(f);
        const due = (await opOf(f, next)).nextAttemptAt;
        await f.t.run(async (ctx) => {
          const cert = (await ctx.db.get("certificates", head.activeId!))!;
          await ctx.db.patch("certificates", cert._id, {
            metadata: { ...cert.metadata!, notAfter: due - 1 },
          });
        });
      }
      expect(await claimAt(f, next), change).toBeNull();
      expect(await opOf(f, next)).toMatchObject({
        state: "paused",
        code: "CERTIFICATE_UNAVAILABLE",
      });
      expect(await streamOf(f, streamId)).toMatchObject({
        state: "attention",
        code: "CERTIFICATE_UNAVAILABLE",
      });
      expect(await attentionEvents(f)).toHaveLength(1);
    }
  });

  it("um A1 válido da empresa ativado depois da atenção retoma a captura sozinho", async () => {
    const f = await siteFixture();
    const { owner, streamId, operationId } = await consoleStart(f);
    const next = await cycle(f, streamId, operationId);
    const expired = await headOf(f);
    await f.t.run(async (ctx) => {
      await ctx.db.patch("certificates", expired.activeId!, { state: "expired" });
      await ctx.db.patch("certificateHeads", expired._id, { activeId: undefined });
    });
    expect(await claimAt(f, next)).toBeNull();
    expect((await streamOf(f, streamId)).code).toBe("CERTIFICATE_UNAVAILABLE");
    expect(await scheduledResume(f)).toBeNull();
    // The owner uploads the renewed A1; the vault validates it and makes it active.
    const uploaded = await f.t.run(async (ctx) => {
      const old = (await ctx.db.get("certificates", expired.latestId!))!;
      const { _id, _creationTime, metadata, ...copy } = old;
      const id = await ctx.db.insert("certificates", {
        ...copy,
        version: expired.nextVersion,
        state: "validating",
        membershipId: owner.membershipId,
        membershipVersion: 1,
      });
      await ctx.db.patch("certificateHeads", expired._id, {
        latestId: id,
        nextVersion: expired.nextVersion + 1,
      });
      return { id, metadata: { ...metadata!, notAfter: Date.now() + 365 * 86400_000 } };
    });
    await f.t.mutation(internal.certificates.finish, uploaded);
    const resume = (await scheduledResume(f))!;
    expect(resume).not.toBeNull();
    await f.t.mutation(internal.captureProcessing.resumeEligible, resume.args);
    const stream = await streamOf(f, streamId);
    expect(stream).toMatchObject({ state: "active" });
    const token = await claimAt(f, stream.operationId!);
    expect((await f.t.mutation(internal.certificateUse.authorize, token!))?._id).toBe(uploaded.id);
  });

  it("A1 renovado com a consulta já enviada: atenção ACCESS_REVOKED e a retomada reconcilia com o A1 novo (#425)", async () => {
    const f = await siteFixture();
    const { streamId, operationId } = await consoleStart(f);
    const next = await cycle(f, streamId, operationId);
    // The worker has the vault's answer and the request left (`beginEffect`, stage `calling`).
    const token = await f.claim(next);
    expect(await f.t.mutation(internal.captureProcessing.prepare, token)).not.toBeNull();
    const renewed = await renew(f);
    expect(
      await f.t.mutation(internal.operations.recordOutcome, {
        ...token,
        outcome: { kind: "uncertain", code: "CAPTURE_CHANGED" },
      }),
    ).toBe(false);
    expect(await opOf(f, next)).toMatchObject({
      state: "paused",
      code: "ACCESS_REVOKED",
      uncertain: true,
    });
    const stopped = await streamOf(f, streamId);
    expect(stopped).toMatchObject({ state: "attention", code: "ACCESS_REVOKED" });
    expect(await attentionEvents(f)).toHaveLength(1);
    expect(await scheduledResume(f)).toBeNull();
    const operator = await person(f.t, f.scope.organizationId, "operator", {
      companyId: f.scope.companyId,
    });
    await operator.mutation(api.captures.control, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "production",
      action: "resume",
      expectedVersion: stopped.version,
    });
    const stream = await streamOf(f, streamId);
    expect(stream).toMatchObject({ state: "active", mode: "consNSU" });
    const resumed = await claimAt(f, stream.operationId!);
    expect((await f.t.mutation(internal.certificateUse.authorize, resumed!))?._id).toBe(renewed);
  });
});
