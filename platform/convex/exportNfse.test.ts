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
import { initialNfseCheckpoint, reportHeader, reportRow, reportSummary } from "./lib/nfseExport";
import { issuanceStatus } from "../../apps/console/src/issuance/issuance-status";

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
      paused: 0,
      failed: 0,
      cancellationStopped: 0,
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
    expect(
      csv.startsWith(
        "﻿situacao;serie_dps;numero_dps;numero_nfse;chave_acesso;competencia;data_emissao_dps;",
      ),
    ).toBe(true);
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

  it("separa o que parou na plataforma do que está com o fisco, com os nomes de Emissões (#1514)", async () => {
    const f = await fixture();
    const waiting = await issue(f, "fila");
    const paused = await issue(f, "pausada");
    const failed = await issue(f, "falha");
    const cancelling = await issue(f, "cancelando");
    const cancelPaused = await issue(f, "cancelamento-pausado");
    const cancelFailed = await issue(f, "cancelamento-falho");
    for (const id of [cancelling, cancelPaused, cancelFailed]) {
      await drive(f.t, id);
      await cancel(f, id, `cancelar-${id}`);
    }
    const stop = (id: Id<"issuances">, state: "paused" | "failed") =>
      f.t.run(async (ctx) => {
        const row = (await ctx.db.get("issuances", id))!;
        const cancellation =
          row.cancellationId && (await ctx.db.get("issuanceCancellations", row.cancellationId));
        await ctx.db.patch("operations", (cancellation || row).operationId, { state });
      });
    await stop(paused, "paused");
    await stop(failed, "failed");
    await stop(cancelPaused, "paused");
    await stop(cancelFailed, "failed");

    const job = await request(f.owner, f.where, "2026-10");
    expect((await finish(f.t, job.id)).conference).toMatchObject({
      notes: 6,
      processing: 3,
      paused: 1,
      failed: 1,
      cancellationPending: 3,
      cancellationStopped: 2,
      complete: false,
    });
    const report = (await files(f.t, f.owner, job.id)).find((part) => part.format === "csv")!;
    const [body = "", summary = ""] = new TextDecoder().decode(report.bytes).split("\r\n\r\n");
    const [header = "", ...rows] = body.split("\r\n").map((row) => row.split(";"));
    const row = await f.t.run(async (ctx) => {
      const found: Record<string, string[]> = {};
      for (const [name, id] of Object.entries({
        waiting,
        paused,
        failed,
        cancelling,
        cancelPaused,
        cancelFailed,
      })) {
        const number = String((await ctx.db.get("issuances", id))!.number);
        found[name] = rows.find((cells) => cells[2] === number)!;
      }
      return found;
    });
    const note = header.indexOf("observacao");
    expect(new Set(rows.map((cells) => cells.at(-1)))).toEqual(
      new Set(["Sandbox: sem validade fiscal"]),
    );
    expect(row.waiting![0]).toBe("Aguardando o fisco");
    for (const [name, operationState] of [
      ["paused", "paused"],
      ["failed", "failed"],
    ] as const) {
      expect(row[name]![0]).toBe(
        issuanceStatus({ state: "processing", operationState, cancellation: null }).label,
      );
      expect(row[name]![note]).not.toContain("Aguardando");
    }
    expect(row.cancelling![note]).toBe("Cancelamento aguardando o fisco");
    expect(row.cancelPaused![note]).toBe("Cancelamento pausado");
    expect(row.cancelFailed![note]).toBe("Cancelamento falhou · sem desfecho");
    expect(summary.split("\r\n")).toEqual(
      expect.arrayContaining([
        "Aguardando o fisco;1;;;",
        "Pausadas;1;;;",
        "Falharam · sem desfecho;1;;;",
        "Cancelamentos aguardando o fisco;1;;;",
        "Cancelamentos parados na plataforma;2;;;",
      ]),
    );
  });

  it.each([
    ["sandbox", "Sandbox: sem validade fiscal"],
    ["production", "Produção"],
  ] as const)(
    "o relatório diz o ambiente na última coluna: %s (#1514)",
    async (environment, name) => {
      const f = await fixture();
      await drive(f.t, await issue(f, "a1"));
      // A geração lê só o ambiente do job; a produção fiscal não se abre neste teste.
      const job = await request(f.owner, f.where, "2026-10");
      const { entries } = await f.t.query(internal.exportNfse.read, {
        exportId: job.id,
        sequence: 0,
        now: Date.now(),
        cursor: null,
      });
      const header = reportHeader().split(";");
      expect(header.slice(-2)).toEqual(["observacao", "ambiente"]);
      expect(reportRow(entries[0]!, true, [], environment).split(";")).toHaveLength(header.length);
      expect(reportRow(entries[0]!, true, [], environment).split(";").at(-1)).toBe(name);
      expect(reportSummary(initialNfseCheckpoint().conference, environment)).toContain(
        `Ambiente;${name};;;`,
      );
    },
  );

  it("percorre várias páginas de emissões sem repetir nem perder nota", async () => {
    const f = await fixture();
    const ids: Id<"issuances">[] = [];
    // Mais de uma página de 25 emissões, todas aguardando o fisco.
    for (let n = 0; n < 26; n++) ids.push(await issue(f, `p${n}`));
    const job = await request(f.owner, f.where, "2026-10");
    expect((await finish(f.t, job.id)).conference).toMatchObject({ notes: 26, processing: 26 });
    const [report] = await files(f.t, f.owner, job.id);
    const rows = new TextDecoder()
      .decode(report!.bytes)
      .split("\r\n")
      .filter((line) => line.startsWith("Aguardando o fisco;1;"));
    expect(new Set(rows.map((line) => line.split(";")[2])).size).toBe(26);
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
});
