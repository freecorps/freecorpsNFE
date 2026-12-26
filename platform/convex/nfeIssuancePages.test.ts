/// <reference types="vite/client" />
import { expect, it } from "vite-plus/test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { getNfeIssuance, listNfeIssuancePage } from "./nfeIssuance";
import { listConsoleNfeIssuances } from "./nfeIssuanceConsole";
import { paginateBound } from "./lib/boundCursor";
import type { CompanyIssuanceScope } from "./lib/issuanceCore";
import type { NfeSnapshot } from "./lib/nfeIssuanceCore";
import { FreecorpsClient } from "../../packages/sdk/src/index";
import { drive } from "../../tests/helpers/issuance";
import { nfeFixture, nfeInput, nfeRequest, type NfeFixture } from "../../tests/helpers/nfeIssuance";
import { platformTest, usePlatformEnvironment } from "../../tests/helpers/platform";

/**
 * What a page of NF-e issuances reads and how it continues when the byte ceiling cuts it (#1412).
 * One issuance goes through the simulator; the others copy it with a snapshot of the wanted size.
 */
const KIB = 1024;

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3265",
  secret: "synthetic-nfe-pages",
  now: Date.UTC(2026, 11, 10, 12),
});

/** Rejected issuances numbered from 1, one per size (KiB of the snapshot), oldest first. */
async function rejectedIssuances(
  f: NfeFixture,
  sizes: number[],
  projectOf: (number: number) => Id<"projects"> = () => f.scope.projectId,
) {
  const first = await nfeRequest(f, "modelo", nfeInput({ additionalInfo: "[simular:rejeicao]" }));
  await drive(f.t, first.issuance.operationId, 8);
  return f.t.run(async (ctx) => {
    const template = first.issuance.id;
    const { _id, _creationTime, ...row } = (await ctx.db.get("nfeIssuances", template))!;
    void [_id, _creationTime];
    expect(row.state).toBe("rejected");
    const operation = (await ctx.db.get("operations", row.operationId))!;
    const { _id: opId, _creationTime: opTime, ...op } = operation;
    void [opId, opTime];
    const snapshot = JSON.parse(row.snapshot) as NfeSnapshot;
    const ids: Id<"nfeIssuances">[] = [];
    for (const [index, size] of sizes.entries()) {
      const number = index + 1;
      const padding = "x".repeat(Math.max(0, size * KIB - row.snapshot.length));
      const fields = {
        projectId: projectOf(number),
        snapshot: JSON.stringify({
          ...snapshot,
          request: { ...snapshot.request, additionalInfo: padding },
        }),
      };
      if (number === 1) {
        await ctx.db.patch("nfeIssuances", template, fields);
        ids.push(template);
        continue;
      }
      ids.push(
        await ctx.db.insert("nfeIssuances", {
          ...row,
          ...fields,
          operationId: await ctx.db.insert("operations", op),
          number,
          createdAt: row.createdAt + index,
        }),
      );
    }
    return ids;
  });
}

/** The range voided by the owner in the console, until the simulated authority decides it. */
async function voidRange(
  f: NfeFixture,
  first: number,
  last: number,
  justification = "Faixa rejeitada pelo autorizador",
) {
  const { voidingId } = await f.owner.mutation(api.nfeIssuanceConsole.voidNumbers, {
    organizationId: f.where.organizationId,
    companyId: f.where.companyId,
    idempotencyKey: `${first}-${last}-${justification.length}`,
    justification,
    target: { series: "1", first, last },
  });
  const read = () => f.t.run((ctx) => ctx.db.get("nfeVoidings", voidingId));
  await drive(f.t, (await read())!.operationId, 8);
  return (await read())!;
}

/** A page of the key's list or of the console's, with what its transaction read. */
function readPage(f: NfeFixture, origin: "api" | "painel", cursor: string | null, limit: number) {
  const { organizationId, companyId } = f.where;
  return (origin === "api" ? f.t : f.owner).run(async (ctx) => {
    const result =
      origin === "api"
        ? await listNfeIssuancePage(ctx, f.keyWhere, { cursor, limit }, f.keyHash)
        : await listConsoleNfeIssuances(ctx, { organizationId, companyId, cursor, limit });
    const used = await ctx.meta.getTransactionMetrics();
    return {
      ids: result.page.map((row) => row.id),
      nextCursor: result.nextCursor,
      documents: used.documentsRead.used,
      bytes: used.bytesRead.used,
    };
  });
}

/** Every page until the last one, as whoever follows `nextCursor` reads them. */
async function walk(f: NfeFixture, origin: "api" | "painel", limit: number) {
  const pages: Awaited<ReturnType<typeof readPage>>[] = [];
  let cursor: string | null = null;
  do {
    const page = await readPage(f, origin, cursor, limit);
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor && pages.length < 50);
  expect(cursor).toBeNull();
  return pages;
}

it("vinte notas no tamanho máximo são inutilizadas e listadas dentro dos limites da transação", async () => {
  // Convex's own limits, 16 MiB read per transaction: with each invoice read four times the
  // checkpoint of the range passed it, and the page, with the range read once per row, too.
  const f = await nfeFixture(platformTest({}, true));
  const ids = await rejectedIssuances(f, Array<number>(20).fill(256));
  const rejected = await voidRange(f, 1, 20, "Faixa recusada [simular:rejeicao]");
  expect(rejected.state).toBe("rejected");
  const voiding = await voidRange(f, 1, 20);
  expect(voiding.state).toBe("registered");
  const events = await f.t.run(async (ctx) => {
    for (const id of ids)
      expect(await ctx.db.get("nfeIssuances", id)).toMatchObject({
        state: "voided",
        voidingId: voiding._id,
      });
    return (await ctx.db.query("outboxEvents").collect()).map((event) => ({
      type: event.type,
      id: event.resourceId,
      version: event.resourceVersion,
    }));
  });
  // One notice per invoice, with the version of its own transition: requested and rejected, then
  // requested and voided.
  const first = events.filter((event) => event.type === "nfe_issuance.voiding_rejected");
  const last = events.filter((event) => event.type === "nfe_issuance.voided");
  expect(first.map((event) => event.id).sort()).toEqual([...ids].sort());
  expect(last.map((event) => event.id).sort()).toEqual([...ids].sort());
  for (const event of last)
    expect(event.version).toBe(first.find((other) => other.id === event.id)!.version! + 2);

  const newestFirst = [...ids].reverse();
  for (const origin of ["api", "painel"] as const) {
    const pages = await walk(f, origin, 20);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flatMap((page) => page.ids)).toEqual(newestFirst);
  }
});

it("a faixa inutilizada é lida uma vez por página, não uma vez por nota", async () => {
  const f = await nfeFixture();
  await rejectedIssuances(f, Array<number>(20).fill(10));
  await voidRange(f, 1, 20);
  const one = await readPage(f, "api", null, 1);
  const all = await readPage(f, "api", null, 20);
  expect(all.ids).toHaveLength(20);
  // What each further row reads is its own: itself, its operation and its XML, never the range.
  expect((all.documents - one.documents) / 19).toBeLessThan(5);
  expect((all.bytes - one.bytes) / 19).toBeLessThan(20 * KIB);
});

it("a página cortada pelo teto de bytes não perde nem repete nota, nem trava com uma maior que o teto", async () => {
  const f = await nfeFixture();
  // 1000 KiB is close to the largest document Convex stores (1 MiB), which is the ceiling: a row
  // never passes it, and each big one still fits a page.
  const sizes = [5, 1000, 1000, 5, 300, 300, 300, 300, 300, 5, 5, 1000];
  const newestFirst = (await rejectedIssuances(f, sizes)).reverse();
  for (const origin of ["api", "painel"] as const)
    for (const limit of [1, 3, 50]) {
      const pages = await walk(f, origin, limit);
      expect(pages.flatMap((page) => page.ids)).toEqual(newestFirst);
      expect(pages.every((page) => page.ids.length <= limit)).toBe(true);
    }
  // The ceiling, not `limit`, cuts these pages.
  const lengths = (await walk(f, "api", 50)).map((page) => page.ids.length);
  expect(lengths.length).toBeGreaterThan(3);

  // With a ceiling below every row, as if each invoice passed it: one per page, never none.
  const alone = await f.t.run(async (ctx) => {
    const found: string[] = [];
    let cursor: string | null = null;
    do {
      const batch: { page: { _id: string }[]; nextCursor: string | null } = await paginateBound(
        ctx.db.query("nfeIssuances").order("desc"),
        "teto",
        cursor,
        { numItems: 50, maximumBytesRead: 1 },
      );
      expect(batch.page.length).toBe(batch.nextCursor ? 1 : 0);
      found.push(...batch.page.map((row) => row._id));
      cursor = batch.nextCursor;
    } while (cursor);
    return found;
  });
  expect(alone).toEqual(newestFirst);

  // By the REST and the SDK, with and without the state, which reads another index.
  const sdk = new FreecorpsClient({
    baseUrl: "http://localhost",
    apiKey: f.secret,
    environment: "sandbox",
    maxRetries: 0,
    fetch: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      return f.t.fetch(url.pathname + url.search, init);
    },
  });
  for (const state of [undefined, "rejected"] as const) {
    const listed: string[] = [];
    for await (const issuance of sdk.paginate("listNfeIssuances", {
      path: {},
      query: { companyId: f.where.companyId, limit: 50, ...(state ? { state } : {}) },
      body: {},
    }))
      listed.push(issuance.id);
    expect(listed).toEqual(newestFirst);
  }
});

it("a faixa lida uma vez não leva o XML dela a outro projeto da página", async () => {
  const f = await nfeFixture();
  // 1 and 2 are the key's project's; 3 and 4, one of each project; 5 and 6, the console's.
  const consoleProject = f.where.projectId;
  const ids = await rejectedIssuances(f, [1, 1, 1, 1, 1, 1], (number) =>
    number <= 3 ? f.scope.projectId : consoleProject,
  );
  const ranges = [await voidRange(f, 1, 2), await voidRange(f, 3, 4), await voidRange(f, 5, 6)];
  const view = async (scope: CompanyIssuanceScope, keyHash?: string) =>
    (keyHash ? f.t : f.owner).run(async (ctx) => {
      const { page } = await listNfeIssuancePage(ctx, scope, { cursor: null, limit: 50 }, keyHash);
      // Each row says what its own reading says, without a range shared with the others.
      for (const row of page)
        expect(row).toEqual(await getNfeIssuance(ctx, scope, row.id, keyHash));
      const xml = page.map((row) => [
        ids.indexOf(row.id) + 1,
        row.voiding?.state,
        row.artifacts.filter((item) => item.kind.startsWith("void-")).length,
      ]);
      return xml;
    });
  expect(ranges.map((row) => row.state)).toEqual(["registered", "registered", "registered"]);
  expect(await view(f.keyWhere, f.keyHash)).toEqual([
    [3, "registered", 0],
    [2, "registered", 2],
    [1, "registered", 2],
  ]);
  // Without a project, as the console reads: the page mixes the projects of the company.
  const { organizationId, companyId, environment } = f.where;
  expect(await view({ organizationId, companyId, environment })).toEqual([
    [6, "registered", 2],
    [5, "registered", 2],
    [4, "registered", 0],
    [3, "registered", 0],
    [2, "registered", 2],
    [1, "registered", 2],
  ]);
});

it("a lista dos cancelamentos retidos traz no máximo dez notas por página, até a última", async () => {
  const f = await nfeFixture();
  const ids = await rejectedIssuances(f, Array<number>(23).fill(1));
  await f.t.run(async (ctx) => {
    const { operationId } = (await ctx.db.get("nfeIssuances", ids[0]!))!;
    for (const [index, nfeIssuanceId] of ids.entries())
      await ctx.db.insert("nfeCancellations", {
        ...f.keyWhere,
        nfeIssuanceId,
        operationId,
        sequence: 1,
        justification: "Pedido cancelado pelo comprador",
        requestedAt: "2026-12-10T09:00:00-03:00",
        state: "processing",
        submissions: 1,
        hold: { code: "NFE_EVENT_MISMATCH", rejections: [], at: 1000 + index },
        createdAt: 1000,
        updatedAt: 1000,
      });
  });
  const { organizationId, companyId } = f.where;
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const page: { page: { id: string }[]; nextCursor: string | null } = await f.owner.query(
      api.nfeIssuanceConsole.list,
      { organizationId, companyId, cursor, limit: 20, state: "cancellation_held" },
    );
    pages.push(page.page.map((row) => row.id));
    cursor = page.nextCursor;
  } while (cursor);
  expect(pages.map((page) => page.length)).toEqual([10, 10, 3]);
  expect(pages.flat()).toEqual([...ids].reverse());
});
