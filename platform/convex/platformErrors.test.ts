import { httpRouter } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { internal } from "./_generated/api";
import { observedAction } from "./lib/externalHttp";
import type { Id } from "./_generated/dataModel";
import { signAuthRequest } from "../auth-transport";
import {
  MAIL_HOURLY_LIMIT,
  NEW_HOURLY_LIMIT,
  REALERT_AFTER,
  RETENTION,
  errorMail,
} from "./platformErrors";
import { platformTest, type PlatformTest } from "../../tests/helpers/platform";
import { modulePath, modules } from "../../tests/helpers/convex-modules";

/**
 * #665: um erro inesperado chega ao operador por e-mail, sem abrir painel, e sem dado. Perfil,
 * relógio, transporte e e-mail sintéticos.
 */
const T0 = Date.UTC(2026, 11, 11, 15);
const MINUTE = 60_000;
const secret = "e".repeat(64);
const site = {
  APP_ENV: "installation",
  PRODUCT_ENV: "sandbox",
  FISCAL_ENV: "disabled",
  FNFE_CRONS: "off",
  EMAIL_MODE: "disabled",
  WEBHOOK_MODE: "https",
  AUTH_PROXY_MODE: "signed",
  AUTH_PROXY_SECRET: secret,
  SITE_URL: "https://console.operator.invalid",
  CONVEX_SITE_URL: "https://api.operator.invalid",
  API_URL: "https://rest.operator.invalid",
  BETTER_AUTH_SECRET: "synthetic-platform-errors",
};
const mail = {
  EMAIL_MODE: "mail",
  MAIL_API_URL: "https://mail.development.invalid",
  MAIL_API_KEY: "synthetic-email-token-0123456789",
  ACCOUNT_EMAIL_FROM: "nao-responda@operator.invalid",
  ACCOUNT_EMAIL_RECIPIENTS: "pessoa@operator.invalid",
  FNFE_CAPTURE_ALERT_EMAIL: "operacao@operator.invalid",
};
const development = {
  ...site,
  APP_ENV: "development",
  EMAIL_MODE: "local",
  WEBHOOK_MODE: "disabled",
  SITE_URL: "http://localhost:5211",
  CONVEX_SITE_URL: "http://127.0.0.1:3271",
  AUTH_PROXY_MODE: undefined,
  AUTH_PROXY_SECRET: undefined,
  API_URL: undefined,
  MAIL_API_URL: undefined,
  MAIL_API_KEY: undefined,
  ACCOUNT_EMAIL_FROM: undefined,
  ACCOUNT_EMAIL_RECIPIENTS: undefined,
  FNFE_CAPTURE_ALERT_EMAIL: undefined,
};
const stub = (profile: Record<string, string | undefined>) => {
  for (const [name, value] of Object.entries(profile)) vi.stubEnv(name, value);
};
beforeEach(() => {
  // The scheduler waits for the test: each e-mail is sent by calling `deliver` explicitly.
  vi.useFakeTimers({ now: T0 });
  stub({ ...site, ...mail });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const report = {
  source: "console",
  kind: "TypeError",
  where: "/_authenticated/app/$organizationSlug/documents",
  message: "Cannot read properties of undefined (reading 'items')",
  frame: "assets/main-abc123.js:1:2345",
  sha: "a".repeat(40),
};

/** O relato como o Worker o entrega: o corpo exato, assinado com o segredo do proxy. */
async function relay(
  t: PlatformTest,
  body: unknown = report,
  options: { key?: string; ip?: string; tamper?: boolean } = {},
) {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  const request = new Request("https://api.operator.invalid/errors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: bytes,
  });
  const signature = await signAuthRequest(
    request,
    bytes,
    options.ip ?? "203.0.113.9",
    options.key ?? secret,
  );
  for (const [name, value] of Object.entries(signature)) request.headers.set(name, value);
  return t.fetch("/errors", {
    method: "POST",
    headers: request.headers,
    body: options.tamper
      ? new TextEncoder().encode(JSON.stringify({ ...report, kind: "X" }))
      : bytes,
  });
}
const rows = (t: PlatformTest) => t.run((ctx) => ctx.db.query("platformErrors").collect());
const deliveries = (t: PlatformTest) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect())
      .filter((job) => job.name.endsWith(":deliver") && job.state.kind === "pending")
      .map((job) => job.args[0] as { errorId: Id<"platformErrors">; alertedAt: number }),
  );
const mailbox = () => {
  const fetch = vi.fn(async () => Response.json({ id: "email-1" }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};

describe("erros inesperados da plataforma", () => {
  it("o relato assinado vira uma linha saneada e um e-mail ao operador, sem dado", async () => {
    const t = platformTest();
    const fetch = mailbox();
    expect((await relay(t)).status).toBe(204);
    const [row] = await rows(t);
    expect(row).toMatchObject({
      source: "console",
      kind: "TypeError",
      where: report.where,
      channel: "browser",
      message: "Cannot read properties of undefined (reading '…')",
      frame: report.frame,
      sha: report.sha,
      count: 1,
      firstAt: T0,
      delivery: "pending",
      alertedAt: T0,
    });
    const [job] = await deliveries(t);
    await t.action(internal.platformErrors.deliver, job!);
    // Repetido (a mesma entrega agendada duas vezes), não manda de novo.
    await t.action(internal.platformErrors.deliver, job!);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await rows(t))[0]!.delivery).toBe("sent");
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const sent = JSON.parse(init.body as string) as { to: string[]; subject: string; text: string };
    expect(sent.to).toEqual(["operacao@operator.invalid"]);
    expect(sent.subject).toBe(
      `[Freecorps NF-e] [navegador] Erro inesperado no console: TypeError em ${report.where}`,
    );
    expect(sent.text).toContain("docs/operacao/monitoramento.md#erro-inesperado");
    expect(sent.text).toContain("Relatado por: navegador, sem autenticação");
    expect(JSON.stringify(sent)).not.toContain("203.0.113");
  });

  it("o mesmo erro conta sem novo e-mail; volta a avisar depois de um dia de silêncio", async () => {
    const t = platformTest();
    mailbox();
    await relay(t);
    // Menos de um minuto depois: nem a linha muda.
    vi.setSystemTime(T0 + 30_000);
    await relay(t);
    expect((await rows(t))[0]!.count).toBe(1);
    vi.setSystemTime(T0 + 2 * MINUTE);
    await relay(t, { ...report, sha: "b".repeat(40) });
    expect((await rows(t))[0]).toMatchObject({ count: 2, sha: "b".repeat(40), alertedAt: T0 });
    expect(await deliveries(t)).toHaveLength(1);
    vi.setSystemTime(T0 + 2 * MINUTE + REALERT_AFTER);
    await relay(t);
    expect((await rows(t))[0]).toMatchObject({
      count: 3,
      alertedAt: T0 + 2 * MINUTE + REALERT_AFTER,
    });
    expect(await deliveries(t)).toHaveLength(2);
  });

  it("a mensagem que não é frase do motor não chega à linha nem ao e-mail", async () => {
    const t = platformTest();
    mailbox();
    await relay(t, {
      ...report,
      message: "Cannot convert Padaria Fictícia 11.222.333/0001-81 to a BigInt",
    });
    const [row] = await rows(t);
    expect(row).not.toHaveProperty("message");
    expect(JSON.stringify(row)).not.toContain("Padaria");
  });

  it("recusa relato sem assinatura, com outra chave, com corpo alterado ou fora do formato", async () => {
    const t = platformTest();
    mailbox();
    const unsigned = await t.fetch("/errors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
    });
    expect(unsigned.status).toBe(403);
    expect((await relay(t, report, { key: "f".repeat(64) })).status).toBe(403);
    expect((await relay(t, report, { tamper: true })).status).toBe(403);
    expect((await relay(t, { ...report, source: "billing" })).status).toBe(400);
    expect((await relay(t, "x".repeat(5_000))).status).toBe(413);
    expect(await rows(t)).toEqual([]);
  });

  it("fora da instalação com proxy assinado, a rota não existe", async () => {
    stub(development);
    const t = platformTest();
    expect((await relay(t)).status).toBe(404);
    expect(await rows(t)).toEqual([]);
  });

  it("limita relatos por cliente, erros novos por hora e e-mails por hora, por canal", async () => {
    const t = platformTest();
    mailbox();
    const statuses: number[] = [];
    for (let index = 0; index < 11; index += 1)
      statuses.push((await relay(t, { ...report, where: `/rota${"x".repeat(index)}` })).status);
    expect(statuses.slice(0, 10).every((status) => status === 204)).toBe(true);
    expect(statuses[10]).toBe(429);
    const all = await rows(t);
    expect(all).toHaveLength(10);
    expect(all.filter((row) => row.delivery === "pending")).toHaveLength(MAIL_HOURLY_LIMIT);
    // Outros clientes enchem o teto de erros novos da hora; o seguinte fica só no log.
    for (let index = 10; index <= NEW_HOURLY_LIMIT; index += 1)
      await relay(
        t,
        { ...report, where: `/rota${"x".repeat(index)}` },
        { ip: `198.51.${index}.1` },
      );
    const capped = await rows(t);
    expect(capped).toHaveLength(NEW_HOURLY_LIMIT);
    expect(capped.filter((row) => row.delivery === "suppressed")).toHaveLength(
      NEW_HOURLY_LIMIT - MAIL_HOURLY_LIMIT,
    );
    // O canal do servidor tem os próprios tetos: o navegador cheio não cala o Worker.
    expect(
      (
        await relay(
          t,
          { source: "worker", kind: "TypeError", where: "worker:auth" },
          { ip: "192.0.2.1" },
        )
      ).status,
    ).toBe(204);
    const worker = (await rows(t)).find((row) => row.source === "worker");
    expect(worker).toMatchObject({ channel: "server", delivery: "pending" });
  });

  it("o erro que não pôde avisar tenta de novo na ocorrência seguinte, passado o teto", async () => {
    const t = platformTest();
    mailbox();
    for (let index = 0; index < MAIL_HOURLY_LIMIT; index += 1)
      await relay(
        t,
        { ...report, where: `/cheio${"x".repeat(index)}` },
        { ip: `198.51.${index}.1` },
      );
    await relay(t, report, { ip: "192.0.2.7" });
    const suppressed = (await rows(t)).find((row) => row.where === report.where)!;
    expect(suppressed.delivery).toBe("suppressed");
    // Ainda dentro da hora cheia: continua sem e-mail.
    vi.setSystemTime(T0 + 30 * MINUTE);
    await relay(t, report, { ip: "192.0.2.7" });
    expect((await t.run((ctx) => ctx.db.get("platformErrors", suppressed._id)))!.delivery).toBe(
      "suppressed",
    );
    // Passada a hora, a ocorrência seguinte avisa, sem esperar um dia de silêncio.
    vi.setSystemTime(T0 + 61 * MINUTE);
    await relay(t, report, { ip: "192.0.2.7" });
    expect(await t.run((ctx) => ctx.db.get("platformErrors", suppressed._id))).toMatchObject({
      delivery: "pending",
      alertedAt: T0 + 61 * MINUTE,
    });
  });

  it("o e-mail recusado pelo provedor tenta de novo na ocorrência seguinte", async () => {
    const t = platformTest();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ message: "muitos pedidos" }, { status: 429 })),
    );
    await relay(t);
    const [job] = await deliveries(t);
    await t.action(internal.platformErrors.deliver, job!);
    expect((await rows(t))[0]!.delivery).toBe("failed");
    vi.setSystemTime(T0 + 2 * MINUTE);
    await relay(t);
    expect((await rows(t))[0]).toMatchObject({ delivery: "pending", alertedAt: T0 + 2 * MINUTE });
  });

  it("sem endereço de operação, guarda a linha como não configurada", async () => {
    stub({ FNFE_CAPTURE_ALERT_EMAIL: undefined });
    const t = platformTest();
    await relay(t);
    expect((await rows(t))[0]!.delivery).toBe("unconfigured");
    expect(await deliveries(t)).toEqual([]);
  });

  it("a linha sai 30 dias depois da última ocorrência", async () => {
    const t = platformTest();
    mailbox();
    await relay(t);
    const [row] = await rows(t);
    vi.setSystemTime(T0 + 10 * MINUTE);
    await relay(t);
    const { lastAt } = (await rows(t))[0]!;
    expect(lastAt).toBeGreaterThanOrEqual(T0 + 10 * MINUTE);
    vi.setSystemTime(T0 + RETENTION);
    await t.mutation(internal.platformErrors.expire, { errorId: row!._id });
    expect(await rows(t)).toHaveLength(1);
    vi.setSystemTime(lastAt + RETENTION);
    await t.mutation(internal.platformErrors.expire, { errorId: row!._id });
    expect(await rows(t)).toEqual([]);
  });

  it("o texto do e-mail diz origem, lugar e roteiro, sem o que não foi relatado", () => {
    const { subject, text } = errorMail({
      source: "convex",
      channel: "server",
      kind: "Error",
      where: "rest:companies.list",
      count: 4,
      firstAt: T0,
    });
    expect(subject).toBe(
      "[Freecorps NF-e] Erro inesperado no backend: Error em rest:companies.list",
    );
    expect(text).toContain("Revisão: desconhecida");
    expect(text).toContain("Relatado por: servidor");
    expect(text).not.toContain("Mensagem");
  });

  it("a REST registra a exceção inesperada pelo nome da rota, sem a mensagem, e não a recusa do domínio", async () => {
    stub(development);
    const router = httpRouter();
    router.route({
      path: "/v1/defeito",
      method: "GET",
      handler: observedAction(async () => {
        throw new TypeError("Empresa Fictícia 11.222.333/0001-81");
      }),
    });
    router.route({
      path: "/v1/recusa",
      method: "GET",
      handler: observedAction(async () => {
        throw new ConvexError({ code: "NOT_FOUND" });
      }),
    });
    const http = Object.keys(modules).find((path) => modulePath(path) === "http")!;
    const t = platformTest({ [http]: async () => ({ default: router }) });
    expect((await t.fetch("/v1/recusa")).status).toBe(404);
    expect(await rows(t)).toEqual([]);
    expect((await t.fetch("/v1/defeito")).status).toBeGreaterThanOrEqual(500);
    const [row] = await rows(t);
    expect(row).toMatchObject({
      source: "convex",
      kind: "TypeError",
      where: "rest:unmatched",
      channel: "server",
      delivery: "unconfigured",
    });
    expect(row).not.toHaveProperty("message");
  });
});

describe("pagamento retido de organização encerrada (#1312)", () => {
  /** An organization with one payment held per invoice, whose closure is reported. */
  async function closed(t: PlatformTest, ...invoices: string[]) {
    const held = await t.run(async (ctx) => {
      const organizationId = await ctx.db.insert("organizations", {
        name: "Organização sintética",
        slug: "organizacao-sintetica",
        memberCount: 1,
        ownerCount: 1,
        createdAt: T0,
        updatedAt: T0,
      });
      const grantIds: Id<"billingGrants">[] = [];
      for (const invoiceId of invoices)
        grantIds.push(
          await ctx.db.insert("billingGrants", {
            organizationId,
            invoiceId,
            tier: null,
            period: null,
            amountCents: 14900,
            state: "blocked",
            createdAt: T0,
          }),
        );
      return { organizationId, grantIds };
    });
    await t.mutation(internal.billing.reportHeldAfterClosure, {
      organizationId: held.organizationId,
      attempt: 0,
    });
    return held;
  }
  const hours = async (t: PlatformTest, count: number) => {
    for (let i = 0; i < count; i++) {
      vi.advanceTimersByTime(60 * MINUTE);
      await t.finishInProgressScheduledFunctions();
    }
  };

  it("o e-mail recusado sai na repetição, uma vez só e sem dizer de quem é", async () => {
    const t = platformTest();
    const fetch = vi
      .fn(async (_url: string, _init?: RequestInit) => Response.json({ id: "email-1" }))
      .mockResolvedValueOnce(Response.json({ message: "synthetic refusal" }, { status: 422 }));
    vi.stubGlobal("fetch", fetch);
    const { organizationId, grantIds } = await closed(t, "in_held");
    await hours(t, 72);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await rows(t)).toMatchObject([
      { kind: "ClosedOrganizationHeldPayment", channel: "server", delivery: "sent" },
    ]);
    const sent = fetch.mock.calls[1]![1]!.body as string;
    expect(sent).toContain("ClosedOrganizationHeldPayment");
    for (const id of [organizationId, ...grantIds, "in_held", "sintetica"])
      expect(sent).not.toContain(id);
  });

  it("resolver parte dos pagamentos já avisados não manda outro e-mail", async () => {
    const t = platformTest();
    const fetch = mailbox();
    const { grantIds } = await closed(t, "in_1", "in_2", "in_3");
    for (const grantId of grantIds.slice(1)) {
      await hours(t, 1);
      await t.mutation(internal.billing.resolveReview, { grantId, actor: "synthetic-operator" });
      await hours(t, 3);
    }
    await hours(t, 72);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
