import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import * as certificateTransport from "./lib/certificateTransport";
import { ISSUANCE_TERMS_VERSION } from "./lib/issuanceTerms";
import type { StripeConnectionConfig } from "./lib/stripeValues";
import {
  companyCommand,
  person,
  stubBuildSha,
  usePlatformEnvironment,
} from "../../tests/helpers/platform";
import {
  NOW,
  authority,
  code,
  fixture,
  json,
  nationalTaker,
} from "../../tests/helpers/issuanceProduction";

/**
 * #1355: a production connection left on while the real issuance was withdrawn does not issue by
 * itself at the next release. It waits for a person, by the hold of the reactivated company
 * (#1040). Releases and withdrawals go through the real functions; the Sefin is replaced and every
 * Stripe event is synthetic.
 */
stubBuildSha("a".repeat(40));
usePlatformEnvironment({
  siteUrl: "http://localhost:5212",
  convexSiteUrl: "http://127.0.0.1:3272",
  secret: "synthetic-stripe-release",
  now: NOW,
});
beforeEach(() => {
  vi.stubEnv("FNFE_WEBHOOK_MASTER_KEY", "ab".repeat(32));
  // No exchange quote: a foreign charge accepted here waits in the queue and sends nothing.
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("no quote in this suite")));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const SECRET = `whsec_${"a1".repeat(16)}`;
const UNCONFIRMED = "STRIPE_CONNECTION_UNCONFIRMED";
const config: StripeConnectionConfig = {
  market: "both",
  domesticActivityCode: "licenca",
  exportActivityCode: "licenca",
  description: "{itens}",
  issRate: "2.5",
  invoices: true,
  checkouts: true,
  foreignWithoutNif: "not_required",
  refundPolicy: "cancel",
};

async function site() {
  const f = await fixture({ profile: { issuerEmail: "fiscal@prestador.example" } });
  const ids = { organizationId: f.scope.organizationId, companyId: f.scope.companyId };
  const session = { companyId: ids.companyId, sessionExpiresAt: NOW + 24 * 3600_000 };
  const owner = await person(f.t, ids.organizationId, "owner", session);
  f.onProduction();
  const enable = () =>
    owner.mutation(api.issuanceFiscal.enable, { ...ids, terms: ISSUANCE_TERMS_VERSION });
  const disable = () => owner.mutation(api.issuanceFiscal.disable, ids);
  const freecorps = (kind: "emergency_withdraw" | "unblock") =>
    f.t.mutation(internal.issuanceFiscal.set, {
      ...ids,
      kind,
      operator: "ana-freecorps",
      reason: "Emergência sintética da emissão",
      runId: "4242",
      runAttempt: 1,
    });
  const connect = async (environment: "sandbox" | "production" = "production") => {
    const { id } = await owner.mutation(api.stripe.createConnection, {
      ...ids,
      projectId: f.scope.projectId,
      environment,
      name: `Loja ${environment}`,
      config,
    });
    await owner.mutation(api.stripe.setSigningSecret, {
      connectionId: id,
      expectedRevision: null,
      secret: SECRET,
    });
    return id;
  };
  const row = (id: Id<"stripeConnections">) =>
    f.t.run(async (ctx) => (await ctx.db.get("stripeConnections", id))!);
  /** Saves the connection as the panel does; `seen` is the version on the person's screen. */
  const save = async (
    id: Id<"stripeConnections">,
    options: { client?: typeof owner; seen?: number; active?: boolean } = {},
  ) => {
    const connection = await row(id);
    return (options.client ?? owner).mutation(api.stripe.updateConnection, {
      connectionId: id,
      expectedVersion: options.seen ?? connection.version,
      name: connection.name,
      config: connection.config,
      active: options.active ?? true,
    });
  };
  const deliver = async (
    id: Id<"stripeConnections">,
    n: number,
    object: object = invoice(n),
    type = "invoice.paid",
  ) => {
    const body = JSON.stringify({
      id: `evt_${type}_${n}`,
      type,
      livemode: true,
      created: Math.floor(Date.now() / 1000) + 1,
      data: { object },
    });
    const at = Math.floor(Date.now() / 1000);
    const v1 = createHmac("sha256", SECRET).update(`${at}.${body}`).digest("hex");
    const response = await f.t.fetch(`/v1/stripe/connections/${id}/events`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": `t=${at},v1=${v1}` },
      body,
    });
    expect(response.status).toBe(200);
    await settle();
    return event(`evt_${type}_${n}`);
  };
  /** Runs the step of the event just scheduled, without reaching the watchdogs of its operation. */
  const settle = async () => {
    vi.advanceTimersByTime(1);
    await f.t.finishInProgressScheduledFunctions();
  };
  const event = (stripeEventId: string) =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("stripeEvents").collect()).find(
        (each) => each.stripeEventId === stripeEventId,
      )!,
    );
  const listed = async () =>
    (
      await owner.query(api.stripe.listConnections, {
        organizationId: ids.organizationId,
        projectId: f.scope.projectId,
        paginationOpts: { numItems: 20, cursor: null },
      })
    ).page;
  const status = (client: typeof owner = owner) => client.query(api.issuanceFiscal.status, ids);
  const held = async () =>
    (await f.t.run((ctx) => ctx.db.query("operationalAudit").collect())).filter(
      (each) => each.action === "stripe.connection_held",
    );
  const retry = (each: Doc<"stripeEvents">) =>
    code(owner.mutation(api.stripe.retryEvent, { eventId: each._id }));
  return {
    ...f,
    ids,
    session,
    owner,
    enable,
    disable,
    freecorps,
    connect,
    row,
    save,
    deliver,
    settle,
    event,
    listed,
    status,
    held,
    retry,
  };
}
type Site = Awaited<ReturnType<typeof site>>;
const invoice = (n: number) => ({
  id: `in_${n}`,
  object: "invoice",
  number: `LOJA-${n}`,
  amount_paid: 30000,
  currency: "cad",
  customer_name: "Example Grocery Inc.",
  customer_email: "billing@grocery.example",
  customer_address: {
    line1: "548 Market St",
    city: "Toronto",
    state: "ON",
    postal_code: "M5V 2T6",
    country: "CA",
  },
  customer_tax_ids: [{ type: "ca_bn", value: "123456789" }],
  lines: { data: [{ description: "Plano sintético" }] },
  payment_intent: `pi_${n}`,
});
const refund = (n: number) => ({
  id: `ch_${n}`,
  object: "charge",
  amount: 30000,
  amount_refunded: 30000,
  currency: "brl",
  refunded: true,
  payment_intent: `pi_${n}`,
});
/** A national charge a person completed, accepted under the release in force: no quote to read. */
async function accepted(f: Site, id: Id<"stripeConnections">, n: number) {
  const { _id } = await f.deliver(id, n, {
    ...invoice(n),
    currency: "brl",
    customer_address: { country: "BR" },
    customer_tax_ids: [],
  });
  const taker = { ...nationalTaker, email: "tomador@example.com" };
  await f.owner.mutation(api.stripe.completeEvent, { eventId: _id, taker });
  await f.settle();
  const event = await f.event(`evt_invoice.paid_${n}`);
  expect(event).toMatchObject({ state: "issued" });
  const issuance = (await f.issuanceRow(event.issuanceId!))!;
  return { event, issuanceId: issuance._id, operationId: issuance.operationId };
}

describe("conexão Stripe ligada durante a retirada da emissão real (#1355)", () => {
  it("na liberação seguinte, a cobrança espera a confirmação de uma pessoa, e nada sai em lote", async () => {
    const f = await site();
    // The municipality's adhesion is read by the certificate; unread, nothing here depends on it.
    vi.spyOn(certificateTransport, "certificateRequest").mockRejectedValue(new Error("offline"));
    await f.enable();
    const id = await f.connect();
    expect(await f.deliver(id, 1)).toMatchObject({ state: "issued" });
    await f.disable();
    expect((await f.row(id)).awaitingConfirmationAt).toBeUndefined();
    const refused = await f.deliver(id, 2);
    expect(refused).toMatchObject({ state: "failed", code: "ISSUANCE_PRODUCTION_DISABLED" });
    await f.enable();
    const waiting = await f.deliver(id, 3);
    expect(waiting).toMatchObject({ state: "failed", code: UNCONFIRMED });
    expect(await f.listed()).toMatchObject([
      { active: true, state: "needs_confirmation", reactivated: false, releasedAgain: true },
    ]);
    // Neither the new charge nor the one of the withdrawal is released before the confirmation.
    expect([await f.retry(refused), await f.retry(waiting)]).toEqual([UNCONFIRMED, UNCONFIRMED]);
    expect((await f.rows()).issuances).toHaveLength(1);

    await f.save(id);
    expect(await f.listed()).toMatchObject([{ state: "active", releasedAgain: false }]);
    await f.settle();
    expect((await f.rows()).issuances).toHaveLength(1);
    expect(await f.deliver(id, 4)).toMatchObject({ state: "issued" });
    expect([await f.retry(refused), await f.retry(waiting)]).toEqual(["OK", "OK"]);
    await f.settle();
    expect((await f.rows()).issuances).toHaveLength(4);
  });

  it("a emissão aceita antes da retirada e ainda não enviada não sai pela liberação nova", async () => {
    const f = await site();
    await f.enable();
    const id = await f.connect();
    const { event, issuanceId, operationId } = await accepted(f, id, 1);
    await f.disable();
    await f.enable();
    const fake = authority(f);
    fake.track(issuanceId);
    await f.drive(operationId, 3);
    expect(fake.calls()).toEqual([]);
    // As if the attempt had come during the withdrawal: refused for good, and released by a person.
    expect(await f.issuanceRow(issuanceId)).toMatchObject({
      state: "rejected",
      code: "ISSUANCE_TRANSPORT_DISABLED",
    });
    expect(await f.retry(event)).toBe(UNCONFIRMED);
    await f.save(id);
    expect(await f.retry(event)).toBe("OK");
  });

  it.each(["confirmada", "desligada e religada"])(
    "a emissão ainda não enviada também não sai sozinha com a conexão já %s",
    async (how) => {
      const f = await site();
      await f.enable();
      const id = await f.connect();
      const { event, issuanceId, operationId } = await accepted(f, id, 1);
      await f.disable();
      if (how !== "confirmada") await f.save(id, { active: false });
      await f.enable();
      await f.save(id);
      const fake = authority(f);
      fake.track(issuanceId);
      await f.drive(operationId, 3);
      expect(fake.calls()).toEqual([]);
      expect(await f.issuanceRow(issuanceId)).toMatchObject({ state: "rejected" });
      expect(await f.retry(event)).toBe("OK");
    },
  );

  it("a emissão já enviada só é consultada até a confirmação, sem reenvio", async () => {
    const f = await site();
    await f.enable();
    const id = await f.connect();
    const { issuanceId, operationId } = await accepted(f, id, 1);
    // The answer was lost, and the authority never got the DPS.
    const sefin = vi
      .spyOn(certificateTransport, "certificateRequest")
      .mockImplementation(async (target) => {
        if (target.body !== undefined) throw new Error("CERTIFICATE_TIMEOUT");
        return json(404, {
          tipoAmbiente: 1,
          erros: [{ Codigo: "E2220", Descricao: "Não encontrada" }],
        });
      });
    const sent = () => sefin.mock.calls.map(([t]) => (t.body === undefined ? "GET" : "POST"));
    await f.drive(operationId);
    expect(sent()).toEqual(["POST"]);
    await f.disable();
    await f.enable();
    await f.drive(operationId);
    expect(sent()).toEqual(["POST", "GET"]);
    expect(await f.issuanceRow(issuanceId)).toMatchObject({ state: "processing", submissions: 1 });
    await f.save(id);
    await f.drive(operationId);
    expect(sent()).toEqual(["POST", "GET", "GET", "POST"]);
  });

  it("à espera, o reembolso ainda cancela a nota que já saiu", async () => {
    const f = await site();
    await f.enable();
    const id = await f.connect();
    const { issuanceId, operationId } = await accepted(f, id, 1);
    const fake = authority(f);
    fake.track(issuanceId);
    await f.drive(operationId);
    await f.disable();
    await f.enable();
    await f.deliver(id, 1, refund(1), "charge.refunded");
    const [cancellation] = (await f.rows()).cancellations;
    await f.drive(cancellation!.operationId);
    expect(await f.issuanceRow(issuanceId)).toMatchObject({ state: "cancelled" });
  });

  it("o bloqueio pela Freecorps também leva à espera; o corte geral não, porque a liberação é a mesma", async () => {
    const f = await site();
    await f.enable();
    const id = await f.connect();
    vi.stubEnv("FNFE_ISSUANCE_FISCAL", undefined);
    expect(await f.deliver(id, 1)).toMatchObject({ code: "ISSUANCE_PRODUCTION_DISABLED" });
    f.onProduction();
    expect(await f.deliver(id, 2)).toMatchObject({ state: "issued" });
    await f.freecorps("emergency_withdraw");
    await f.freecorps("unblock");
    expect(await f.deliver(id, 3)).toMatchObject({ code: "ISSUANCE_PRODUCTION_DISABLED" });
    await f.enable();
    expect(await f.deliver(id, 4)).toMatchObject({ state: "failed", code: UNCONFIRMED });
  });

  it("só a conexão de Produção ligada espera: a de Sandbox emite e a desligada segue desligada", async () => {
    const f = await site();
    await f.enable();
    const off = await f.connect();
    await f.save(off, { active: false });
    const sandbox = await f.connect("sandbox");
    const before = [await f.row(off), await f.row(sandbox)];
    await f.disable();
    await f.enable();
    expect([await f.row(off), await f.row(sandbox)]).toEqual(before);
    expect(await f.held()).toEqual([]);
    expect(await f.deliver(sandbox, 1)).toMatchObject({ state: "issued" });
  });

  it("a que já esperava pela empresa reativada continua com esse motivo, e a tela aberta antes conflita", async () => {
    const f = await site();
    await f.enable();
    const id = await f.connect();
    await companyCommand(f.t, f.ids.companyId, "archive");
    await companyCommand(f.t, f.ids.companyId, "reactivate");
    const waiting = await f.row(id);
    await f.enable();
    expect(await f.row(id)).toMatchObject({
      awaitingConfirmationAt: waiting.awaitingConfirmationAt,
      version: waiting.version + 1,
    });
    expect(await code(f.save(id, { seen: waiting.version }))).toBe("STRIPE_CONNECTION_CHANGED");
    expect(await f.held()).toHaveLength(1);
    expect(await f.listed()).toMatchObject([{ reactivated: true, releasedAgain: false }]);
  });

  it("confirmação e retirada: a tela antiga conflita, a retirada recusa, e a próxima liberação espera de novo", async () => {
    const f = await site();
    await f.enable();
    const id = await f.connect();
    const { version: seen } = await f.row(id);
    await f.disable();
    // On, it stays on: an edit while withdrawn confirms nothing about the next release.
    await f.save(id);
    await f.enable();
    expect(await code(f.save(id, { seen: seen + 1 }))).toBe("STRIPE_CONNECTION_CHANGED");
    await f.disable();
    expect(await code(f.save(id))).toBe("ISSUANCE_PRODUCTION_DISABLED");
    await f.enable();
    await f.save(id);
    await f.disable();
    await f.enable();
    expect(await f.deliver(id, 1)).toMatchObject({ code: UNCONFIRMED });
    expect(await f.held()).toHaveLength(2);
  });

  it("só Proprietário e Administrador confirmam; a tela da emissão real conta as conexões e só a eles nomeia o projeto", async () => {
    const f = await site();
    await f.enable();
    const id = await f.connect();
    await f.disable();
    const project = { id: f.scope.projectId, name: expect.any(String) };
    expect((await f.status()).stripe).toEqual({ on: 1, awaiting: 0, projects: [project] });
    await f.enable();
    expect((await f.status()).stripe).toEqual({ on: 1, awaiting: 1, projects: [project] });
    for (const role of ["developer", "operator", "viewer"] as const) {
      const client = await person(f.t, f.ids.organizationId, role, f.session);
      expect(await code(f.save(id, { client }))).not.toBe("OK");
      if (role !== "developer")
        expect((await f.status(client)).stripe).toEqual({ on: 1, awaiting: 1, projects: [] });
    }
    expect((await f.listed())[0]).toMatchObject({ state: "needs_confirmation" });
    const admin = await person(f.t, f.ids.organizationId, "admin", f.session);
    await f.save(id, { client: admin });
    expect((await f.status()).stripe).toMatchObject({ on: 1, awaiting: 0 });
    // Without the project's access nobody can save it: the screen asks for nothing.
    await f.t.run(async (ctx) => {
      for (const grant of await ctx.db.query("projectCompanies").collect())
        await ctx.db.patch("projectCompanies", grant._id, { active: false });
    });
    expect((await f.status()).stripe).toEqual({ on: 0, awaiting: 0, projects: [] });
  });
});
