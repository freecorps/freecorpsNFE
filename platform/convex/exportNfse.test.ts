/// <reference types="vite/client" />
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  ISSUANCE_SCOPES,
  issuerScope,
  nfseProfile,
  person,
  platformTest,
  syntheticApiKey,
  usePlatformEnvironment,
  type PlatformTest,
} from "../../tests/helpers/platform";
import { hashApiKey } from "./lib/apiKeyCrypto";
import type { IssuanceInput } from "./lib/issuanceValues";

/**
 * Lote dos XMLs das NFS-e emitidas numa competência (#746), sobre o transporte simulado do
 * sandbox. Empresas, CNPJ, tomadores e valores são sintéticos; nada aqui prova autorização.
 */
const NOW = Date.UTC(2026, 9, 8, 15); // 08/10/2026 12:00 em Brasília
usePlatformEnvironment({
  siteUrl: "http://localhost:5202",
  convexSiteUrl: "http://127.0.0.1:3262",
  secret: "synthetic-nfse-export",
  now: NOW,
});
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function fixture(t = platformTest()) {
  const scope = await issuerScope(t, {
    keyHash: await hashApiKey(syntheticApiKey("n")),
    kind: "declared",
    grantScopes: ISSUANCE_SCOPES,
    keyScopes: [],
  });
  await nfseProfile(t, scope);
  const owner = await person(t, scope.organizationId, "owner");
  const where = {
    organizationId: scope.organizationId,
    companyId: scope.companyId,
    environment: "sandbox" as "sandbox" | "production",
  };
  return { t, scope, where, owner };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Client = Fixture["owner"];
type Where = Fixture["where"];

const domestic = (overrides: Partial<IssuanceInput> = {}): IssuanceInput => ({
  activityCode: "licenca",
  competence: "2026-10",
  issuerEmail: "fiscal@prestador.example",
  market: "domestic",
  taker: {
    kind: "national",
    document: "11.444.777/0001-61",
    name: "Tomador Sintético Ltda",
    address: {
      municipalityCode: "3550308",
      postalCode: "01001-000",
      street: "Praça da Sé",
      number: "100",
      district: "Sé",
    },
  },
  description: "Licença de uso de software",
  amount: { currency: "BRL", value: "1000.10" },
  issRate: "2.5",
  issWithheld: false,
  ...overrides,
});
const exported = (): IssuanceInput => ({
  activityCode: "licenca",
  competence: "2026-10",
  issueDate: "2026-10-05",
  issuerEmail: "fiscal@prestador.example",
  market: "export",
  taker: {
    kind: "foreign",
    nifAbsence: 2,
    name: "Example Grocery LLC",
    address: {
      country: "US",
      city: "San Francisco",
      postalCode: "94105",
      state: "CA",
      street: "Market St",
      number: "548",
      district: "SoMa",
    },
  },
  description: "Software subscription, October 2026",
  amount: { currency: "USD", value: "1000.00" },
  issWithheld: false,
});

function code(promise: Promise<unknown>) {
  return promise.then(
    () => "OK",
    (error: { data?: { code?: string } }) => error.data?.code ?? "ERROR",
  );
}
async function issue(f: Fixture, key: string, input = domestic(), where: Where = f.where) {
  const { issuanceId } = await f.owner.mutation(api.issuanceConsole.request, {
    ...where,
    idempotencyKey: key,
    input,
  });
  return issuanceId as Id<"issuances">;
}
async function drive(t: PlatformTest, issuanceId: Id<"issuances">, cancellation = false) {
  const operationId = await t.run(async (ctx) => {
    const row = (await ctx.db.get("issuances", issuanceId))!;
    if (!cancellation) return row.operationId;
    return (await ctx.db.get("issuanceCancellations", row.cancellationId!))!.operationId;
  });
  for (let i = 0; i < 4; i++) {
    const op = (await t.run((ctx) => ctx.db.get("operations", operationId)))!;
    if (!["queued", "retry_wait", "reconciling"].includes(op.state)) break;
    vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
    await t.action(internal.operationWorker.run, { operationId, generation: op.generation });
  }
}
async function cancel(f: Fixture, issuanceId: Id<"issuances">, key: string) {
  await f.owner.mutation(api.issuanceConsole.cancel, {
    ...f.where,
    idempotencyKey: key,
    issuanceId,
    reasonCode: "1",
    reason: "Serviço emitido em duplicidade",
  });
}
const request = (client: Client, where: Where, competence: string, key = `lote-${competence}`) =>
  client.mutation(api.exports.create, {
    organizationId: where.organizationId,
    environment: where.environment,
    key,
    selection: { kind: "nfse-competence", companyId: where.companyId, competence },
  });
async function finish(t: PlatformTest, id: Id<"documentExports">) {
  for (let n = 0; n < 30; n++) {
    const job = (await t.run((ctx) => ctx.db.get("documentExports", id)))!;
    if (job.state !== "running") return job;
    await t.action(internal.exportWorker.run, { exportId: id, sequence: job.sequence });
  }
  throw new Error("A exportação não terminou");
}
async function files(t: PlatformTest, client: Client, id: Id<"documentExports">) {
  const parts = await client.query(api.exports.parts, {
    exportId: id,
    paginationOpts: { numItems: 50, cursor: null },
  });
  const out = [];
  for (const part of parts.page) {
    const { token } = await client.mutation(api.exportDownloads.ticket, { partId: part.id });
    const response = await t.fetch("/v1/export-download", {
      headers: { "X-Download-Token": token },
    });
    expect(response.status).toBe(200);
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(sha256(bytes)).toBe(part.sha256);
    out.push({ ...part, bytes, type: response.headers.get("Content-Type") });
  }
  return out;
}
const xmlOf = async (t: PlatformTest, issuanceId: Id<"issuances">, kind: string) =>
  new Uint8Array(
    await t.run(async (ctx) => {
      const row = (
        await ctx.db
          .query("issuanceArtifacts")
          .withIndex("by_issuanceId_and_kind", (q) =>
            q.eq("issuanceId", issuanceId).eq("kind", kind as "nfse"),
          )
          .collect()
      ).at(-1)!;
      return await (await ctx.storage.get(row.storageId))!.arrayBuffer();
    }),
  );
const keyOf = async (t: PlatformTest, issuanceId: Id<"issuances">) =>
  (await t.run((ctx) => ctx.db.get("issuances", issuanceId)))!.accessKey!;

describe("lote de XMLs das NFS-e por competência", () => {
  it("separa autorizadas, canceladas e pendências, com XML byte a byte e somas exatas", async () => {
    const f = await fixture();
    const first = await issue(f, "a1");
    const second = await issue(f, "a2", domestic({ amount: { currency: "BRL", value: "0.20" } }));
    const foreign = await issue(f, "usd", exported());
    const cancelled = await issue(f, "c1");
    const rejected = await issue(f, "r1", domestic({ description: "Teste [simular:rejeicao]" }));
    // Pedida em outubro, mas da competência de setembro: fica fora do lote de outubro.
    const september = await issue(f, "set", domestic({ competence: "2026-09" }));
    for (const id of [first, second, foreign, cancelled, rejected, september]) await drive(f.t, id);
    await cancel(f, cancelled, "cancelar");
    await drive(f.t, cancelled, true);
    // Pedida e ainda sem resposta do fisco: aparece como pendência.
    const pending = await issue(f, "p1");

    const job = await request(f.owner, f.where, "2026-10");
    // A mesma chave com a mesma seleção devolve o pedido; com outra competência, conflito.
    expect((await request(f.owner, f.where, "2026-10")).id).toBe(job.id);
    expect(await code(request(f.owner, f.where, "2026-09", "lote-2026-10"))).toBe(
      "IDEMPOTENCY_CONFLICT",
    );
    expect((await finish(f.t, job.id)).state).toBe("succeeded");

    const listed = (
      await f.owner.query(api.exports.list, {
        organizationId: f.where.organizationId,
        paginationOpts: { numItems: 10, cursor: null },
      })
    ).page.find((row) => row.id === job.id)!;
    expect(listed.selection).toEqual({
      kind: "nfse-competence",
      companyId: f.where.companyId,
      competence: "2026-10",
    });
    expect(listed.description).toMatchObject({ cnpj: expect.any(String) });
    const usd = await f.t.run(
      async (ctx) => (await ctx.db.get("issuances", foreign))!.exchange!.brlAmount,
    );
    expect(listed.conference).toEqual({
      notes: 6,
      authorized: 3,
      cancelled: 1,
      processing: 1,
      rejected: 1,
      cancellationPending: 0,
      unavailable: 0,
      complete: false,
      totals: expect.arrayContaining([
        { situation: "authorized", currency: "BRL", count: 2, amount: "1000.30", brl: "1000.30" },
        { situation: "authorized", currency: "USD", count: 1, amount: "1000.00", brl: usd },
        { situation: "cancelled", currency: "BRL", count: 1, amount: "1000.10", brl: "1000.10" },
      ]),
    });

    const downloaded = await files(f.t, f.owner, job.id);
    expect(downloaded.map((part) => part.format)).toEqual(["zip", "csv"]);
    expect(downloaded[0]!.type).toBe("application/zip");
    const zip = unzipSync(downloaded[0]!.bytes);
    const name = async (id: Id<"issuances">) => `NFSe_${await keyOf(f.t, id)}`;
    expect(Object.keys(zip).sort()).toEqual(
      [
        `autorizadas/${await name(first)}.xml`,
        `autorizadas/${await name(second)}.xml`,
        `autorizadas/${await name(foreign)}.xml`,
        `canceladas/${await name(cancelled)}.xml`,
        `canceladas/${await name(cancelled)}_evento_cancelamento.xml`,
      ].sort(),
    );
    // O XML preservado, sem reconstrução: os mesmos bytes do armazenamento.
    expect(zip[`autorizadas/${await name(first)}.xml`]).toEqual(await xmlOf(f.t, first, "nfse"));
    expect(zip[`canceladas/${await name(cancelled)}_evento_cancelamento.xml`]).toEqual(
      await xmlOf(f.t, cancelled, "cancel-event"),
    );

    // O BOM fica no arquivo, para a planilha ler UTF-8; o decodificador padrão o removeria.
    const csv = new TextDecoder("utf-8", { ignoreBOM: true }).decode(downloaded[1]!.bytes);
    expect(csv.startsWith("﻿situacao;serie_dps;numero_dps;numero_nfse;chave_acesso")).toBe(true);
    // As linhas das notas vêm antes da linha em branco que abre o resumo.
    const [body = "", summary = ""] = csv.split("\r\n\r\n");
    const lines = body.split("\r\n");
    expect(lines.filter((line) => line.startsWith("Autorizada;"))).toHaveLength(3);
    expect(lines.filter((line) => line.startsWith("Cancelada;"))).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith("Aguardando o fisco;"))).toHaveLength(1);
    expect(lines.find((line) => line.startsWith("Rejeitada;"))).toContain("SIM100");
    expect(summary.split("\r\n")).toContain("Total autorizadas;2;BRL;1000,30;1000,30");
    expect(summary.split("\r\n")).toContain("Lote;incompleto: confira as observações;;;");
    expect(csv).toContain(`USD;1000,00`);
    // Nenhum identificador interno vai para os arquivos.
    expect(csv).not.toMatch(/storageId|issuanceId|_creationTime/);
    void pending;
  });

  it("etapa sem nota da competência libera a reserva de capacidade da etapa", async () => {
    const f = await fixture();
    const job = await request(f.owner, f.where, "2026-08");
    const step = { exportId: job.id, sequence: 0 };
    expect(await f.t.mutation(internal.exports.reservePart, step)).toBe(true);
    // Uma etapa intermediária que não achou nota: nenhum arquivo, o lote continua.
    await f.t.mutation(internal.exports.commit, { ...step, checkpoint: "{}", done: false });
    const events = await f.t.run((ctx) =>
      ctx.db
        .query("capacityEvents")
        .filter((q) => q.eq(q.field("key"), `export:${job.id}:0`))
        .collect(),
    );
    expect(
      events.map((row) => [row.metric, row.state]).sort((a, b) => a.join().localeCompare(b.join())),
    ).toEqual([
      ["exportsBytes", "released"],
      ["temporaryBytes", "released"],
    ]);
  });

  it("competência vazia termina com o relatório e nenhum ZIP", async () => {
    const f = await fixture();
    await drive(f.t, await issue(f, "a1"));
    const job = await request(f.owner, f.where, "2026-08");
    expect((await finish(f.t, job.id)).state).toBe("succeeded");
    const downloaded = await files(f.t, f.owner, job.id);
    expect(downloaded.map((part) => part.format)).toEqual(["csv"]);
    const csv = new TextDecoder().decode(downloaded[0]!.bytes);
    expect(csv).toContain("Notas na competência;0");
    expect(csv).toContain("Lote;completo");
    expect(await code(request(f.owner, f.where, "2026-13", "invalida"))).toBe("INVALID_REQUEST");
  });

  it("percorre várias páginas de emissões sem repetir nem perder nota", async () => {
    const f = await fixture();
    const ids: Id<"issuances">[] = [];
    // Mais de uma página de 25 emissões, todas aguardando o fisco.
    for (let n = 0; n < 31; n++) ids.push(await issue(f, `p${n}`));
    const job = await request(f.owner, f.where, "2026-10");
    expect((await finish(f.t, job.id)).conference).toMatchObject({ notes: 31, processing: 31 });
    const [report] = await files(f.t, f.owner, job.id);
    const rows = new TextDecoder()
      .decode(report!.bytes)
      .split("\r\n")
      .filter((line) => line.startsWith("Aguardando o fisco;1;"));
    expect(new Set(rows.map((line) => line.split(";")[2])).size).toBe(31);
  });

  it("a competência vem da nota, com o mês começando à meia-noite de Brasília", async () => {
    const f = await fixture();
    // 30/09 às 23:59:59.999 em Brasília, ainda setembro: só pode ter competência de setembro.
    vi.setSystemTime(Date.UTC(2026, 9, 1, 2, 59, 59, 999));
    const lastOfSeptember = await issue(f, "s1", domestic({ competence: "2026-09" }));
    // 01/10 à 00:00 em Brasília: primeira nota que a competência de outubro admite.
    vi.setSystemTime(Date.UTC(2026, 9, 1, 3));
    const firstOfOctober = await issue(f, "o1");
    vi.setSystemTime(NOW);
    // Emitida em outubro com competência de setembro: o fechamento de setembro a recebe.
    const late = await issue(f, "s2", domestic({ competence: "2026-09" }));
    for (const id of [lastOfSeptember, firstOfOctober, late]) await drive(f.t, id);

    const keysOf = async (competence: string) => {
      const job = await request(f.owner, f.where, competence);
      expect((await finish(f.t, job.id)).state).toBe("succeeded");
      const [zip] = await files(f.t, f.owner, job.id);
      return Object.keys(unzipSync(zip!.bytes)).sort();
    };
    const path = async (id: Id<"issuances">) => `autorizadas/NFSe_${await keyOf(f.t, id)}.xml`;
    expect(await keysOf("2026-09")).toEqual([await path(lastOfSeptember), await path(late)].sort());
    expect(await keysOf("2026-10")).toEqual([await path(firstOfOctober)]);
  });

  it("divide a etapa pelo tamanho declarado dos XMLs, sem perder nota", async () => {
    const f = await fixture();
    const ids: Id<"issuances">[] = [];
    for (let n = 0; n < 3; n++) ids.push(await issue(f, `g${n}`));
    for (const id of ids) await drive(f.t, id);
    // Três XMLs declarados com 7 MiB não cabem juntos numa etapa de 16 MiB; o tamanho divergente
    // os deixa fora do ZIP, o que basta para observar o corte das etapas.
    await f.t.run(async (ctx) => {
      for (const id of ids) {
        const row = (await ctx.db
          .query("issuanceArtifacts")
          .withIndex("by_issuanceId_and_kind", (q) => q.eq("issuanceId", id).eq("kind", "nfse"))
          .first())!;
        await ctx.db.patch("issuanceArtifacts", row._id, { size: 7 * 1024 * 1024 });
      }
    });
    const job = await request(f.owner, f.where, "2026-10");
    const done = await finish(f.t, job.id);
    expect(done.conference).toMatchObject({ notes: 3, unavailable: 3 });
    const parts = await files(f.t, f.owner, job.id);
    expect(parts.map((part) => part.format)).toEqual(["csv", "csv"]);
    const rows = parts
      .map((part) => new TextDecoder().decode(part.bytes))
      .join("")
      .split("\r\n")
      .filter((line) => line.startsWith("Autorizada;"));
    expect(new Set(rows.map((line) => line.split(";")[2])).size).toBe(3);
  });

  it("cancelada sem o evento ainda entrega o XML da nota e marca o lote incompleto", async () => {
    const f = await fixture();
    const cancelled = await issue(f, "c1");
    await drive(f.t, cancelled);
    await cancel(f, cancelled, "cancelar");
    await drive(f.t, cancelled, true);
    await f.t.run(async (ctx) => {
      const row = (await ctx.db
        .query("issuanceArtifacts")
        .withIndex("by_issuanceId_and_kind", (q) =>
          q.eq("issuanceId", cancelled).eq("kind", "cancel-event"),
        )
        .first())!;
      await ctx.db.delete("issuanceArtifacts", row._id);
    });
    const job = await request(f.owner, f.where, "2026-10");
    expect((await finish(f.t, job.id)).conference).toMatchObject({
      cancelled: 1,
      unavailable: 1,
      complete: false,
    });
    const [zip, report] = await files(f.t, f.owner, job.id);
    const path = `canceladas/NFSe_${await keyOf(f.t, cancelled)}.xml`;
    expect(Object.keys(unzipSync(zip!.bytes))).toEqual([path]);
    const row = new TextDecoder()
      .decode(report!.bytes)
      .split("\r\n")
      .find((line) => line.startsWith("Cancelada;"))!;
    // O XML da nota aparece na coluna do arquivo; a do evento fica vazia.
    expect(row).toContain(`;${path};;XML indisponível`);
  });

  it("sinaliza XML indisponível e deixa a nota fora do ZIP", async () => {
    const f = await fixture();
    const kept = await issue(f, "a1");
    const broken = await issue(f, "a2");
    await drive(f.t, kept);
    await drive(f.t, broken);
    await f.t.run(async (ctx) => {
      const row = (await ctx.db
        .query("issuanceArtifacts")
        .withIndex("by_issuanceId_and_kind", (q) => q.eq("issuanceId", broken).eq("kind", "nfse"))
        .first())!;
      await ctx.db.patch("issuanceArtifacts", row._id, { sha256: "0".repeat(64) });
    });
    const job = await request(f.owner, f.where, "2026-10");
    const done = await finish(f.t, job.id);
    expect(done.conference).toMatchObject({ authorized: 2, unavailable: 1, complete: false });
    const [zip, report] = await files(f.t, f.owner, job.id);
    expect(Object.keys(unzipSync(zip!.bytes))).toEqual([
      `autorizadas/NFSe_${await keyOf(f.t, kept)}.xml`,
    ]);
    expect(new TextDecoder().decode(report!.bytes)).toContain(
      "XML indisponível: confira as colunas dos arquivos",
    );
  });
});

describe("acesso ao lote de NFS-e", () => {
  it("leitor da empresa exporta; developer, sem acesso à empresa e chave de API não", async () => {
    const f = await fixture();
    await drive(f.t, await issue(f, "a1"));
    const viewer = await person(f.t, f.where.organizationId, "viewer", {
      companyId: f.where.companyId,
    });
    const developer = await person(f.t, f.where.organizationId, "developer", {
      companyId: f.where.companyId,
    });
    const outsider = await person(f.t, f.where.organizationId, "operator");
    expect(await code(request(developer, f.where, "2026-10"))).toBe("SCOPE_DENIED");
    expect(await code(request(outsider, f.where, "2026-10"))).toBe("NOT_FOUND");
    const job = await request(viewer, f.where, "2026-10");
    expect((await finish(f.t, job.id)).state).toBe("succeeded");
    // A exportação é de quem pediu: outro membro não vê partes nem pede ticket.
    expect(
      await code(
        f.owner.query(api.exports.parts, {
          exportId: job.id,
          paginationOpts: { numItems: 10, cursor: null },
        }),
      ),
    ).toBe("NOT_FOUND");
    // A API REST só aceita exportação de documento: a chave não pede o lote.
    const secret = syntheticApiKey("n");
    const response = await f.t.fetch("/v1/exports", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "X-Environment": "sandbox",
        "Content-Type": "application/json",
        "Idempotency-Key": "rest-lote",
      },
      body: JSON.stringify({ companyId: f.where.companyId, competence: "2026-10" }),
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it("acesso retirado antes da geração falha o lote; depois, invalida partes e download", async () => {
    const f = await fixture();
    await drive(f.t, await issue(f, "a1"));
    const viewer = await person(f.t, f.where.organizationId, "viewer", {
      companyId: f.where.companyId,
    });
    const revoke = () =>
      f.t.run(async (ctx) => {
        const grant = (await ctx.db
          .query("companyGrants")
          .withIndex("by_companyId_and_membershipId", (q) =>
            q.eq("companyId", f.where.companyId).eq("membershipId", viewer.membershipId),
          )
          .unique())!;
        await ctx.db.patch("companyGrants", grant._id, { active: false });
      });
    const ready = await request(viewer, f.where, "2026-10", "antes");
    await finish(f.t, ready.id);
    const parts = await viewer.query(api.exports.parts, {
      exportId: ready.id,
      paginationOpts: { numItems: 10, cursor: null },
    });
    const { token } = await viewer.mutation(api.exportDownloads.ticket, {
      partId: parts.page[0]!.id,
    });
    const late = await request(viewer, f.where, "2026-10", "depois");
    await revoke();
    expect(
      (await f.t.fetch("/v1/export-download", { headers: { "X-Download-Token": token } })).status,
    ).toBe(404);
    expect(
      await code(viewer.mutation(api.exportDownloads.ticket, { partId: parts.page[0]!.id })),
    ).not.toBe("OK");
    // A etapa recusa antes de ler: nenhuma parte sai, e o Workpool encerra o lote como falha.
    await expect(
      f.t.action(internal.exportWorker.run, { exportId: late.id, sequence: 0 }),
    ).rejects.toThrow("NOT_FOUND");
    expect(
      await f.t.run((ctx) =>
        ctx.db
          .query("exportParts")
          .withIndex("by_exportId_and_sequence", (q) => q.eq("exportId", late.id))
          .collect(),
      ),
    ).toEqual([]);
    // Retirado entre a leitura e a publicação, o commit falha o lote sem publicar a parte.
    // Duas admissões por minuto por organização: a terceira espera o minuto seguinte.
    vi.setSystemTime(Date.now() + 61_000);
    const raced = await request(f.owner, f.where, "2026-10", "corrida");
    const read = await f.t.query(internal.exportNfse.read, {
      exportId: raced.id,
      sequence: 0,
      now: Date.now(),
      cursor: null,
    });
    expect(read.entries).toHaveLength(1);
    await f.t.run((ctx) =>
      ctx.db.patch("memberships", f.owner.membershipId, { role: "developer", version: 2 }),
    );
    const storageId = await f.t.run((ctx) => ctx.storage.store(new Blob(["sintético"])));
    await f.t.mutation(internal.exports.commit, {
      exportId: raced.id,
      sequence: 0,
      checkpoint: "{}",
      done: true,
      report: { storageId, sha256: "0".repeat(64), size: 10 },
    });
    expect(await f.t.run((ctx) => ctx.db.get("documentExports", raced.id))).toMatchObject({
      state: "failed",
      code: "ACCESS_REVOKED",
    });
    expect(await f.t.run(async (ctx) => (await ctx.storage.get(storageId)) === null)).toBe(true);
  });

  it("lê só a empresa e o ambiente pedidos, sem nota de outra empresa ou organização", async () => {
    const f = await fixture();
    await drive(f.t, await issue(f, "a1"));
    // Outra empresa da mesma organização, com a sua própria nota na mesma competência.
    const otherCompany = await f.t.run(async (ctx) => {
      const company = (await ctx.db.get("companies", f.where.companyId))!;
      const { _id, _creationTime, ...fields } = company;
      return ctx.db.insert("companies", { ...fields, cnpj: "11444777000161", name: "Outra" });
    });
    await nfseProfile(f.t, { organizationId: f.where.organizationId, companyId: otherCompany });
    const other = { ...f.where, companyId: otherCompany };
    const foreignNote = await issue(f, "b1", domestic(), other);
    await drive(f.t, foreignNote);
    const job = await request(f.owner, f.where, "2026-10");
    expect((await finish(f.t, job.id)).conference).toMatchObject({ notes: 1, authorized: 1 });
    const [zip] = await files(f.t, f.owner, job.id);
    expect(Object.keys(unzipSync(zip!.bytes))).not.toContain(
      `autorizadas/NFSe_${await keyOf(f.t, foreignNote)}.xml`,
    );
    // Produção exige a liberação da emissão da empresa; o sandbox não a abre.
    expect(
      await code(request(f.owner, { ...f.where, environment: "production" }, "2026-10", "prod")),
    ).not.toBe("OK");
    // Outra organização não seleciona esta empresa.
    const g = await fixture(f.t);
    expect(
      await code(
        g.owner.mutation(api.exports.create, {
          organizationId: g.where.organizationId,
          key: "alheia",
          selection: {
            kind: "nfse-competence",
            companyId: f.where.companyId,
            competence: "2026-10",
          },
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await code(
        g.owner.mutation(api.exports.create, {
          organizationId: f.where.organizationId,
          key: "alheia-2",
          selection: {
            kind: "nfse-competence",
            companyId: f.where.companyId,
            competence: "2026-10",
          },
        }),
      ),
    ).not.toBe("OK");
  });
});
