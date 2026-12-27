import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  CHAVE,
  CHAVE_102,
  LETTERED_CHAVE,
  LETTERED_CNPJ,
  PRESTADOR_CNPJ,
  campinasInput,
  eventXml,
  nationalInput,
  nfseXml,
} from "../../packages/fiscal-nfse/tests/inputs";
import { nsu } from "../../tests/helpers/distribution";
import { person, stubBuildSha } from "../../tests/helpers/platform";
import { claim, expireAndRerun, fixture, human } from "../../tests/helpers/captures";
import { hashApiKey } from "./lib/apiKeyCrypto";
import { development, foreignKey, site, siteFixture, stub } from "../../tests/helpers/siteCapture";
import * as certificateRuntime from "./lib/certificateRuntime";
import { NFSE_SITE_CAPTURE_ACTION, NFSE_SITE_CAPTURE_HOURLY_LIMIT } from "./lib/siteCapture";
import { retryDelay } from "./nfseCaptureProcessing";
import { emitEvent } from "./lib/webhookOutbox";
import type { WebhookEventType } from "@freecorps/contracts";
import type { DpsInput } from "@freecorps/fiscal-nfse";

/**
 * NFS-e capture of the ADN (ADR 0018, §4): its own stream beside the NF-e, the page through the
 * real worker in the sandbox and, on the hosted site, the release, the switches, the stop and the
 * vault's own purpose. Companies, keys and documents are synthetic; nothing here reaches a tax
 * authority.
 */
stubBuildSha("c".repeat(40));
vi.mock("./lib/nfseCaptureTerms", () => ({
  NFSE_CAPTURE_TERMS_ARCHIVE: {
    "captura-nfse-sintetica": { sha256: "d".repeat(64), since: "2026-12-22" },
  },
  NFSE_CAPTURE_TERMS_VERSION: "captura-nfse-sintetica",
}));
const HOUR = 3_600_000;
const SERVICE = "nfse-distribution" as const;
beforeEach(() => {
  vi.useFakeTimers();
  stub(development);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Action = "activate" | "sync" | "pause" | "resume";
type View = {
  id: Id<"captureStreams">;
  version: number;
  operationId: Id<"operations">;
  checkpoint: string;
  state: string;
  code: string | null;
  nextAllowedAt: number;
};
type Backend = Awaited<ReturnType<typeof fixture>>["t"];

const keyOf = (n: number) => CHAVE.slice(0, 48) + String(n).padStart(2, "0");
/** NFS-e of the synthetic issuer, one key per `n`; `tpAmb` as the environment of the queue. */
const invoice = (n: number, tpAmb: "1" | "2" = "2") =>
  nfseXml(nationalInput)
    .replaceAll(CHAVE, keyOf(n))
    .replaceAll("<tpAmb>2</tpAmb>", `<tpAmb>${tpAmb}</tpAmb>`);
type Entry = { nsu: number; xml?: string; type?: string; payload?: string | null };
/** A page of the ADN in the shape `readDistribution` reads. */
const page = (entries: Entry[]) => ({
  status: 200,
  body: JSON.stringify({
    StatusProcessamento: "DOCUMENTOS_LOCALIZADOS",
    LoteDFe: entries.map((entry) => ({
      NSU: entry.nsu,
      TipoDocumento: entry.type ?? "NFSE",
      ArquivoXml:
        entry.payload !== undefined
          ? entry.payload
          : gzipSync(Buffer.from(entry.xml ?? invoice(entry.nsu))).toString("base64"),
    })),
    Erros: [],
  }),
});
const empty = {
  status: 404,
  body: JSON.stringify({
    StatusProcessamento: "NENHUM_DOCUMENTO_LOCALIZADO",
    Erros: [{ Codigo: "E2220" }],
  }),
};
const pages = (from: number, to: number) =>
  page(Array.from({ length: to - from + 1 }, (_, i) => ({ nsu: from + i })));

const operation = async (t: Backend, id: Id<"operations">) =>
  (await t.run((ctx) => ctx.db.get("operations", id)))!;
/** Runs an operation through the real worker when it is due, as the pool would. */
async function run(t: Backend, id: Id<"operations">) {
  const op = await operation(t, id);
  vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
  await t.action(internal.operationWorker.run, { operationId: id, generation: op.generation });
  return operation(t, id);
}
/** Processes every captured envelope not yet processed; the codes, in the queue's order. */
async function processEnvelopes(t: Backend) {
  const envelopes = await t.run((ctx) => ctx.db.query("captureEnvelopes").take(200));
  const codes: string[] = [];
  for (const envelope of envelopes) {
    if (!envelope.operationId) continue;
    let op = await operation(t, envelope.operationId);
    if (op.state !== "succeeded") op = await run(t, op._id);
    codes.push((JSON.parse(op.response ?? "{}") as { code?: string }).code ?? op.code ?? op.state);
  }
  return codes;
}
const documents = (t: Backend) => t.run((ctx) => ctx.db.query("fiscalDocuments").take(100));
const usageOf = async (t: Backend, metric: string) =>
  (await t.run((ctx) => ctx.db.query("usageEvents").take(200))).filter(
    (event) => event.metric === metric && event.quantity > 0 && String(event.state) !== "released",
  );

async function sandbox() {
  const f = await fixture();
  await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj: PRESTADOR_CNPJ }));
  const nfse = async (action?: Action, version?: number) =>
    JSON.parse(
      await f.t.mutation(internal.captureRest.dispatch, {
        ...f.args,
        service: SERVICE,
        ...(action ? { action } : {}),
        ...(version ? { expectedVersion: version } : {}),
      }),
    ) as View;
  const view = await nfse("activate");
  const answer = (value: { status: number; body: string; retryAfter?: string }) =>
    f.t.mutation(internal.testing.captureProof.set, {
      streamId: view.id,
      xml: JSON.stringify(value),
    });
  /** Runs the stream's operation once its window opens. */
  const step = async () => {
    const { operationId, nextAllowedAt } = await nfse();
    vi.setSystemTime(Math.max(Date.now(), nextAllowedAt));
    return run(f.t, operationId);
  };
  const resume = async () => {
    await nfse("resume", (await nfse()).version);
    return step();
  };
  return { ...f, nfse, view, answer, step, resume };
}

describe("fila no sandbox", () => {
  it("lê lote cheio, parcial e fim da fila, com um cursor só dela", async () => {
    const f = await sandbox();
    const nfe = await f.command("activate");
    expect(nfe.id).not.toBe(f.view.id);
    await f.answer(pages(1, 50));
    await f.step();
    const full = await f.nfse();
    expect(full).toMatchObject({ checkpoint: nsu(50), state: "active", code: null });
    expect(full.nextAllowedAt - Date.now()).toBeLessThan(5000);
    await f.answer(pages(51, 62));
    await f.step();
    const partial = await f.nfse();
    expect(partial).toMatchObject({ checkpoint: nsu(62), state: "active" });
    expect(partial.nextAllowedAt - Date.now()).toBeGreaterThan(HOUR - 1000);
    await f.answer(empty);
    await f.step();
    expect(await f.nfse()).toMatchObject({ checkpoint: nsu(62), code: "NO_DOCUMENTS" });
    // Each query asked for the checkpoint of the moment, since the route is exclusive.
    const batches = await f.t.run((ctx) => ctx.db.query("captureBatches").take(10));
    expect(batches.map((b) => [b.requestNsu, b.mode, b.status, b.committed])).toEqual([
      [nsu(0), "distNSU", "documents", true],
      [nsu(50), "distNSU", "documents", true],
      [nsu(62), "distNSU", "empty", true],
    ]);
    expect(await usageOf(f.t, "captures")).toHaveLength(3);
    expect((await f.command()).checkpoint).toBe(nsu(0));
  });

  it("no sandbox do site para antes da cota e da janela, em atenção (#1357)", async () => {
    const f = await sandbox();
    vi.unstubAllEnvs();
    // Both switches of the capture on: they open production only, never the sandbox.
    stub(nfseSite);
    await f.step();
    await f.resume();
    expect(await f.t.run((ctx) => ctx.db.get("captureStreams", f.view.id))).toMatchObject({
      state: "attention",
      code: "FISCAL_TRANSPORT_DISABLED",
      nextAllowedAt: 0,
    });
    expect(await usageOf(f.t, "captures")).toEqual([]);
    expect(await usageOf(f.t, "bytes")).toEqual([]);
    const events = await f.t.run((ctx) => ctx.db.query("outboxEvents").take(10));
    expect(events.filter((e) => e.type === "connection.attention_required")).toHaveLength(2);
  });

  it("a rota /v1/connections/nfse ativa e lê só o stream de NFS-e, com escopo e ambiente", async () => {
    const f = await fixture();
    await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj: PRESTADOR_CNPJ }));
    const call = async (path: string, body?: unknown, environment = "sandbox") => {
      const response = await f.t.fetch(
        `/v1/connections/${path}${body ? "" : `?companyId=${f.scope.companyId}`}`,
        {
          method: body ? "POST" : "GET",
          headers: { Authorization: `Bearer ${f.secret}`, "X-Environment": environment },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
      );
      return { status: response.status, json: (await response.json()) as { data?: View | null } };
    };
    const activate = { companyId: f.scope.companyId, action: "activate" };
    expect(await call("nfse")).toMatchObject({ status: 200, json: { data: null } });
    expect((await call("nfse", activate, "production")).status).toBe(403);
    const activated = await call("nfse", activate);
    expect(activated).toMatchObject({ status: 200, json: { data: { state: "active" } } });
    expect((await call("nfse")).json.data?.id).toBe(activated.json.data?.id);
    expect((await call("nfe")).json.data).toBeNull();
    // The key needs `connections:write` to command and keeps reading without it.
    await f.t.run(async (ctx) => {
      const key = (await ctx.db.get("apiKeys", f.scope.keyId))!;
      await ctx.db.patch("apiKeys", key._id, {
        scopes: key.scopes.filter((scope) => scope !== "connections:write"),
      });
    });
    const pause = { companyId: f.scope.companyId, action: "pause", expectedVersion: 1 };
    expect((await call("nfse", pause)).status).toBe(403);
    expect((await call("nfse")).status).toBe(200);
  });

  it("publica nota e evento da fila, e a mesma nota noutro NSU converge", async () => {
    const f = await sandbox();
    await f.answer(
      page([
        { nsu: 1, xml: nfseXml(nationalInput) },
        { nsu: 2, xml: eventXml(), type: "EVENTO" },
        { nsu: 3, xml: nfseXml(nationalInput) },
        // The same reading in other bytes: one more original of the note, not a conflict.
        { nsu: 4, xml: nfseXml(nationalInput).replace("?><", "?>\n<") },
      ]),
    );
    await f.step();
    expect(await processEnvelopes(f.t)).toEqual(["IMPORTED", "IMPORTED", "DUPLICATE", "DUPLICATE"]);
    const docs = await documents(f.t);
    expect(docs.map((d) => [d.model, d.fiscalKey, d.environment])).toEqual([
      ["nfse", CHAVE, "sandbox"],
    ]);
    const version = await f.t.run((ctx) =>
      ctx.db.get("documentVersions", docs[0]!.publishedVersionId!),
    );
    expect(JSON.parse(version!.result!)).toMatchObject({
      companyRole: "issuer",
      tpAmb: "2",
      document: { kind: "service-invoice", key: CHAVE },
    });
    const originals = await f.t.run((ctx) => ctx.db.query("documentArtifacts").take(10));
    expect(originals.map((a) => a.source)).toEqual(Array(4).fill("distribution-xml"));
    expect(await usageOf(f.t, "documents")).toHaveLength(1);
  });

  it.each([
    ["um prestador com letras no CNPJ (#1374)", LETTERED_CHAVE, LETTERED_CNPJ, "taker"],
    ["uma chave do leiaute 1.02, com letras no código", CHAVE_102, PRESTADOR_CNPJ, "issuer"],
  ])("publica a nota recebida de %s, e o evento dela", async (_name, key, issuer, companyRole) => {
    const f = await sandbox();
    const xml = nfseXml(
      {
        ...nationalInput,
        layout: "nfse-1.01-prodrest-20261124",
        prest: { ...nationalInput.prest, cnpj: issuer },
        toma: { ...campinasInput.toma, tipo: "CNPJ", cpfCnpj: PRESTADOR_CNPJ } as DpsInput["toma"],
      },
      undefined,
      key,
    );
    await f.answer(
      page([
        { nsu: 1, xml },
        { nsu: 2, xml: eventXml({ key, author: issuer }), type: "EVENTO" },
      ]),
    );
    await f.step();
    expect(await processEnvelopes(f.t)).toEqual(["IMPORTED", "IMPORTED"]);
    const [doc, ...rest] = await documents(f.t);
    expect(rest).toEqual([]);
    expect(doc).toMatchObject({ model: "nfse", fiscalKey: key });
    const version = await f.t.run((ctx) =>
      ctx.db.get("documentVersions", doc!.publishedVersionId!),
    );
    expect(JSON.parse(version!.result!)).toMatchObject({
      companyRole,
      document: { key, issuer: { document: issuer } },
    });
  });

  it("guarda sem publicar o que não é da fila: outro namespace e outro ambiente", async () => {
    const f = await sandbox();
    await f.answer(
      page([
        { nsu: 1, xml: `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"/>` },
        { nsu: 2, xml: invoice(2, "1") },
      ]),
    );
    await f.step();
    expect(await processEnvelopes(f.t)).toEqual(["XML_NAMESPACE_UNSUPPORTED", "IDENTITY_INVALID"]);
    expect(await documents(f.t)).toEqual([]);
    expect((await f.nfse()).checkpoint).toBe(nsu(2));
  });

  it("XML que o leitor recusa não trava a fila: original guardado, listado e reprocessável (#1151)", async () => {
    const f = await sandbox();
    const dtd = invoice(1).replace("?>", "?><!DOCTYPE NFSe [<!ENTITY e 'x'>]>");
    const deep = invoice(2).replace(
      "</infNFSe>",
      `${"<a>".repeat(80)}${"</a>".repeat(80)}</infNFSe>`,
    );
    await f.answer(
      page([
        { nsu: 1, xml: dtd },
        { nsu: 2, xml: deep },
        { nsu: 3, xml: invoice(3) },
      ]),
    );
    await f.step();
    expect(await processEnvelopes(f.t)).toEqual(["XML_UNSAFE", "XML_LIMIT_EXCEEDED", "IMPORTED"]);
    // The queue went on, with the reading after the refusals.
    await f.answer(pages(4, 4));
    await f.step();
    await processEnvelopes(f.t);
    expect(await f.nfse()).toMatchObject({ checkpoint: nsu(4), state: "active", code: null });
    expect((await documents(f.t)).map((d) => d.fiscalKey)).toEqual([keyOf(3), keyOf(4)]);
    const stored = (n: number) =>
      f.t.run(async (ctx) => {
        const row = (await ctx.db.query("documentArtifacts").take(10))[n]!;
        return { row, xml: await (await ctx.storage.get(row.storageId!))!.text() };
      });
    expect((await stored(0)).xml).toBe(dtd);
    expect((await stored(1)).xml).toBe(deep);

    const { organizationId, companyId } = f.scope;
    const where = { organizationId, companyId, environment: "sandbox" as const };
    const client = await person(f.t, organizationId, "owner");
    const listed = async () =>
      (
        await client.query(api.documents.unclassified, { ...where, cursor: null, limit: 5 })
      ).page.map((file) => file.code);
    expect((await listed()).sort()).toEqual(["XML_LIMIT_EXCEEDED", "XML_UNSAFE"]);

    const reprocess = async () => {
      const { operationId } = await client.mutation(api.refusalReprocess.request, where);
      for (let n = 0; n < 5 && (await operation(f.t, operationId)).state !== "succeeded"; n++)
        await run(f.t, operationId);
      const children = await f.t.run(async (ctx) =>
        (await ctx.db.query("idempotencyRecords").take(100)).filter((row) =>
          row.key.startsWith(`${operationId}:`),
        ),
      );
      for (const child of children) await run(f.t, child.operationId);
      return client.query(api.refusalReprocess.status, where);
    };
    // Refused by the reader of today: reading again would only repeat it.
    expect(await reprocess()).toMatchObject({ requested: 0 });
    // Refused by an earlier reader, one of them in a form today's accepts.
    const { row } = await stored(1);
    await f.t.run(async (ctx) => {
      for (const version of await ctx.db.query("documentVersions").take(10))
        if (version.code.startsWith("XML_"))
          await ctx.db.patch("documentVersions", version._id, {
            parserVersion: "nfse-nacional-parser/0",
          });
      const xml = invoice(2);
      await ctx.db.patch("documentArtifacts", row._id, {
        storageId: await ctx.storage.store(new Blob([xml])),
        sha256: createHash("sha256").update(xml).digest("hex"),
      });
    });
    expect(await reprocess()).toMatchObject({
      requested: 2,
      reprocessed: 1,
      stillRefused: 1,
      failed: 0,
    });
    expect(await listed()).toEqual(["XML_UNSAFE"]);
  });

  it("os casos de #1373 são recusas com o original guardado, e a fila segue", async () => {
    const f = await sandbox();
    const vServ = /<vServ>[^<]*<\/vServ>/;
    const refused: [string, string][] = [
      [invoice(1).replace(/<dCompet>[^<]*/, "<dCompet>2026-02-31"), "NFSE_INVALID"],
      [invoice(2).replace(vServ, "$&<vServ>1.00</vServ>"), "NFSE_INVALID"],
      [invoice(3).replace(vServ, "<vServ>1<x>2</x>.00</vServ>"), "NFSE_INVALID"],
      [invoice(4).replace(vServ, `<vServ>${"9".repeat(41)}</vServ>`), "NFSE_INVALID"],
      [invoice(5).replace("<DPS ", "<DPS foo=bar "), "XML_INVALID"],
      [
        eventXml({ key: keyOf(6), registeredAt: "2026-08-30T25:87:00-03:00" }),
        "NFSE_EVENT_INVALID",
      ],
    ];
    await f.answer(
      page([...refused.map(([xml], n) => ({ nsu: n + 1, xml })), { nsu: 7, xml: invoice(6) }]),
    );
    await f.step();
    expect(await processEnvelopes(f.t)).toEqual([...refused.map(([, code]) => code), "IMPORTED"]);
    expect(await f.nfse()).toMatchObject({ checkpoint: nsu(7), state: "active", code: null });
    // Only the legible invoice became a document, and the refused cancellation did not touch it.
    const [note, ...others] = await documents(f.t);
    expect([note!.fiscalKey, others]).toEqual([keyOf(6), []]);
    const stored = await f.t.run(async (ctx) => {
      const rows = await ctx.db.query("documentArtifacts").take(10);
      return Promise.all(rows.map(async (row) => (await ctx.storage.get(row.storageId!))!.text()));
    });
    expect(stored.slice(0, 6)).toEqual(refused.map(([xml]) => xml));

    // Only a later reader reopens them.
    const { organizationId, companyId } = f.scope;
    const where = { organizationId, companyId, environment: "sandbox" as const };
    const client = await person(f.t, organizationId, "owner");
    const sweep = async () => {
      const { operationId } = await client.mutation(api.refusalReprocess.request, where);
      for (let n = 0; n < 5 && (await operation(f.t, operationId)).state !== "succeeded"; n++)
        await run(f.t, operationId);
      return client.query(api.refusalReprocess.status, where);
    };
    expect(await sweep()).toMatchObject({ requested: 0 });
    await f.t.run(async (ctx) => {
      for (const version of await ctx.db.query("documentVersions").take(10))
        await ctx.db.patch("documentVersions", version._id, {
          parserVersion: "nfse-nacional-parser/1",
        });
    });
    expect(await sweep()).toMatchObject({ requested: 6 });
  });

  it("a nota aceita por um leitor anterior e recusada pelo de hoje continua publicada (#1373)", async () => {
    const f = await sandbox();
    await f.answer(pages(1, 1));
    await f.step();
    await processEnvelopes(f.t);
    const [note] = await documents(f.t);
    // The original of the published version is one today's reader refuses, as an earlier one took it.
    const xml = invoice(1).replace(/<dCompet>[^<]*/, "<dCompet>2026-02-31");
    const sha256 = createHash("sha256").update(xml).digest("hex");
    await f.t.run(async (ctx) => {
      const [artifact] = await ctx.db.query("documentArtifacts").take(1);
      const storageId = await ctx.storage.store(new Blob([xml]));
      await ctx.db.patch("documentArtifacts", artifact!._id, { storageId, sha256 });
      const [evidence] = await ctx.db.query("documentFiscalEvidence").take(1);
      await ctx.db.patch("documentFiscalEvidence", evidence!._id, {
        originalSha256: sha256,
        snapshot: evidence!.snapshot!.replaceAll(evidence!.originalSha256, sha256),
      });
    });
    const { organizationId, companyId } = f.scope;
    const where = { organizationId, companyId, environment: "sandbox" as const };
    const client = await person(f.t, organizationId, "owner");
    const situation = async () => {
      const doc = (await f.t.run((ctx) => ctx.db.get("fiscalDocuments", note!._id)))!;
      await f.t.action(internal.documentProjectionWorker.rebuild, {
        documentId: doc._id,
        generation: doc.projectionGeneration!,
      });
      return (await f.t.run((ctx) => ctx.db.get("fiscalDocuments", note!._id)))!;
    };
    expect((await situation()).fiscalSituation).toMatchObject({ reportedStatus: "authorized" });

    const { operationId } = await client.mutation(api.documents.reprocess, {
      ...where,
      documentId: note!._id,
      key: "reler-recusada",
    });
    expect(JSON.parse((await run(f.t, operationId)).response!)).toMatchObject({
      code: "NFSE_INVALID",
    });
    expect(await situation()).toMatchObject({
      publishedVersionId: note!.publishedVersionId,
      fiscalSituation: { reportedStatus: "authorized" },
    });

    // Asked to check the original, the projection shows the two readings instead of choosing one.
    await client.mutation(api.documents.rebuild, { ...where, documentId: note!._id });
    expect(await situation()).toMatchObject({
      projectionState: "ready",
      publishedVersionId: note!.publishedVersionId,
      fiscalSituation: {
        reportedStatus: "conflict",
        conflicts: [`PROCESSING_DISAGREEMENT:${sha256}`],
      },
    });
  });

  it("reler a nota guardada dá o mesmo resultado, sem document.updated", async () => {
    const f = await sandbox();
    await f.answer(pages(1, 1));
    await f.step();
    await processEnvelopes(f.t);
    const { organizationId, companyId } = f.scope;
    const client = await person(f.t, organizationId, "owner");
    const [note] = await documents(f.t);
    const { operationId } = await client.mutation(api.documents.reprocess, {
      organizationId,
      companyId,
      environment: "sandbox",
      documentId: note!._id,
      key: "reler",
    });
    expect((await run(f.t, operationId)).state).toBe("succeeded");
    const { versions, updated } = await f.t.run(async (ctx) => ({
      versions: await ctx.db.query("documentVersions").take(5),
      updated: (await ctx.db.query("outboxEvents").take(20)).filter(
        (event) => event.type === "document.updated",
      ),
    }));
    expect(versions.map((v) => [v.code, v.documentId])).toEqual([
      ["IMPORTED", note!._id],
      ["IMPORTED", note!._id],
    ]);
    expect(versions[1]!.publicHash).toBe(versions[0]!.publicHash);
    expect(updated).toEqual([]);
  });

  it.each([
    ["salto de NSU", page([{ nsu: 1 }, { nsu: 2 }, { nsu: 4 }]), "NSU_GAP", 2],
    [
      "registro sem XML legível",
      page([{ nsu: 1 }, { nsu: 2, payload: "AAAA" }, { nsu: 3 }]),
      "ADN_XML_UNREADABLE",
      1,
    ],
  ])(
    "%s para em atenção no último contíguo, e retomar pede a mesma página",
    async (_, bad, code, at) => {
      const f = await sandbox();
      await f.answer(bad);
      await f.step();
      const stopped = await f.nfse();
      expect(stopped).toMatchObject({ state: "attention", code, checkpoint: nsu(at) });
      await f.answer(pages(at + 1, 5));
      await f.resume();
      expect(await f.nfse()).toMatchObject({ state: "active", checkpoint: nsu(5) });
      const batches = await f.t.run((ctx) => ctx.db.query("captureBatches").take(10));
      expect(batches.map((b) => [b.requestNsu, b.mode])).toEqual([
        [nsu(0), "distNSU"],
        [nsu(at), "distNSU"],
      ]);
    },
  );

  it("salto entre páginas e página repetida também param sem avançar", async () => {
    const f = await sandbox();
    await f.answer(pages(1, 2));
    await f.step();
    await f.answer(page([{ nsu: 4 }]));
    await f.step();
    expect(await f.nfse()).toMatchObject({
      state: "attention",
      code: "NSU_GAP",
      checkpoint: nsu(2),
    });
    await f.answer(pages(1, 2));
    await f.resume();
    expect(await f.nfse()).toMatchObject({
      state: "attention",
      code: "REPEATED_NSU",
      checkpoint: nsu(2),
    });
  });

  it("resposta ilegível fica guardada e para; retomar consulta de novo", async () => {
    const f = await sandbox();
    await f.answer({ status: 404, body: "<html>Not Found</html>" });
    await f.step();
    const stopped = await f.nfse();
    expect(stopped).toMatchObject({ state: "attention", code: "SOURCE_RESPONSE_INVALID" });
    expect(await f.t.run((ctx) => ctx.db.query("captureBatches").take(5))).toHaveLength(1);
    await f.answer(pages(1, 1));
    await f.resume();
    expect(await f.nfse()).toMatchObject({ state: "active", checkpoint: nsu(1) });
  });

  it.each([
    [429, "120", 120_000, "ADN_RATE_LIMITED"],
    [503, undefined, 15 * 60_000, "ADN_UNAVAILABLE"],
  ])(
    "%s espera sem avançar, sem gastar tentativa nem outra consulta",
    async (status, retryAfter, wait, code) => {
      const f = await sandbox();
      // More rounds than an operation has attempts: none of them exhausts it.
      for (let round = 0; round < 8; round++) {
        await f.answer({ status, body: "", ...(retryAfter ? { retryAfter } : {}) });
        const op = await f.step();
        expect(op).toMatchObject({ state: "retry_wait", code, uncertain: false });
        expect(op.nextAttemptAt - Date.now()).toBeGreaterThan(wait - 1000);
      }
      expect(await f.nfse()).toMatchObject({ checkpoint: nsu(0), state: "active", code });
      expect(await f.t.run((ctx) => ctx.db.query("captureBatches").take(5))).toEqual([]);
      const failures = await f.t.run((ctx) => ctx.db.query("operationalFailures").take(20));
      expect(new Set(failures.map((row) => row.source))).toEqual(new Set([SERVICE]));
      await f.answer(pages(1, 3));
      await f.step();
      expect(await f.nfse()).toMatchObject({ checkpoint: nsu(3), code: null });
      expect(await usageOf(f.t, "captures")).toHaveLength(1);
    },
  );

  it("o terceiro 401 ou 403 seguido para em atenção e devolve os bytes reservados", async () => {
    const f = await sandbox();
    for (const status of [401, 403]) {
      await f.answer({ status, body: "" });
      expect((await f.step()).state).toBe("retry_wait");
    }
    await f.answer({ status: 401, body: "" });
    await f.step();
    const stopped = await f.nfse();
    expect(stopped).toMatchObject({ state: "attention", code: "ADN_ACCESS_DENIED" });
    // The event says which connection stopped, by the name of its route.
    const events = await f.t.run((ctx) => ctx.db.query("outboxEvents").take(5));
    expect(events.map((row) => JSON.parse(row.body).resource)).toEqual([
      { type: "connection", id: stopped.id, version: stopped.version, service: "nfse" },
    ]);
    expect(await usageOf(f.t, "bytes")).toEqual([]);
    await f.answer(pages(1, 1));
    await f.resume();
    expect(await f.nfse()).toMatchObject({ state: "active", checkpoint: nsu(1) });
  });

  it("desfecho incerto relê a mesma página, com distNSU", async () => {
    const f = await sandbox();
    const token = await claim({ ...f, command: f.nfse as never });
    await f.t.mutation(internal.captureProcessing.prepare, token);
    await f.t.mutation(internal.operations.recordOutcome, {
      ...token,
      outcome: { kind: "uncertain", code: "SOURCE_RESULT_UNCERTAIN" },
    });
    expect(await operation(f.t, token.operationId)).toMatchObject({ uncertain: true });
    await f.answer(pages(1, 2));
    await f.t.mutation(internal.testing.captureProof.allowNow, { streamId: f.view.id });
    await run(f.t, token.operationId);
    expect(await f.nfse()).toMatchObject({ checkpoint: nsu(2), state: "active" });
    const [batch] = await f.t.run((ctx) => ctx.db.query("captureBatches").take(5));
    expect([batch!.mode, batch!.requestNsu]).toEqual(["distNSU", nsu(0)]);
    expect(await usageOf(f.t, "captures")).toHaveLength(1);
  });

  it("retoma da resposta guardada depois de uma queda, e workers concorrentes convergem", async () => {
    const f = await sandbox();
    await f.answer(pages(1, 3));
    const op = await operation(f.t, f.view.operationId);
    vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
    const attempt = { operationId: op._id, generation: op.generation };
    await Promise.all([
      f.t.action(internal.operationWorker.run, attempt),
      f.t.action(internal.operationWorker.run, attempt),
    ]);
    const proof = () => f.t.query(internal.testing.captureProof.inspect, { streamId: f.view.id });
    expect((await proof()).calls).toBe(1);
    expect((await proof()).envelopes.map((e) => e.nsu)).toEqual([nsu(1), nsu(2), nsu(3)]);
    // The next query stores its answer and the worker dies before reading it.
    const token = await claim({ ...f, command: f.nfse as never });
    const input = (await f.t.mutation(internal.captureProcessing.prepare, token))!;
    const { body } = pages(4, 5);
    const rawId = await f.t.run((ctx) => ctx.storage.store(new Blob([body])));
    const { sha256HexSync } = await import("./lib/sha256Node");
    await f.t.mutation(internal.captureProcessing.raw, {
      ...token,
      rawId,
      rawHash: sha256HexSync(new TextEncoder().encode(body)),
      nsu: input.nsu,
      mode: input.mode,
      httpStatus: 200,
    });
    await expireAndRerun(f, token);
    expect((await f.nfse()).checkpoint).toBe(nsu(5));
    expect((await proof()).calls).toBe(1);
  });

  it("recusa CNPJ que o ADN não consulta e transferência entre organizações", async () => {
    const f = await fixture();
    const owner = await human(f.t, f.scope.organizationId, "owner");
    const args = {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox" as const,
      service: SERVICE,
    };
    await expect(
      owner.client.mutation(api.captures.activate, { ...args, transferToken: "x".repeat(32) }),
    ).rejects.toThrow("STREAM_CONFLICT");
    await f.t.run((ctx) =>
      ctx.db.patch("companies", f.scope.companyId, { cnpj: "12ABC34501DE35" }),
    );
    await expect(owner.client.mutation(api.captures.activate, args)).rejects.toThrow(
      "CAPTURE_COMPANY_UNSUPPORTED",
    );
    expect(await f.t.run((ctx) => ctx.db.query("captureStreams").take(5))).toEqual([]);
  });
});

it("Retry-After aceita segundos e data, com piso, teto e padrão", () => {
  const now = Date.UTC(2026, 11, 23, 12);
  expect(retryDelay("120", now)).toBe(120_000);
  expect(retryDelay(new Date(now + 2 * HOUR).toUTCString(), now)).toBe(2 * HOUR);
  expect(retryDelay("0", now)).toBe(60_000);
  expect(retryDelay("999999", now)).toBe(24 * HOUR);
  for (const value of [null, "", "depois"]) expect(retryDelay(value, now)).toBe(15 * 60_000);
});

const nfseSite = {
  ...site,
  FNFE_CAPTURE_FISCAL: undefined,
  FNFE_CAPTURE_TRANSPORT: undefined,
  FNFE_CAPTURE_NFSE_FISCAL: "enabled",
  FNFE_CAPTURE_NFSE_TRANSPORT: "adn",
};
/** The hosted site with only the NFS-e switches, and the company's owner in the console. */
async function hosted(options: { plan?: boolean } = {}) {
  const f = await siteFixture({ released: false, ...options });
  vi.unstubAllEnvs();
  stub(nfseSite);
  const owner = await human(f.t, f.scope.organizationId, "owner");
  const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
  const args = { ...ids, environment: "production" as const, service: SERVICE };
  const enable = (minIntervalHours = 6) =>
    owner.client.mutation(api.nfseCaptureRelease.enable, {
      ...ids,
      minIntervalHours,
      terms: "captura-nfse-sintetica",
    });
  const disable = () => owner.client.mutation(api.nfseCaptureRelease.disable, ids);
  const get = async () => (await owner.client.query(api.captures.get, args))!;
  const activate = () => owner.client.mutation(api.captures.activate, args);
  const control = async (action: "sync" | "pause" | "resume") =>
    owner.client.mutation(api.captures.control, {
      ...args,
      action,
      expectedVersion: (await get()).version,
    });
  const stream = () =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("captureStreams").take(10)).find((row) => row.service === SERVICE),
    );
  const step = async () => {
    const { operationId, nextAllowedAt } = (await stream())!;
    vi.setSystemTime(Math.max(Date.now(), nextAllowedAt));
    return run(f.t, operationId!);
  };
  const transport = vi.spyOn(certificateRuntime, "transportWithCertificate");
  const answer = (value: { status: number; body: string; retryAfter?: string }) =>
    transport.mockResolvedValue({ ...value, body: Buffer.from(value.body) });
  return {
    ...f,
    owner,
    args,
    enable,
    disable,
    get,
    activate,
    control,
    stream,
    step,
    transport,
    answer,
  };
}
const production = (from: number, to: number) =>
  page(
    Array.from({ length: to - from + 1 }, (_, i) => ({
      nsu: from + i,
      xml: invoice(from + i, "1"),
    })),
  );

describe("produção no site", () => {
  it("só a empresa liberada consulta, pela rota, CNPJ e intervalo dela", async () => {
    const f = await hosted();
    await expect(f.activate()).rejects.toThrow("NOT_FOUND");
    expect(await f.stream()).toBeFalsy();
    await f.enable();
    await f.activate();
    f.answer(production(1, 2));
    await f.step();
    expect(f.transport.mock.calls[0]![2]).toMatchObject({
      url: "https://adn.nfse.gov.br/contribuintes/DFe/0?cnpjConsulta=00000000000191",
      allowedOrigins: ["https://adn.nfse.gov.br"],
    });
    const stream = (await f.stream())!;
    expect(stream).toMatchObject({ checkpoint: nsu(2), state: "active" });
    expect(stream.nextAllowedAt - Date.now()).toBeGreaterThan(6 * HOUR - 1000);
    // The person started it; from here on the company's release authorizes it.
    const next = await operation(f.t, stream.operationId!);
    expect(next.sourceMembershipId).toBeUndefined();
    expect(next.sourceNfseCaptureReleaseId).toBeDefined();
    // The company is a party of none of them: the queue of its own A1 is what ties them to it.
    expect(await processEnvelopes(f.t)).toEqual(["IMPORTED", "IMPORTED"]);
    expect((await documents(f.t)).map((d) => [d.environment, d.tpAmb])).toEqual([
      ["production", "1"],
      ["production", "1"],
    ]);
  });

  it("retirada barra a consulta, conserva a leitura e religar retoma do último NSU", async () => {
    const f = await hosted();
    await f.enable();
    await f.activate();
    f.answer(production(1, 2));
    await f.step();
    const queued = (await f.stream())!.operationId!;
    await f.disable();
    expect(await f.stream()).toMatchObject({
      state: "paused",
      code: "CAPTURE_RELEASE_WITHDRAWN",
      checkpoint: nsu(2),
    });
    expect(["paused", "cancelled"]).toContain((await operation(f.t, queued)).state);
    // What was received before the withdrawal still becomes a document and is still read.
    expect(await processEnvelopes(f.t)).toEqual(["IMPORTED", "IMPORTED"]);
    const { environment, organizationId, companyId } = f.args;
    const listed = await f.owner.client.query(api.documents.list, {
      organizationId,
      companyId,
      environment,
      cursor: null,
      limit: 10,
    });
    expect(listed.page).toHaveLength(2);
    // And is still exported, with the XML the ADN delivered.
    const job = await f.owner.client.mutation(api.exports.create, {
      organizationId,
      environment,
      selection: {
        kind: "document",
        companyId,
        documentId: listed.page[0]!.id as Id<"fiscalDocuments">,
      },
      key: "exporta-capturada",
    });
    await f.t.action(internal.exportWorker.run, { exportId: job.id, sequence: 0 });
    const exported = await f.t.run(async (ctx) => {
      const [part] = await ctx.db.query("exportParts").take(1);
      return (await ctx.storage.get(part!.storageId))!.arrayBuffer();
    });
    const original = gunzipSync(Buffer.from(exported))
      .toString()
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; content?: string })
      .find((row) => row.type === "original");
    expect(Buffer.from(original!.content!, "base64").toString()).toContain("<NFSe");
    expect((await f.get()).checkpoint).toBe(nsu(2));
    await expect(f.control("resume")).rejects.toThrow("NOT_FOUND");
    expect(f.transport).toHaveBeenCalledTimes(1);
    await f.enable();
    await f.control("resume");
    f.answer(production(3, 3));
    await f.step();
    expect(f.transport.mock.calls[1]![2]).toMatchObject({
      url: expect.stringContaining("/contribuintes/DFe/2?"),
    });
    expect((await f.stream())!.checkpoint).toBe(nsu(3));
  });

  it("recusa só da captura de NFS-e conta no aviso, é listada e se reprocessa, também retirada (#1131)", async () => {
    const f = await hosted();
    const { organizationId, companyId, environment } = f.args;
    const where = { organizationId, companyId, environment };
    const granted = { companyId };
    const operator = await person(f.t, organizationId, "operator", granted);
    const viewer = await person(f.t, organizationId, "viewer", granted);
    const developer = await person(f.t, organizationId, "developer", granted);
    await expect(viewer.query(api.documents.unclassifiedCount, where)).rejects.toThrow("NOT_FOUND");
    await f.enable();
    await f.activate();
    // One invoice of the queue and one of the other environment, which the reader refuses.
    f.answer(
      page([
        { nsu: 1, xml: invoice(1, "1") },
        { nsu: 2, xml: invoice(2, "2") },
      ]),
    );
    await f.step();
    expect(await processEnvelopes(f.t)).toEqual(["IMPORTED", "IDENTITY_INVALID"]);
    // The NF-e capture was never released: only the NFS-e one opened Produção.
    expect(
      await viewer.query(api.captureRelease.status, { organizationId, companyId }),
    ).toMatchObject({ state: "none" });
    const seen = async (client: typeof viewer) => ({
      served: await client.query(api.documents.served, where),
      count: (await client.query(api.documents.unclassifiedCount, where)).count,
      codes: (
        await client.query(api.documents.unclassified, { ...where, cursor: null, limit: 5 })
      ).page.map((file) => file.code),
      canRead: await client.query(api.refusalReprocess.canRead, where),
      canRequest: await client.query(api.refusalReprocess.canRequest, where),
    });
    const listed = { served: true, count: 1, codes: ["IDENTITY_INVALID"], canRead: true };
    for (const withdrawn of [false, true]) {
      if (withdrawn) await f.disable();
      expect(await seen(f.owner.client)).toEqual({ ...listed, canRequest: true });
      expect(await seen(operator)).toEqual({ ...listed, canRequest: true });
      expect(await seen(viewer)).toEqual({ ...listed, canRequest: false });
      await expect(developer.query(api.documents.unclassifiedCount, where)).rejects.toThrow(
        "SCOPE_DENIED",
      );
    }
    // A refusal the reader could now accept goes through the whole reprocessing.
    await f.t.run(async (ctx) => {
      const versions = await ctx.db.query("documentVersions").take(10);
      const refused = versions.find((version) => version.code === "IDENTITY_INVALID")!;
      await ctx.db.patch("documentVersions", refused._id, {
        code: "XML_SCHEMA_UNSUPPORTED",
        parserVersion: "nfse-nacional-parser/0",
      });
    });
    await expect(viewer.mutation(api.refusalReprocess.request, where)).rejects.toThrow(
      "SCOPE_DENIED",
    );
    const { operationId } = await operator.mutation(api.refusalReprocess.request, where);
    for (let n = 0; n < 5 && (await operation(f.t, operationId)).state !== "succeeded"; n++)
      await run(f.t, operationId);
    const child = await f.t.run(async (ctx) =>
      (await ctx.db.query("idempotencyRecords").take(50)).find((row) =>
        row.key.startsWith(`${operationId}:`),
      ),
    );
    expect((await run(f.t, child!.operationId)).state).toBe("succeeded");
    expect(await viewer.query(api.refusalReprocess.status, where)).toMatchObject({
      done: true,
      live: false,
      requested: 1,
      stillRefused: 1,
      failed: 0,
    });
  });

  it("sem a chave de transporte ou a do corte, para antes da cota, da janela e do cofre", async () => {
    for (const name of ["FNFE_CAPTURE_NFSE_TRANSPORT", "FNFE_CAPTURE_NFSE_FISCAL"]) {
      vi.unstubAllEnvs();
      stub(development);
      const f = await hosted();
      await f.enable();
      await f.activate();
      vi.stubEnv(name, "disabled");
      const op = await f.step();
      expect(op.state, name).toBe("paused");
      expect((await f.stream())!.lastAttemptAt, name).toBeUndefined();
      expect(await usageOf(f.t, "captures"), name).toEqual([]);
      expect(f.transport, name).not.toHaveBeenCalled();
      f.transport.mockRestore();
    }
  });

  it("a parada geral da NFS-e adia sem gastar cota nem tocar a captura da NF-e", async () => {
    const f = await hosted();
    await f.enable();
    await f.activate();
    const halt = (kind: "halt" | "resume") =>
      f.t.mutation(internal.nfseCaptureRelease.setHalt, {
        kind,
        operator: "ana-freecorps",
        reason: "Parada sintética",
        runId: "1",
        runAttempt: 1,
      });
    await halt("halt");
    const waiting = await f.step();
    expect(waiting).toMatchObject({ state: "retry_wait" });
    expect(await usageOf(f.t, "captures")).toEqual([]);
    expect(f.transport).not.toHaveBeenCalled();
    await halt("resume");
    f.answer(production(1, 1));
    await f.step();
    expect((await f.stream())!.checkpoint).toBe(nsu(1));
  });

  it("o selo em Empresas é um por captura: cada um segue a liberação e a parada da sua (#1133)", async () => {
    const f = await hosted();
    stub({ FNFE_CAPTURE_FISCAL: "enabled", FNFE_CAPTURE_TRANSPORT: "sefaz" });
    const { organizationId, companyId } = f.args;
    const badges = async (client: Pick<typeof f.owner.client, "query"> = f.owner.client) => {
      const page = await client.query(api.companies.list, {
        organizationId,
        contextKey: "k",
        paginationOpts: { numItems: 20, cursor: null },
      });
      const listed = page.page.find((row) => row.id === companyId)!;
      const company = (await client.query(api.companies.get, {
        organizationId,
        companyId,
        contextKey: "k",
      }))!;
      const seen = [listed.fiscalCapture, listed.nfseCapture];
      // The list and the company's page say the same.
      expect([company.fiscalCapture, company.nfseCapture]).toEqual(seen);
      return seen;
    };
    const stop = {
      operator: "ana-freecorps",
      reason: "Parada sintética",
      runId: "1",
      runAttempt: 1,
    };
    const patch = async (fields: Partial<Doc<"captureStreams">>) => {
      const { _id } = (await f.stream())!;
      await f.t.run((ctx) => ctx.db.patch("captureStreams", _id, fields));
    };
    expect(await badges()).toEqual([null, null]);
    // Only the NFS-e.
    await f.enable();
    expect(await badges()).toEqual([null, "not-started"]);
    await f.activate();
    expect(await badges()).toEqual([null, "active"]);
    // Both, each with its own situation: the stopped one is named, the other stays as it is.
    await f.setRelease(true);
    expect(await badges()).toEqual(["not-started", "active"]);
    await f.owner.client.mutation(api.captures.activate, { ...f.args, service: undefined });
    await patch({ state: "attention", code: "NSU_GAP" });
    expect(await badges()).toEqual(["active", "attention"]);
    // The Início says the same capture is in attention, and only it.
    const alerts = await f.owner.client.query(api.consoleHome.alerts, {
      organizationId,
      monthStart: Date.now() - HOUR,
      asOf: Date.now(),
      contextKey: "k",
    });
    expect(
      alerts.pending
        .filter((item) => item.kind.startsWith("capture"))
        .map((item) => [item.kind, item.service]),
    ).toEqual([["capture-attention", SERVICE]]);
    // The general stop of one capture never marks the other; an attention stays an attention.
    await f.t.mutation(internal.nfseCaptureRelease.setHalt, { ...stop, kind: "halt" });
    expect(await badges()).toEqual(["active", "attention"]);
    await patch({ state: "active", code: undefined });
    expect(await badges()).toEqual(["active", "halted"]);
    await f.t.mutation(internal.nfseCaptureRelease.setHalt, { ...stop, kind: "resume" });
    await patch({ state: "paused" });
    expect(await badges()).toEqual(["active", "paused"]);
    // Who reads the captures sees both; the developer, neither.
    const viewer = await person(f.t, organizationId, "viewer", { companyId });
    expect(await badges(viewer)).toEqual(["active", "paused"]);
    const developer = await person(f.t, organizationId, "developer", { companyId });
    expect(await badges(developer)).toEqual([null, null]);
    // The general cut of one, then its withdrawal by the company: no badge, and the other stays.
    vi.stubEnv("FNFE_CAPTURE_NFSE_FISCAL", undefined);
    expect(await badges()).toEqual(["active", null]);
    vi.stubEnv("FNFE_CAPTURE_NFSE_FISCAL", "enabled");
    await f.disable();
    expect(await badges()).toEqual(["active", null]);
    // Suspended by the Freecorps, it is not a badge either, and the Início has no pending item.
    await f.enable();
    expect(await badges()).toEqual(["active", "paused"]);
    await f.t.mutation(internal.nfseCaptureRelease.set, {
      organizationId,
      companyId,
      ...stop,
      kind: "emergency_withdraw",
    });
    expect(await badges()).toEqual(["active", null]);
    // Only the NF-e off: the NFS-e keeps its badge.
    await f.t.mutation(internal.nfseCaptureRelease.set, {
      organizationId,
      companyId,
      ...stop,
      kind: "unblock",
    });
    await f.enable();
    await f.setRelease(false);
    expect(await badges()).toEqual([null, "paused"]);
  });

  it("o cofre só abre com a finalidade da NFS-e, e o teto por hora é dela", async () => {
    const f = await hosted();
    await f.enable();
    await f.activate();
    const token = await f.claim((await f.stream())!.operationId!);
    expect(await f.t.mutation(internal.captureProcessing.prepare, token)).not.toBeNull();
    expect(await f.t.mutation(internal.certificateUse.authorize, token)).not.toBeNull();
    const [use] = await f.t.run((ctx) => ctx.db.query("certificateAudit").take(5));
    expect(use).toMatchObject({ action: NFSE_SITE_CAPTURE_ACTION, result: "authorized" });
    const { _id, _creationTime, ...row } = use as Doc<"certificateAudit">;
    await f.t.run(async (ctx) => {
      for (let n = 1; n < NFSE_SITE_CAPTURE_HOURLY_LIMIT; n++)
        await ctx.db.insert("certificateAudit", row);
    });
    const op = await operation(f.t, token.operationId);
    const { siteCaptureDecision } = await import("./lib/siteCapture");
    const decision = await f.t.run((ctx) => siteCaptureDecision(ctx, op, op.certificate?.id));
    expect(decision).toMatchObject({ allowed: false, code: "SITE_CAPTURE_HOURLY_LIMIT" });
  });

  it("a liberação da NF-e não abre a NFS-e, nem o contrário", async () => {
    const nfe = await siteFixture();
    const owner = await human(nfe.t, nfe.scope.organizationId, "owner");
    const args = {
      organizationId: nfe.scope.organizationId,
      companyId: nfe.scope.companyId,
      environment: "production" as const,
    };
    stub({ FNFE_CAPTURE_NFSE_FISCAL: "enabled", FNFE_CAPTURE_NFSE_TRANSPORT: "adn" });
    await expect(
      owner.client.mutation(api.captures.activate, { ...args, service: SERVICE }),
    ).rejects.toThrow("NOT_FOUND");
    vi.unstubAllEnvs();
    stub(development);
    const f = await hosted();
    stub({ FNFE_CAPTURE_FISCAL: "enabled", FNFE_CAPTURE_TRANSPORT: "sefaz" });
    await f.enable();
    await expect(
      f.owner.client.mutation(api.captures.activate, { ...f.args, service: undefined }),
    ).rejects.toThrow("NOT_FOUND");
    // With both on, withdrawing one leaves the other's stream running.
    await f.setRelease(true);
    await f.owner.client.mutation(api.captures.activate, { ...f.args, service: undefined });
    await f.activate();
    await f.disable();
    const streams = await f.t.run((ctx) => ctx.db.query("captureStreams").take(5));
    expect(Object.fromEntries(streams.map((s) => [s.service, s.state]))).toEqual({
      "nfe-distribution": "active",
      [SERVICE]: "paused",
    });
  });

  it("a chave de API em Produção controla só a conexão da empresa e do projeto dela", async () => {
    const f = await hosted();
    const call = (action?: Action, keyHash = f.keyHash, expectedVersion?: number) =>
      f.t.mutation(internal.captureRest.dispatch, {
        keyHash,
        environment: "production",
        companyId: f.scope.companyId,
        service: SERVICE,
        ...(action ? { action } : {}),
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      });
    await expect(call("activate")).rejects.toThrow("NOT_FOUND");
    await f.enable();
    // `GET /v1/capabilities` tells the key what this release alone opened.
    const capabilities = () =>
      f.t.query(internal.capabilityRest.authorize, {
        keyHash: f.keyHash,
        environment: "production",
      });
    const opened = await capabilities();
    expect(opened.models).toContain("nfse");
    expect(opened.capabilities).toEqual([
      "companies.read",
      "documents.read",
      "webhooks",
      "connections.read",
      "connections.write",
    ]);
    // The events a destination of this key may subscribe to with this release alone (#1144).
    expect(opened.webhookEvents.filter((event) => event.startsWith("connection."))).toEqual([
      "connection.attention_required",
      "connection.release_withdrawn",
      "connection.history_limited",
    ]);
    const view = JSON.parse(await call("activate")) as View;
    expect(view.state).toBe("active");
    for (const owner of ["project", "organization"] as const) {
      const keyHash = await hashApiKey(await foreignKey(f, owner));
      vi.unstubAllEnvs();
      stub(nfseSite);
      await expect(call("pause", keyHash, view.version), owner).rejects.toThrow("NOT_FOUND");
      // The project granted the company sees that a stream exists only through its own reading.
      if (owner === "organization")
        await expect(call(undefined, keyHash)).rejects.toThrow("NOT_FOUND");
    }
    await f.disable();
    await expect(call("sync")).rejects.toThrow("NOT_FOUND");
    // The withdrawal keeps the integration's reading of the connection.
    expect((await capabilities()).capabilities).toEqual([
      "companies.read",
      "documents.read",
      "connections.read",
    ]);
    expect(JSON.parse(await call())).toMatchObject({ id: view.id, state: "paused" });
  });

  describe("webhooks com uma só captura liberada (#1130, #1134)", () => {
    const CONNECTION_EVENTS = [
      "connection.attention_required",
      "connection.release_withdrawn",
      "connection.history_limited",
    ] as const;
    type Hosted = Awaited<ReturnType<typeof hosted>>;
    const destination = (events: readonly WebhookEventType[]) => ({
      name: "ERP sintético",
      url: "https://receiver.operator.invalid/hook",
      events: [...events],
    });
    /** The integration's project in production, where the destinations are kept. */
    const target = (f: Hosted) => ({
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      projectId: f.scope.projectId,
      environment: "production" as const,
    });
    const create = (f: Hosted, events: readonly WebhookEventType[]) =>
      f.owner.client.mutation(api.webhooks.create, { ...target(f), ...destination(events) });
    const createByKey = async (f: Hosted, events: readonly WebhookEventType[]) =>
      JSON.parse(
        await f.t.mutation(internal.webhookRest.dispatch, {
          keyHash: f.keyHash,
          environment: "production",
          path: "/v1/webhook-endpoints",
          search: "",
          method: "POST",
          key: "",
          body: JSON.stringify({ companyId: f.scope.companyId, ...destination(events) }),
        }),
      ) as { endpoint: { id: Id<"webhookEndpoints"> } };
    /** The event of a connection of `service`, as its stream would emit it. */
    const emit = (
      f: Hosted,
      service: string | undefined,
      key: string,
      type: (typeof CONNECTION_EVENTS)[number] = "connection.attention_required",
    ) =>
      f.t.run((ctx) =>
        emitEvent(ctx, {
          ...target(f),
          type,
          resourceType: "connection",
          resourceId: "conexao-sintetica",
          ...(service ? { service } : {}),
          resourceVersion: 1,
          logicalKey: key,
        }),
      );
    /** Deliveries of each event, by type, in creation order. */
    const deliveries = (f: Hosted) =>
      f.t.run(async (ctx) =>
        Promise.all(
          (await ctx.db.query("webhookDeliveries").take(20)).map(async (row) => ({
            id: row._id,
            endpointId: row.endpointId,
            type: (await ctx.db.get("outboxEvents", row.eventId))!.type,
          })),
        ),
      );
    const claimed = async (f: Hosted, deliveryId: Id<"webhookDeliveries">) =>
      (await f.t.mutation(internal.webhookDelivery.claim, { deliveryId, generation: 1 }))?.event
        .type;
    const only = async () => {
      const f = await hosted();
      stub({ WEBHOOK_MODE: "https", FNFE_WEBHOOK_MASTER_KEY: "ab".repeat(32) });
      return f;
    };

    it("só com a da NFS-e, assina pelo Painel e pela REST e recebe a atenção e a retirada", async () => {
      const f = await only();
      await expect(create(f, CONNECTION_EVENTS)).rejects.toThrow(/NOT_FOUND/);
      await f.enable();
      await f.t.mutation(internal.captureRest.dispatch, {
        keyHash: f.keyHash,
        environment: "production",
        companyId: f.scope.companyId,
        service: SERVICE,
        action: "activate",
      });
      const byPerson = (await create(f, CONNECTION_EVENTS)).endpoint.id;
      const byKey = (await createByKey(f, CONNECTION_EVENTS)).endpoint.id;
      const listed = await f.owner.client.query(api.webhooks.list, target(f));
      expect(listed.map((row) => [row.state, row.refusedEvents])).toEqual([
        ["active", []],
        ["active", []],
      ]);
      f.answer({ status: 401, body: "" });
      for (let n = 0; n < 3; n++) await f.step();
      expect(await f.stream()).toMatchObject({ state: "attention", code: "ADN_ACCESS_DENIED" });
      const attention = await deliveries(f);
      expect(attention.map((row) => row.endpointId).sort()).toEqual([byPerson, byKey].sort());
      expect(await claimed(f, attention[0]!.id)).toBe("connection.attention_required");
      await f.disable();
      const withdrawn = (await deliveries(f)).slice(2);
      expect(withdrawn.map((row) => row.type)).toEqual([
        "connection.release_withdrawn",
        "connection.release_withdrawn",
      ]);
      // Sent after the withdrawal, which cuts every other event.
      expect(await claimed(f, withdrawn[0]!.id)).toBe("connection.release_withdrawn");
      expect(await claimed(f, attention[1]!.id)).toBeUndefined();
    });

    it("cada liberação entrega só os eventos da própria captura", async () => {
      const f = await only();
      await f.enable();
      await create(f, CONNECTION_EVENTS);
      // An event without the service predates the NFS-e connection.
      for (const service of ["nfe", "cte", undefined]) {
        await emit(f, service, `a:${service}`);
        // The notice skips `webhooks:manage` in the environment, never the capture's own release.
        await emit(f, service, `w:${service}`, "connection.release_withdrawn");
      }
      expect(await deliveries(f)).toEqual([]);
      await emit(f, "nfse", "a:nfse");
      expect(await deliveries(f)).toHaveLength(1);

      vi.unstubAllEnvs();
      stub(development);
      const nfe = await only();
      stub({ FNFE_CAPTURE_FISCAL: "enabled", FNFE_CAPTURE_TRANSPORT: "sefaz" });
      await nfe.setRelease(true);
      await create(nfe, CONNECTION_EVENTS);
      await emit(nfe, "nfse", "b:nfse");
      await emit(nfe, "nfse", "w:nfse", "connection.release_withdrawn");
      expect(await deliveries(nfe)).toEqual([]);
      await emit(nfe, "nfe", "b:nfe");
      expect(await deliveries(nfe)).toHaveLength(1);
    });

    const DOCUMENT_EVENTS = ["document.received", "document.updated"] as const;
    /** Three notes captured, the first already a document, with its delivery queued. */
    async function captured() {
      const f = await only();
      await f.enable();
      await f.activate();
      const { endpoint } = await create(f, [...DOCUMENT_EVENTS, "connection.attention_required"]);
      f.answer(production(1, 3));
      await f.step();
      const [first] = await f.t.run((ctx) => ctx.db.query("captureEnvelopes").take(5));
      await run(f.t, first!.operationId!);
      const [pending] = await deliveries(f);
      expect(pending).toMatchObject({ endpointId: endpoint.id, type: "document.received" });
      return { f, endpoint, pending: pending! };
    }
    const delivery = async (f: Hosted, id: Id<"webhookDeliveries">) =>
      (await f.t.run((ctx) => ctx.db.get("webhookDeliveries", id)))!;

    it("retirada a da NFS-e, os documentos já capturados ainda chegam e o destino não muda", async () => {
      const { f, endpoint, pending } = await captured();
      await f.disable();
      // Written before the withdrawal, attempted and retried after it.
      expect(await claimed(f, pending.id)).toBe("document.received");
      expect(
        await f.t.query(internal.webhookDelivery.canSend, {
          deliveryId: pending.id,
          generation: 1,
          endpointVersion: endpoint.version,
          now: Date.now(),
        }),
      ).toBe(true);
      await f.t.mutation(internal.webhookDelivery.outcome, {
        deliveryId: pending.id,
        generation: 1,
        code: "HTTP_RESPONSE",
        status: 503,
        durationMs: 5,
      });
      const waiting = await delivery(f, pending.id);
      expect(waiting).toMatchObject({ state: "retry_wait", generation: 2 });
      vi.setSystemTime(waiting.nextAttemptAt);
      expect(
        await f.t.mutation(internal.webhookDelivery.claim, {
          deliveryId: pending.id,
          generation: 2,
        }),
      ).not.toBeNull();
      // Received before the withdrawal, published after it.
      await processEnvelopes(f.t);
      const published = (await deliveries(f)).slice(1);
      expect(published.map((row) => row.type)).toEqual(["document.received", "document.received"]);
      expect(await claimed(f, published[0]!.id)).toBe("document.received");
      // Frees one of the destination's two sending slots for the last delivery below.
      await f.t.mutation(internal.webhookDelivery.outcome, {
        deliveryId: published[0]!.id,
        generation: 1,
        code: "HTTP_RESPONSE",
        status: 200,
        durationMs: 5,
      });
      expect(await delivery(f, published[0]!.id)).toMatchObject({ state: "delivered" });
      // The console says so; what the destination is stays as it was, but for switching it off.
      const [listed] = await f.owner.client.query(api.webhooks.list, target(f));
      expect(listed).toMatchObject({ state: "active", refusedEvents: [] });
      const { organizationId, projectId } = target(f);
      const granted = await f.owner.client.query(api.projects.companies, {
        organizationId,
        projectId,
        contextKey: "test",
        paginationOpts: { numItems: 10, cursor: null },
      });
      expect(granted.page[0]!.webhookProduction).toBe("nfse_capture_withdrawn");
      await emit(f, "nfse", "d:attention");
      expect(await deliveries(f)).toHaveLength(3);
      await expect(create(f, DOCUMENT_EVENTS)).rejects.toThrow(/NOT_FOUND/);
      const edit = {
        endpointId: endpoint.id,
        expectedVersion: endpoint.version,
        ...destination(endpoint.events),
      };
      const { client } = f.owner;
      for (const refused of [
        () => client.mutation(api.webhooks.update, { ...edit, name: "Outro", active: true }),
        () =>
          client.mutation(api.webhooks.rotate, {
            endpointId: endpoint.id,
            expectedVersion: endpoint.version,
            overlapMs: 0,
          }),
        () =>
          client.mutation(api.webhooks.test, { endpointId: endpoint.id, key: "teste-retirada" }),
        () => f.control("sync"),
      ])
        await expect(refused()).rejects.toThrow("NOT_FOUND");
      await client.mutation(api.webhooks.update, { ...edit, active: false });
      expect(await claimed(f, published[1]!.id)).toBeUndefined();
      expect(await delivery(f, published[1]!.id)).toMatchObject({ code: "ACCESS_REVOKED" });
      await client.mutation(api.webhooks.remove, {
        endpointId: endpoint.id,
        expectedVersion: endpoint.version + 1,
      });
      expect(await f.owner.client.query(api.webhooks.list, target(f))).toEqual([]);
    });

    it.each<[string, (f: Hosted) => Promise<unknown>]>([
      [
        "corte geral da captura de NFS-e",
        async () => vi.stubEnv("FNFE_CAPTURE_NFSE_FISCAL", "disabled"),
      ],
      [
        "captura de NFS-e retirada com a de NF-e liberada",
        async (f) => {
          await f.disable();
          stub({ FNFE_CAPTURE_FISCAL: "enabled" });
          await f.setRelease(true);
        },
      ],
      [
        "só a emissão, já retirada",
        (f) =>
          f.t.run(async (ctx) => {
            const release = (await ctx.db.query("nfseCaptureReleases").first())!;
            await ctx.db.delete("nfseCaptureReleases", release._id);
            await ctx.db.insert("issuanceGates", {
              organizationId: f.scope.organizationId,
              companyId: f.scope.companyId,
              production: false,
              releasedBefore: true,
              actor: "operator:freecorps",
              reason: "Liberação sintética da emissão",
              version: 1,
              updatedAt: Date.now(),
            });
          }),
      ],
    ])("a NFS-e guardada chega com %s", async (_, change) => {
      const { f, pending } = await captured();
      await change(f);
      expect(await claimed(f, pending.id)).toBe("document.received");
    });

    it("sem a captura de NFS-e retirada, ou fora do escopo dela, o documento não chega", async () => {
      type Change = (f: Hosted, documentId: Id<"fiscalDocuments">) => Promise<unknown>;
      const row = (f: Hosted) =>
        f.t.run(async (ctx) => (await ctx.db.query("nfseCaptureReleases").first())!);
      const cases: Record<string, Change> = {
        "nunca liberou": async (f) => {
          const { _id } = await row(f);
          await f.t.run((ctx) => ctx.db.delete("nfseCaptureReleases", _id));
        },
        "só a de NF-e retirada": async (f) => {
          const { _id } = await row(f);
          await f.t.run((ctx) => ctx.db.delete("nfseCaptureReleases", _id));
          await f.setRelease(true);
          await f.setRelease(false);
        },
        "documento de NF-e": (f, id) =>
          f.t.run((ctx) => ctx.db.patch("fiscalDocuments", id, { model: "55" })),
        "documento de outra empresa": (f, id) =>
          f.t.run(async (ctx) => {
            const { _id, _creationTime, ...company } = (await ctx.db.get(
              "companies",
              f.scope.companyId,
            ))!;
            const companyId = await ctx.db.insert("companies", company);
            await ctx.db.patch("fiscalDocuments", id, { companyId });
          }),
        "concessão revogada": (f) =>
          f.t.run(async (ctx) => {
            const grants = await ctx.db.query("projectCompanies").take(5);
            const own = grants.find((grant) => grant.projectId === f.scope.projectId)!;
            await ctx.db.patch("projectCompanies", own._id, { active: false });
          }),
        "liberação de outra organização": async (f) => {
          const { _id } = await row(f);
          vi.unstubAllEnvs();
          stub(development);
          const other = await f.t.mutation(internal.testing.operationProof.prepare, {
            keyHash: "e".repeat(64),
            suffix: crypto.randomUUID(),
          });
          vi.unstubAllEnvs();
          stub({ ...nfseSite, WEBHOOK_MODE: "https" });
          await f.t.run((ctx) =>
            ctx.db.patch("nfseCaptureReleases", _id, { organizationId: other.organizationId }),
          );
        },
      };
      for (const [name, change] of Object.entries(cases)) {
        vi.unstubAllEnvs();
        stub(development);
        const { f, pending } = await captured();
        const [document] = await documents(f.t);
        await f.disable();
        await change(f, document!._id);
        expect(await claimed(f, pending.id), name).toBeUndefined();
        expect(await delivery(f, pending.id), name).toMatchObject({
          state: "paused",
          code: "ACCESS_REVOKED",
        });
      }
    });

    it("a liberação da NFS-e não dispensa o escopo da chave nem abre outros eventos", async () => {
      const f = await only();
      await f.enable();
      await expect(create(f, ["import.completed"])).rejects.toThrow(/NOT_FOUND/);
      await f.t.run(async (ctx) => {
        const key = (await ctx.db.get("apiKeys", f.scope.keyId))!;
        await ctx.db.patch("apiKeys", key._id, {
          scopes: key.scopes.filter((scope) => scope !== "connections:read"),
        });
      });
      await expect(createByKey(f, CONNECTION_EVENTS)).rejects.toThrow(/SCOPE_DENIED/);
      const grant = (await f.t.run((ctx) => ctx.db.query("projectCompanies").take(5))).find(
        (row) => row.projectId === f.scope.projectId,
      )!;
      await create(f, CONNECTION_EVENTS);
      await f.t.run((ctx) =>
        ctx.db.patch("projectCompanies", grant._id, {
          scopes: grant.scopes.filter((scope) => scope !== "connections:read"),
        }),
      );
      await emit(f, "nfse", "c:nfse");
      expect(await deliveries(f)).toEqual([]);
      const [listed] = await f.owner.client.query(api.webhooks.list, target(f));
      expect(listed!.refusedEvents).toEqual([...CONNECTION_EVENTS]);
    });
  });

  /**
   * #1187: `connections:*` serves both captures, each opened by its own release. The key step of
   * the Início must agree with what the REST answers to that key in every state of the releases.
   */
  it.each([
    { scope: "connections:read", withdrawn: true },
    { scope: "connections:write", withdrawn: false },
  ] as const)(
    "o Início conta a chave só com $scope quando a REST de uma das capturas a atende",
    async ({ scope, withdrawn }) => {
      const f = await hosted();
      stub(site);
      await f.t.run((ctx) => ctx.db.patch("apiKeys", f.scope.keyId, { scopes: [scope] }));
      const grant = (await f.t.run((ctx) => ctx.db.query("projectCompanies").take(5))).find(
        (row) => row.projectId === f.scope.projectId,
      )!;
      const allow = (scopes: Doc<"projectCompanies">["scopes"]) =>
        f.t.run((ctx) => ctx.db.patch("projectCompanies", grant._id, { scopes }));
      await allow([scope]);
      const counted = async () => {
        const { tasks } = await f.owner.client.query(api.consoleHome.summary, {
          organizationId: f.scope.organizationId,
          monthStart: Date.now() - HOUR,
          asOf: Date.now(),
          contextKey: "test",
        });
        return tasks.integrate?.steps.find((step) => step.key === "key")?.state === "done";
      };
      const answered = async (service: "nfe-distribution" | typeof SERVICE) => {
        try {
          await f.t.mutation(internal.captureRest.dispatch, {
            keyHash: f.keyHash,
            environment: "production",
            companyId: f.scope.companyId,
            service,
            ...(scope === "connections:write" ? { action: "activate" as const } : {}),
          });
          return true;
        } catch (error) {
          expect(String(error)).toContain("NOT_FOUND");
          return false;
        }
      };
      const state = async () => ({
        home: await counted(),
        nfe: await answered("nfe-distribution"),
        nfse: await answered(SERVICE),
      });
      expect(await state()).toEqual({ home: false, nfe: false, nfse: false });
      await f.enable();
      expect(await state()).toEqual({ home: true, nfe: false, nfse: true });
      await allow(["documents:read"]);
      expect(await state()).toEqual({ home: false, nfe: false, nfse: false });
      await allow([scope]);
      await f.disable();
      expect(await state()).toEqual({ home: withdrawn, nfe: false, nfse: withdrawn });
      await f.setRelease(true);
      expect(await state()).toEqual({ home: true, nfe: true, nfse: withdrawn });
      await f.setRelease(false);
      expect(await state()).toEqual({ home: withdrawn, nfe: withdrawn, nfse: withdrawn });
    },
  );

  it("cota de consultas esgotada pausa e volta sozinha no período seguinte", async () => {
    vi.setSystemTime(Date.UTC(2026, 9, 23, 12));
    const f = await hosted();
    await f.t.mutation(internal.usage.assignPlan, {
      organizationId: f.scope.organizationId,
      name: "Plano sintético",
      startsAt: Date.UTC(2026, 0, 1),
      endsAt: null,
      limits: { imports: null, bytes: 1e12, captures: 1, registry: null, deliveries: null },
      concurrency: 2,
      actor: "test",
      reason: "cota sintética",
      expectedVersion: 1,
    });
    await f.enable();
    await f.activate();
    f.answer(production(1, 1));
    await f.step();
    await f.step();
    const paused = (await f.stream())!;
    expect(paused).toMatchObject({ state: "attention", code: "QUOTA_EXCEEDED" });
    const again = { streamId: paused._id, version: paused.version };
    await f.t.mutation(internal.captureProcessing.resumeEligible, again);
    expect(await f.stream()).toMatchObject({ state: "attention" });
    vi.setSystemTime(Date.UTC(2026, 10, 1));
    await f.t.mutation(internal.captureProcessing.resumeEligible, again);
    f.answer(production(2, 2));
    await f.step();
    expect(await f.stream()).toMatchObject({ state: "active", checkpoint: nsu(2) });
  });

  it("papel sem escrita não controla, e outra organização não lê", async () => {
    const f = await hosted();
    await f.enable();
    const viewer = await person(f.t, f.scope.organizationId, "viewer", {
      companyId: f.scope.companyId,
    });
    await expect(viewer.mutation(api.captures.activate, f.args)).rejects.toThrow("SCOPE_DENIED");
    await f.activate();
    expect(await viewer.query(api.captures.get, f.args)).toMatchObject({ state: "active" });
    vi.unstubAllEnvs();
    stub(development);
    const other = await f.t.mutation(internal.testing.operationProof.prepare, {
      keyHash: "e".repeat(64),
      suffix: crypto.randomUUID(),
    });
    vi.unstubAllEnvs();
    stub(nfseSite);
    const stranger = await human(f.t, other.organizationId, "owner");
    for (const [organizationId, code] of [
      [f.args.organizationId, "ACCESS_DENIED"],
      [other.organizationId, "NOT_FOUND"],
    ] as const)
      await expect(
        stranger.client.query(api.captures.get, { ...f.args, organizationId }),
      ).rejects.toThrow(code);
  });
});
