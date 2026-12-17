import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "../_generated/api";
import { person, stubBuildSha } from "../../../tests/helpers/platform";
import * as siteCapture from "./siteCapture";
import { development, site, stub, siteFixture, streamOf } from "../../../tests/helpers/siteCapture";
import {
  type Fixture,
  attentionEvents,
  opOf,
  consoleStart,
  cycle,
  claimAt,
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
  /**
   * #425: the runbook's general cut by variable. A query whose turn comes during the cut stops in
   * attention with a webhook and a Freecorps alert; putting the variables back, or lifting the
   * general stop, resumes nothing; a person's "Retomar captura" goes on from the checkpoint.
   */
  describe("corte geral por variável e religar (#425)", () => {
    const halt = (f: Fixture, kind: "halt" | "resume") =>
      f.t.mutation(internal.captureRelease.setHalt, {
        kind,
        operator: "ana-freecorps",
        reason: "Parada sintética de todas as empresas",
        runId: "425",
        runAttempt: 1,
      });
    /**
     * The capture as the console reads it (`captures.get`), by a person of the organization: a
     * new owner by default, since the clock of these tests outlives a session.
     */
    const consoleView = async (f: Fixture, who?: Awaited<ReturnType<typeof person>>) =>
      (await (who ?? (await person(f.t, f.scope.organizationId, "owner"))).query(api.captures.get, {
        organizationId: f.scope.organizationId,
        companyId: f.scope.companyId,
        environment: "production",
      }))!;
    const alertsOf = (f: Fixture) =>
      f.t.run(async (ctx) =>
        (await ctx.db.query("captureAlerts").collect()).map((a) => [a.kind, a.code]),
      );
    const cuts = [
      { cut: ["FNFE_CAPTURE_TRANSPORT"], code: "FISCAL_TRANSPORT_DISABLED", claimed: true },
      { cut: ["FNFE_CAPTURE_FISCAL"], code: "ACCESS_REVOKED", claimed: false },
    ];
    it.each(cuts)("sem $cut: atenção $code, um webhook, e religar não retoma", async (c) => {
      const f = await siteFixture();
      const { streamId, operationId } = await consoleStart(f);
      const next = await cycle(f, streamId, operationId);
      const checkpoint = (await streamOf(f, streamId)).checkpoint;
      for (const name of c.cut) vi.stubEnv(name, undefined);
      // The query's turn comes during the cut.
      const token = await claimAt(f, next);
      expect(token !== null).toBe(c.claimed);
      if (token) expect(await f.t.mutation(internal.captureProcessing.prepare, token)).toBeNull();
      expect(await opOf(f, next)).toMatchObject({
        state: "paused",
        code: c.code,
        uncertain: false,
      });
      const stopped = await streamOf(f, streamId);
      expect(stopped).toMatchObject({ state: "attention", code: c.code, checkpoint });
      expect(await attentionEvents(f)).toHaveLength(1);
      expect(await alertsOf(f)).toEqual([["attention", c.code]]);
      // Variables back, and even the general stop's resume: nothing comes back by itself.
      stub(site);
      await halt(f, "halt");
      await halt(f, "resume");
      vi.setSystemTime(Date.now() + 25 * 3_600_000);
      expect(await scheduledResume(f)).toBeNull();
      expect(await streamOf(f, streamId)).toMatchObject({
        state: "attention",
        code: c.code,
        version: stopped.version,
        operationId: next,
      });
      expect(await opOf(f, next)).toMatchObject({ state: "paused", code: c.code });
      // The console tells the cut apart (#601): the same code, marked by the server.
      const operator = await person(f.t, f.scope.organizationId, "operator", {
        companyId: f.scope.companyId,
      });
      expect(await consoleView(f, operator)).toMatchObject({ code: c.code, freecorpsCut: true });
      // "Retomar captura" in the console, by anyone who operates the company (a session of now):
      // the next query asks from the same checkpoint.
      const resumed = await operator.mutation(api.captures.control, {
        organizationId: f.scope.organizationId,
        companyId: f.scope.companyId,
        environment: "production",
        action: "resume",
        expectedVersion: stopped.version,
      });
      expect(resumed).toMatchObject({ state: "active" });
      expect(await consoleView(f, operator)).toMatchObject({ freecorpsCut: false });
      const stream = await streamOf(f, streamId);
      expect(JSON.parse((await opOf(f, stream.operationId!)).request)).toMatchObject({
        previousOperationId: next,
      });
      const resumedToken = await claimAt(f, stream.operationId!);
      expect(await f.t.mutation(internal.captureProcessing.prepare, resumedToken!)).toMatchObject({
        nsu: checkpoint,
        mode: "distNSU",
      });
      expect(await attentionEvents(f)).toHaveLength(1);
    });

    /**
     * #601: the console says the Freecorps cut only once the capture is on again, only for the
     * attention the cut caused, and only to the organization of the company.
     */
    /**
     * The worker refuses the transport in an action and `failed` writes the attention in another
     * transaction: the mark comes from the worker's reading, even when the variables are back by
     * the time `failed` runs (#601).
     */
    it("o corte lido pelo worker fica marcado mesmo com as variáveis regravadas antes de failed", async () => {
      const f = await siteFixture();
      const stream = await f.command("production", "activate");
      const token = await f.claim(stream.operationId);
      const real = siteCapture.siteCaptureProfile;
      // The cut happens after `prepare`, right when the worker reads the switches, and the
      // operator writes them again before the worker's next step reaches the database.
      const profile = vi.spyOn(siteCapture, "siteCaptureProfile").mockImplementationOnce(() => {
        vi.stubEnv("FNFE_CAPTURE_TRANSPORT", undefined);
        queueMicrotask(() => stub(site));
        return real();
      });
      try {
        const result = await f.t.action(internal.captureWorker.execute, {
          ...token,
          request: "{}",
        });
        expect(result).toMatchObject({ code: "FISCAL_TRANSPORT_DISABLED" });
      } finally {
        profile.mockRestore();
      }
      expect(process.env.FNFE_CAPTURE_TRANSPORT).toBe("sefaz");
      expect(await streamOf(f, stream.id)).toMatchObject({
        state: "attention",
        code: "FISCAL_TRANSPORT_DISABLED",
        freecorpsCut: true,
      });
      expect(await consoleView(f)).toMatchObject({
        code: "FISCAL_TRANSPORT_DISABLED",
        freecorpsCut: true,
      });
    });

    /**
     * The vault decides `ACCESS_REVOKED` in `certificateUse.authorizeTransport` and
     * `refusedBeforeSend` writes the attention in another transaction: the mark comes from the
     * vault's reading, even when the variables are back by the time the pause is written (#601).
     */
    it("failed só grava a marca do corte para os códigos do corte", async () => {
      const f = await siteFixture();
      const stream = await f.command("production", "activate");
      const token = await f.claim(stream.operationId);
      await f.t.mutation(internal.captureProcessing.failed, {
        ...token,
        code: "BATCH_UNAVAILABLE",
        cut: true,
      });
      const stopped = await streamOf(f, stream.id);
      expect(stopped).toMatchObject({ state: "attention", code: "BATCH_UNAVAILABLE" });
      expect(stopped.freecorpsCut).toBeUndefined();
    });

    it("apagar a variável por cima da parada geral põe em atenção em vez de adiar", async () => {
      const f = await siteFixture();
      const { streamId, operationId } = await consoleStart(f);
      const next = await cycle(f, streamId, operationId);
      await halt(f, "halt");
      vi.stubEnv("FNFE_CAPTURE_TRANSPORT", undefined);
      const token = await claimAt(f, next);
      expect(await f.t.mutation(internal.captureProcessing.prepare, token!)).toBeNull();
      expect(await streamOf(f, streamId)).toMatchObject({
        state: "attention",
        code: "FISCAL_TRANSPORT_DISABLED",
      });
      expect(await attentionEvents(f)).toHaveLength(1);
    });
  });
});
