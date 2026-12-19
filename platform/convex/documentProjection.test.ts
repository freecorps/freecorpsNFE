import { beforeEach, expect, it, vi } from "vite-plus/test";
import { actor, documentsFixture } from "../../tests/helpers/documents";
import { fixture as xmlFixture } from "../../tests/helpers/nfe-corpus";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import * as worker from "./documentProjectionWorker";
import { PLATFORM_PLANS } from "./lib/planCatalog";

/**
 * A fiscal projection whose action never answers (#942): the document leaves `pending` without
 * crons, by one retry of its own and then as `unavailable`, which a person can rebuild.
 */
usePlatformEnvironment({
  siteUrl: "http://localhost:5190",
  convexSiteUrl: "http://127.0.0.1:3239",
  secret: "synthetic-projection-secret",
});

type Step = "rebuild" | "backfill";
type Handler = { _handler: (...args: never[]) => Promise<null> };
const handlers = {
  rebuild: worker.rebuild as unknown as Handler,
  backfill: worker.backfill as unknown as Handler,
};
/** Between two looks at a step. */
const CHECK = 5 * 60_000;

beforeEach(() => {
  vi.restoreAllMocks();
});

const isLook = (job: { name: string }) => /^documentProjection(\.js)?:recover$/.test(job.name);

async function projected() {
  const f = await documentsFixture();
  const imported = await f.importXml(xmlFixture("invoice-authorized"));
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const { client } = await actor(f.t, f.scope.organizationId);
  const documentId = imported.file.documentId as Id<"fiscalDocuments">;
  const read = () =>
    f.t.run(async (ctx) => ({
      doc: (await ctx.db.get("fiscalDocuments", documentId))!,
      evidence: await ctx.db.query("documentFiscalEvidence").collect(),
      events: await ctx.db.query("outboxEvents").collect(),
    }));
  const past = (
    await f.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())
  ).filter(isLook).length;
  return {
    ...f,
    documentId,
    read,
    state: async () => (await read()).doc.projectionState,
    /** The states of the looks taken at the projection since `projected`, in order. */
    looks: () =>
      f.t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect())
          .filter(isLook)
          .slice(past)
          .map((job) => job.state.kind),
      ),
    /** The person's request in the console; `backfill` starts from the missing evidence. */
    async request(step: Step) {
      if (step === "backfill")
        await f.t.run(async (ctx) => {
          for (const row of await ctx.db.query("documentFiscalEvidence").collect())
            await ctx.db.delete("documentFiscalEvidence", row._id);
          await ctx.db.patch("fiscalDocuments", documentId, { evidenceBackfill: true });
        });
      await client.mutation(api.documents.rebuild, { ...f.queryScope, documentId });
    },
  };
}
/** `finishInProgressScheduledFunctions` would wait for the hung action too. */
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 5_000, interval: 1 });

it.each<Step>(["rebuild", "backfill"])(
  "a %s that never answers is taken up again alone, without repeating evidence or events",
  async (step) => {
    const f = await projected();
    const before = await f.read();
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The platform ends the hung run, in its own time, as Convex does past the action's limit.
    let end!: (reason: Error) => void;
    const run = vi
      .spyOn(handlers[step], "_handler")
      .mockImplementationOnce(() => new Promise((_, reject) => (end = reject)));
    await f.request(step);
    await until(() => expect(run).toHaveBeenCalledTimes(1));
    // While Convex says it runs it is slow, not dead, however many looks it takes.
    for (const looks of [1, 2, 3]) {
      vi.advanceTimersByTime(CHECK);
      await until(async () =>
        expect(await f.looks()).toEqual([...Array(looks).fill("success"), "pending"]),
      );
    }
    expect(await f.state()).toBe("pending");
    expect(run).toHaveBeenCalledTimes(1);
    end(new Error("Timed out"));
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await f.state()).toBe("ready");
    const after = await f.read();
    expect(after.doc.fiscalSituation).toEqual(before.doc.fiscalSituation);
    expect(after.evidence).toHaveLength(before.evidence.length);
    expect(after.events).toHaveLength(before.events.length);
    expect(run).toHaveBeenCalledTimes(2);
  },
);

it.each<Step>(["rebuild", "backfill"])(
  "a %s that always dies ends as unavailable after one retry, and a person can rebuild",
  async (step) => {
    const f = await projected();
    const before = await f.read();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const run = vi.spyOn(handlers[step], "_handler").mockRejectedValue(new Error("Died"));
    await f.request(step);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await f.state()).toBe("unavailable");
    expect(run).toHaveBeenCalledTimes(2);
    expect((await f.read()).doc.fiscalSituation).toEqual(before.doc.fiscalSituation);
    run.mockRestore();
    await f.request("rebuild");
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await f.read();
    expect(after.doc.projectionState).toBe("ready");
    expect(after.evidence).toHaveLength(before.evidence.length);
    expect(after.events).toHaveLength(before.events.length);
  },
);

it("a dead projection ends even when the organization reached its database quota meanwhile", async () => {
  const f = await projected();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const run = vi.spyOn(handlers.rebuild, "_handler").mockRejectedValue(new Error("Died"));
  await f.request("rebuild");
  await f.t.run(async (ctx) => {
    await ctx.db.insert("platformPlanSettings", {
      key: "platform",
      enabled: true,
      version: 1,
      filesBytes: 1e12,
      databaseBytes: 1e12,
      freeMonthlyCents: 1e9,
      allocatedFilesBytes: 0,
      allocatedDatabaseBytes: 0,
      allocatedFreeMonthlyCents: 0,
      admissionsUntil: Date.now() + 86_400_000,
      evidence: "synthetic-projection",
      updatedAt: Date.now(),
    });
    await ctx.db.insert("usagePlans", {
      organizationId: f.scope.organizationId,
      catalogTier: "free",
      name: "Prova",
      startsAt: 0,
      endsAt: null,
      limits: PLATFORM_PLANS.free.limits,
      concurrency: 1,
      capacity: { ...PLATFORM_PLANS.free.capacity, databaseBytes: 1 },
      version: 1,
      updatedAt: Date.now(),
    });
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await f.state()).toBe("unavailable");
  expect(run).toHaveBeenCalledTimes(2);
});

it("a step still waiting in the scheduler's queue is not taken for dead", async () => {
  const f = await projected();
  await f.request("rebuild");
  const { doc } = await f.read();
  const jobs = await f.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  const queued = jobs.find((job) => job.state.kind === "pending" && !isLook(job))!;
  expect(queued.name).toContain("rebuild");
  await f.t.mutation(internal.documentProjection.recover, {
    documentId: f.documentId,
    generation: doc.projectionGeneration!,
    jobId: queued._id,
  });
  expect((await f.read()).doc).toEqual(doc);
});

it("a document left pending before the checks existed leaves by the person's request", async () => {
  const f = await projected();
  await f.t.run((ctx) =>
    ctx.db.patch("fiscalDocuments", f.documentId, { projectionState: "pending" }),
  );
  await f.request("rebuild");
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await f.state()).toBe("ready");
});
