import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { MANIFEST_TERMS_SHA256, MANIFEST_TERMS_VERSION } from "./lib/manifestationTerms";
import {
  HOUR,
  NOW,
  ask,
  authority,
  awarenessFixture,
  check,
  code,
  installA1,
  look,
  manager,
  operation,
  outcome,
  processDocuments,
  processed,
  refused,
  rowOf,
  runOnce,
  runToEnd,
  sendsOfNote,
  timeout,
  uses,
  type Awareness,
} from "../../tests/helpers/manifestation";
import { fixture as captureFixture } from "../../tests/helpers/captures";
import { distributionXml } from "../../tests/helpers/distribution";
import { fixture as corpus } from "../../tests/helpers/nfe-corpus";
import { archiveCompany, person, signedIn, stubBuildSha } from "../../tests/helpers/platform";
import { development, stub } from "../../tests/helpers/siteCapture";

/**
 * Who may ask for the awareness of a note, and everything that must hold before one is sent
 * (#590). What each send proves is in `manifestationSends.test.ts`.
 */
stubBuildSha("a".repeat(40));
beforeEach(() => {
  vi.useFakeTimers();
  stub(development);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const manifestOperations = (f: Awareness) =>
  f.t.run(async (ctx) =>
    (await ctx.db.query("operations").collect()).filter((op) => op.task.name === "nfe.manifest"),
  );
const patchDocument = (f: Awareness, fields: object) =>
  f.t.run((ctx) => ctx.db.patch("fiscalDocuments", f.document._id, fields));
const halt = (f: Awareness) =>
  f.t.mutation(internal.captureRelease.setHalt, {
    kind: "halt",
    operator: "operador-freecorps",
    reason: "Parada geral sintética do teste",
    runId: "4242",
    runAttempt: 1,
  });
const withoutA1 = (f: Awareness) =>
  f.t.run(async (ctx) => {
    const head = (await ctx.db
      .query("certificateHeads")
      .withIndex("by_companyId", (q) => q.eq("companyId", f.scope.companyId))
      .unique())!;
    await ctx.db.patch("certificateHeads", head._id, { activeId: undefined });
  });
/** The note is due at the end of this day. */
const LAST_DAY = Date.parse("2026-09-22T18:00:00-03:00");
const cancelNote = (f: Awareness, fields: object = {}) =>
  f.t.run(async (ctx) => {
    const { fiscalSituation } = (await ctx.db.get("fiscalDocuments", f.document._id))!;
    await ctx.db.patch("fiscalDocuments", f.document._id, {
      ...fields,
      fiscalSituation: { ...fiscalSituation!, reportedStatus: "cancelled" },
    });
  });

describe("acesso à ciência", () => {
  it("Proprietário e Administrador pedem; os outros papéis leem e não pedem; quem não é membro não vê", async () => {
    const f = await awarenessFixture({ accepted: false });
    const { organizationId, companyId } = f.scope;
    for (const role of ["viewer", "operator", "developer"] as const) {
      const member = await person(f.t, organizationId, role, { companyId });
      const seen = member.query(api.manifestations.get, f.note);
      // The awareness follows the note: who does not read fiscal documents does not read it.
      if (role === "developer") expect(await code(seen)).toBe("SCOPE_DENIED");
      else expect(await seen, role).toMatchObject({ canManage: false, manifestation: null });
      for (const call of [
        member.mutation(api.manifestations.request, f.note),
        member.mutation(api.manifestations.check, f.note),
        member.mutation(api.manifestations.fetchXml, f.note),
        member.mutation(api.manifestations.acceptTerms, {
          ...f.note,
          terms: MANIFEST_TERMS_VERSION,
        }),
      ])
        expect(await code(call), role).toBe("SCOPE_DENIED");
      // Without access to the company there is no note to read.
      const outside = await person(f.t, organizationId, role);
      expect(await code(outside.query(api.manifestations.get, f.note)), role).toBe("NOT_FOUND");
    }
    const stranger = (await signedIn(f.t)).client;
    expect(await code(stranger.query(api.manifestations.get, f.note))).toBe("ACCESS_DENIED");
    expect(await code(stranger.mutation(api.manifestations.request, f.note))).toBe("ACCESS_DENIED");
    expect(await code(f.t.mutation(api.manifestations.request, f.note))).toBe("UNAUTHENTICATED");
    expect(await manifestOperations(f)).toHaveLength(0);

    const admin = await person(f.t, organizationId, "admin");
    await admin.mutation(api.manifestations.acceptTerms, {
      ...f.note,
      terms: MANIFEST_TERMS_VERSION,
    });
    const asked = await admin.mutation(api.manifestations.request, f.note);
    expect(asked.reused).toBe(false);
    expect(await operation(f, asked.operationId!)).toMatchObject({
      task: { name: "nfe.manifest" },
      sourceMembershipId: admin.membershipId,
    });
  });

  it("o proprietário de outra organização não alcança a nota nem trocando a empresa", async () => {
    const f = await awarenessFixture();
    const other = await f.t.run(async (ctx) => {
      const id = await ctx.db.insert("organizations", {
        name: "Outra organização",
        slug: crypto.randomUUID(),
        ownerCount: 1,
        memberCount: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      return id;
    });
    const outsider = await person(f.t, other, "owner");
    for (const organizationId of [f.scope.organizationId, other]) {
      const note = { ...f.note, organizationId };
      for (const call of [
        outsider.query(api.manifestations.get, note),
        outsider.mutation(api.manifestations.request, note),
        outsider.mutation(api.manifestations.check, note),
        outsider.mutation(api.manifestations.fetchXml, note),
      ])
        expect(await code(call)).toMatch(/^(ACCESS_DENIED|NOT_FOUND)$/);
    }
    expect(await manifestOperations(f)).toHaveLength(0);
  });

  it("só Proprietário ou Administrador interrompe, e uma ciência interrompida não se retoma", async () => {
    const f = await awarenessFixture();
    const fisco = authority(processed("135"));
    const id = await ask(f);
    const scope = { companyId: f.scope.companyId };
    const operator = await person(f.t, f.scope.organizationId, "operator", scope);
    const op = await operation(f, id);
    const control = { operationId: id, expectedGeneration: op.generation };
    expect(
      await code(operator.mutation(api.operations.control, { ...control, action: "pause" })),
    ).toBe("SCOPE_DENIED");
    expect(
      await code(f.owner.mutation(api.operations.control, { ...control, action: "retry" })),
    ).toBe("OPERATION_CONFLICT");
    await f.owner.mutation(api.operations.control, { ...control, action: "pause" });
    const stopped = await operation(f, id);
    expect(stopped).toMatchObject({ state: "failed", code: "PAUSED_BY_USER", uncertain: false });
    expect(stopped.recoveryAt).toBeUndefined();
    expect(
      await code(
        f.owner.mutation(api.operations.control, {
          operationId: id,
          action: "retry",
          expectedGeneration: stopped.generation,
        }),
      ),
    ).toBe("OPERATION_CONFLICT");
    expect(fisco.sent).toHaveLength(0);
    // Nothing left, so the note offers a new request at once.
    const again = await ask(f);
    expect(again).not.toBe(id);
    expect((await runToEnd(f, again)).state).toBe("succeeded");
  });

  it("nenhuma integração reserva a ciência, nem com uma chave de escopo suficiente", async () => {
    const f = await awarenessFixture();
    await ask(f);
    const [op] = await manifestOperations(f);
    const reserve = f.t.mutation(internal.operations.reserve, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "production",
      projectId: f.scope.projectId,
      keyHash: f.keyHash,
      key: "integracao",
      task: op!.task,
      request: op!.request,
    });
    expect(await code(reserve)).toBe("INVALID_REQUEST");
  });
});

describe("termos da ciência", () => {
  it("sem o aceite da versão atual nada é pedido; o aceite guarda pessoa, versão e SHA-256 uma vez", async () => {
    const f = await awarenessFixture({ accepted: false });
    expect(await code(ask(f))).toBe("MANIFESTATION_TERMS_REQUIRED");
    const accept = (terms: string) =>
      f.owner.mutation(api.manifestations.acceptTerms, { ...f.note, terms });
    expect(await code(accept("ciencia-operacao-2020-01-01"))).toBe("MANIFESTATION_TERMS_REQUIRED");
    await accept(MANIFEST_TERMS_VERSION);
    await accept(MANIFEST_TERMS_VERSION);
    const rows = await f.t.run((ctx) => ctx.db.query("nfeManifestationTerms").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      companyId: f.scope.companyId,
      membershipId: f.owner.membershipId,
      version: MANIFEST_TERMS_VERSION,
      sha256: MANIFEST_TERMS_SHA256,
    });
    expect((await look(f)).terms.accepted).toMatchObject({ acceptedBy: expect.any(String) });
    await ask(f);
  });
});

describe("condições do pedido", () => {
  it.each<[string, (f: Awareness) => Promise<unknown> | void, string]>([
    [
      "chave da ciência desligada",
      () => void vi.stubEnv("FNFE_MANIFEST_FISCAL", "disabled"),
      "MANIFESTATION_DISABLED",
    ],
    [
      "chave da ciência ausente",
      () => void vi.stubEnv("FNFE_MANIFEST_FISCAL", undefined),
      "MANIFESTATION_DISABLED",
    ],
    [
      "captura de NF-e cortada",
      () => void vi.stubEnv("FNFE_CAPTURE_FISCAL", "disabled"),
      "MANIFESTATION_DISABLED",
    ],
    [
      "transporte da captura cortado",
      () => void vi.stubEnv("FNFE_CAPTURE_TRANSPORT", "disabled"),
      "MANIFESTATION_DISABLED",
    ],
    ["liberação retirada", (f) => f.setRelease(false), "CAPTURE_FISCAL_DENIED"],
    ["parada geral", halt, "CAPTURE_FISCAL_HALTED"],
    ["sem A1", withoutA1, "CERTIFICATE_UNAVAILABLE"],
    ["A1 de outro CNPJ", (f) => installA1(f, 2, "11444777000161"), "CAPTURE_FISCAL_DENIED"],
    [
      "XML completo já recebido",
      (f) => patchDocument(f, { completeness: 2 }),
      "MANIFESTATION_XML_AVAILABLE",
    ],
    ["nota cancelada", (f) => cancelNote(f), "MANIFESTATION_NOT_AUTHORIZED"],
    ["nota emitida pela empresa", (f) => patchDocument(f, { direction: "emitted" }), "NOT_FOUND"],
    ["NFS-e", (f) => patchDocument(f, { model: "nfse" }), "NOT_FOUND"],
    [
      "nota importada",
      (f) =>
        f.t.run(async (ctx) => {
          const [artifact] = await ctx.db.query("documentArtifacts").collect();
          await ctx.db.patch("documentArtifacts", artifact!._id, { captureStreamId: undefined });
        }),
      "MANIFESTATION_NOT_ELIGIBLE",
    ],
    [
      "resumo recebido pela captura de outro CNPJ",
      (f) =>
        f.t.run(async (ctx) => {
          const [stream] = await ctx.db.query("captureStreams").collect();
          await ctx.db.patch("captureStreams", stream!._id, { identity: "11444777000161" });
        }),
      "MANIFESTATION_NOT_ELIGIBLE",
    ],
    [
      "plano vencido",
      (f) =>
        f.t.run(async (ctx) => {
          const [plan] = await ctx.db.query("usagePlans").collect();
          await ctx.db.patch("usagePlans", plan!._id, { endsAt: Date.now() - 1 });
        }),
      "PLAN_INACTIVE",
    ],
  ])("%s: recusa e não cria nada", async (_, change, expected) => {
    const f = await awarenessFixture();
    const fisco = authority(processed("135"));
    await change(f);
    expect(await code(ask(f))).toBe(expected);
    expect(await manifestOperations(f)).toHaveLength(0);
    expect(await f.t.run((ctx) => ctx.db.query("nfeManifestations").collect())).toHaveLength(0);
    expect(fisco.spy).not.toHaveBeenCalled();
  });

  it("no sandbox do site a ação não existe", async () => {
    const f = await awarenessFixture();
    await patchDocument(f, { environment: "sandbox" });
    const note = { ...f.note, environment: "sandbox" as const };
    const owner = await manager(f);
    expect(await owner.query(api.manifestations.get, note)).toMatchObject({ available: false });
    expect(await code(owner.mutation(api.manifestations.request, note))).toBe(
      "MANIFESTATION_DISABLED",
    );
    expect(await manifestOperations(f)).toHaveLength(0);
  });

  it("pedido repetido, concorrente ou de outra pessoa devolve a mesma ciência, também depois de registrada", async () => {
    const f = await awarenessFixture();
    const fisco = authority(processed("135"));
    const admin = await person(f.t, f.scope.organizationId, "admin");
    const asked = await Promise.all([
      f.owner.mutation(api.manifestations.request, f.note),
      f.owner.mutation(api.manifestations.request, f.note),
      admin.mutation(api.manifestations.request, f.note),
    ]);
    expect(new Set(asked.map((a) => a.operationId)).size).toBe(1);
    expect(asked.filter((a) => !a.reused)).toHaveLength(1);
    await runToEnd(f, asked[0]!.operationId!);
    // Answered as it is before any gate: the release and the plan no longer matter.
    await halt(f);
    expect(await f.t.query(internal.operatorSummary.deployment, {})).toMatchObject({
      captureFiscal: "halted",
      manifestFiscal: "halted",
    });
    expect(await f.owner.mutation(api.manifestations.request, f.note)).toEqual({
      operationId: asked[0]!.operationId,
      reused: true,
    });
    expect(await manifestOperations(f)).toHaveLength(1);
    expect(fisco.sent).toHaveLength(1);
    expect((await look(f)).manifestation).toMatchObject({
      outcome: { state: "registered", code: "135" },
      operation: { live: false },
      checkAt: null,
      retryAt: null,
    });
  });
});

describe("o que muda entre o pedido e o envio", () => {
  const demote = (role: "operator" | "viewer") => (f: Awareness) =>
    f.t.run((ctx) => ctx.db.patch("memberships", f.owner.membershipId, { role }));
  const changes: [string, (f: Awareness) => Promise<unknown> | void, string][] = [
    ["papel rebaixado a Operador", demote("operator"), "ACCESS_REVOKED"],
    [
      "pessoa removida",
      (f) =>
        f.t.run((ctx) => ctx.db.patch("memberships", f.owner.membershipId, { state: "removed" })),
      "ACCESS_REVOKED",
    ],
    [
      "chave desligada",
      () => void vi.stubEnv("FNFE_MANIFEST_FISCAL", "disabled"),
      "MANIFESTATION_DISABLED",
    ],
    ["liberação retirada", (f) => f.setRelease(false), "ACCESS_REVOKED"],
    ["parada geral", halt, "CAPTURE_FISCAL_HALTED"],
    ["sem A1", withoutA1, "CERTIFICATE_UNAVAILABLE"],
    [
      "termos de outra versão, mesmo com a atual aceita depois",
      (f) =>
        f.t.run(async (ctx) => {
          const [row] = await ctx.db.query("nfeManifestations").collect();
          await ctx.db.patch("nfeManifestations", row!._id, {
            terms: "ciencia-operacao-2020-01-01",
          });
        }),
      "MANIFESTATION_TERMS_REQUIRED",
    ],
    [
      "XML completo recebido",
      (f) => patchDocument(f, { completeness: 2 }),
      "MANIFESTATION_XML_AVAILABLE",
    ],
    ["nota cancelada", (f) => cancelNote(f), "MANIFESTATION_NOT_AUTHORIZED"],
    [
      "prazo vencido",
      () => void vi.setSystemTime(Date.parse("2026-09-23T00:00:00-03:00")),
      "MANIFESTATION_DEADLINE_PASSED",
    ],
  ];
  it.each(changes)("%s: encerra sem enviar", async (_, change, expected) => {
    const f = await awarenessFixture();
    const fisco = authority(processed("135"));
    vi.setSystemTime(LAST_DAY);
    const id = await ask(f);
    await change(f);
    const done = await runToEnd(f, id);
    expect(done).toMatchObject({ state: "failed", code: expected, uncertain: false });
    expect(done.recoveryAt).toBeUndefined();
    expect(fisco.spy).not.toHaveBeenCalled();
    expect(await outcome(f)).toEqual({ state: "not-sent" });
  });
  it.each(changes)("%s durante a espera de um 108: sem novo envio", async (_, change, expected) => {
    const f = await awarenessFixture();
    const fisco = authority(refused("108"), processed("135"));
    vi.setSystemTime(LAST_DAY);
    const id = await ask(f);
    expect(await runOnce(f, id)).toMatchObject({ state: "retry_wait", code: "108" });
    await change(f);
    expect(await runToEnd(f, id)).toMatchObject({ state: "failed", code: expected });
    expect(fisco.sent).toHaveLength(1);
    expect(await outcome(f)).toEqual({ state: "not-processed", code: "108" });
  });

  it("um minuto antes do prazo ainda envia", async () => {
    const f = await awarenessFixture();
    const fisco = authority(processed("135"));
    vi.setSystemTime(Date.parse("2026-09-22T23:58:00-03:00"));
    expect((await runToEnd(f, await ask(f))).state).toBe("succeeded");
    expect(fisco.sent).toHaveLength(1);
  });

  it.each([
    ["denegada", "2"],
    ["cancelada", "3"],
  ])("um resumo que já diz %s nunca vira evento", async (_, status) => {
    const summary = corpus("summary-authorized")
      .toString()
      .replace("<cSitNFe>1<", `<cSitNFe>${status}<`);
    const f = await awarenessFixture({ summary });
    const fisco = authority(processed("135"));
    expect(await code(ask(f))).toBe("MANIFESTATION_NOT_AUTHORIZED");
    // Even if the projected status missed it, the worker reads the original.
    await patchDocument(f, { fiscalSituation: undefined });
    expect(await runToEnd(f, await ask(f))).toMatchObject({
      state: "failed",
      code: "MANIFESTATION_NOT_AUTHORIZED",
    });
    expect(fisco.spy).not.toHaveBeenCalled();
  });

  it("com resultado incerto, prazo, XML e cancelamento não impedem conferir", async () => {
    const f = await awarenessFixture();
    const fisco = authority(timeout, processed("573"));
    const id = await ask(f);
    await runOnce(f, id);
    await cancelNote(f, { completeness: 2 });
    vi.setSystemTime(Date.parse("2026-10-14T09:00:00-03:00"));
    // Days later the request's own window is over: the operation ends and the note stays uncertain.
    expect(await runToEnd(f, id)).toMatchObject({
      state: "failed",
      code: "MANIFESTATION_ATTEMPTS_EXHAUSTED",
    });
    expect((await look(f)).manifestation).toMatchObject({ outcome: { state: "uncertain" } });
    const { operationId, reused } = await check(f);
    expect(reused).toBe(false);
    expect((await runToEnd(f, operationId as Id<"operations">)).state).toBe("succeeded");
    expect(fisco.sent).toHaveLength(2);
    expect(fisco.sent[1]!.event).toBe(fisco.sent[0]!.event);
    expect(await outcome(f)).toEqual({ state: "already-registered", code: "573" });
  });
});

describe("novo pedido", () => {
  it("depois de um lote recusado espera uma hora, e só então abre outro pedido", async () => {
    const f = await awarenessFixture();
    const fisco = authority(refused("215"), processed("135"));
    const first = await ask(f);
    expect(await runToEnd(f, first)).toMatchObject({ state: "failed", code: "215" });
    expect(fisco.sent).toHaveLength(1);
    expect(await code(ask(f))).toBe("MANIFESTATION_WAIT");
    expect((await look(f)).manifestation!.retryAt).toBe(
      (await sendsOfNote(f))[0]!.startedAt + HOUR,
    );
    vi.setSystemTime(Date.now() + HOUR + 1000);
    const second = await ask(f);
    expect((await runToEnd(f, second)).state).toBe("succeeded");
    expect(await rowOf(f)).toMatchObject({ request: 2, operationId: second });
    // With no send of unknown fate, the second event is a new one.
    expect(fisco.sent[1]!.event).not.toBe(fisco.sent[0]!.event);
  });

  it("uma rejeição fecha a nota: outro clique não abre pedido", async () => {
    const f = await awarenessFixture();
    const fisco = authority(processed("650"));
    const id = await ask(f);
    expect(await runToEnd(f, id)).toMatchObject({ state: "failed", code: "650" });
    vi.setSystemTime(Date.now() + 2 * HOUR);
    expect(await ask(f)).toBe(id);
    expect(await check(f)).toEqual({ operationId: id, reused: true });
    expect(fisco.sent).toHaveLength(1);
  });
});

describe("simulação local", () => {
  it("no perfil local a ciência é simulada, sem certificado e sem nenhuma chamada de rede", async () => {
    vi.setSystemTime(NOW);
    const f = await captureFixture();
    const owner = await person(f.t, f.scope.organizationId, "owner");
    const company = {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox" as const,
    };
    await owner.mutation(api.captures.activate, company);
    const bytes = distributionXml({
      last: 1,
      max: 1,
      envelopes: [{ nsu: 1, xml: corpus("summary-authorized") }],
    });
    const stream = await f.t.run(async (ctx) => (await ctx.db.query("captureStreams").first())!);
    await f.t.mutation(internal.testing.captureProof.set, {
      streamId: stream._id,
      xml: bytes.toString(),
    });
    await runOnce(f, stream.operationId!);
    await processDocuments(f);
    const document = await f.t.run(async (ctx) => (await ctx.db.query("fiscalDocuments").first())!);
    const note = { ...company, documentId: document._id as string };
    const fisco = authority(processed("135"));
    expect(await owner.query(api.manifestations.get, note)).toMatchObject({
      available: true,
      refusal: null,
    });
    // The simulation has no release to check, and `reserve` refuses the archived company all the same.
    await archiveCompany(f.t, f.scope.companyId);
    expect(await owner.query(api.manifestations.get, note)).toMatchObject({
      available: true,
      refusal: "COMPANY_ARCHIVED",
    });
    await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { archivedAt: undefined }));
    await owner.mutation(api.manifestations.acceptTerms, {
      ...note,
      terms: MANIFEST_TERMS_VERSION,
    });
    const { operationId } = await owner.mutation(api.manifestations.request, note);
    expect(await runToEnd(f, operationId!)).toMatchObject({ state: "succeeded", code: "135" });
    expect((await owner.query(api.manifestations.get, note)).manifestation).toMatchObject({
      outcome: { state: "registered", protocol: expect.any(String) },
    });
    const [send] = await sendsOfNote(f);
    expect(send!.event).toContain("<tpAmb>2</tpAmb>");
    expect(fisco.spy).not.toHaveBeenCalled();
    expect(await uses(f)).toEqual([]);
  });
});
