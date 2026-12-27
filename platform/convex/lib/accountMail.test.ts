import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  accountSenderName,
  createAccountMailProvider,
  deliverMail,
  type AccountMessage,
  type MailOperator,
} from "./accountMail";
import { delinquencyMail } from "../delinquency";
import { sandboxClosureMail } from "../sandboxClosure";
const message = {
  email: "recipient@development.invalid",
  otp: "12345678",
  type: "email-verification" as const,
};
afterEach(() => vi.unstubAllGlobals());
it("uses a local collector without any HTTP and refuses disabled delivery", async () => {
  const capture = vi.fn().mockResolvedValue(null);
  await createAccountMailProvider({ provider: "local", capture }).send(message);
  expect(capture).toHaveBeenCalledWith(message);
  await expect(createAccountMailProvider({ provider: "disabled" }).send(message)).rejects.toThrow(
    "disabled",
  );
});
const service = {
  provider: "mail" as const,
  apiUrl: "https://mail.development.invalid",
  apiKey: "synthetic-key",
};
const accepted = () => Response.json({ id: "email-1" });
function remote({ operator = null, ...extra }: { siteUrl?: string; operator?: MailOperator } = {}) {
  return createAccountMailProvider({
    provider: "remote",
    service,
    from: "sender@development.invalid",
    senderName: accountSenderName(operator !== null, operator),
    operator,
    allowedRecipients: [message.email],
    ...extra,
  });
}
it("renders invitation codes as a distinct purpose without weakening OTP validation", async () => {
  const fetch = vi.fn().mockImplementation(async () => accepted());
  vi.stubGlobal("fetch", fetch);
  const provider = remote();
  await provider.send({ ...message, type: "organization-invitation", otp: "a".repeat(64) });
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({
    subject: "Convite para uma organização na Freecorps Fiscal",
  });
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body).text).toContain("72 horas");
  await expect(provider.send({ ...message, otp: "a".repeat(64) })).rejects.toThrow(
    "Invalid account code",
  );
  await expect(provider.send({ ...message, type: "organization-invitation" })).rejects.toThrow(
    "Invalid account code",
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("links the invitation with the code in the fragment, never in the query", async () => {
  const fetch = vi.fn().mockImplementation(async () => accepted());
  vi.stubGlobal("fetch", fetch);
  const provider = remote({ siteUrl: "https://console.development.invalid/ignored/path?x=1" });
  const otp = "b".repeat(64);
  await provider.send({ ...message, type: "organization-invitation", otp });
  const body = JSON.parse(fetch.mock.calls[0]?.[1].body);
  const link = `https://console.development.invalid/accept-invitation#code=${otp}`;
  expect(body.text).toContain(link);
  expect(body.text).toContain(`Seu código de convite: ${otp}`);
  expect(body.html).toContain(`<a href="${link}">`);
  expect(body.text).not.toContain("?code=");
  // Account codes never carry a link.
  await provider.send(message);
  expect(JSON.parse(fetch.mock.calls[1]?.[1].body).text).not.toContain("accept-invitation");
});
it("tells the current address about an e-mail change without a code, and where to react", async () => {
  const fetch = vi.fn().mockImplementation(async () => accepted());
  vi.stubGlobal("fetch", fetch);
  await remote({ siteUrl: "https://console.development.invalid" }).send({
    ...message,
    otp: "",
    type: "email-change-notice",
  });
  const body = JSON.parse(fetch.mock.calls[0]?.[1].body);
  expect(body).toMatchObject({
    to: [message.email],
    subject: "Pedido de troca do e-mail da sua conta na Freecorps Fiscal",
  });
  expect(body.text).toContain("https://console.development.invalid/forgot-password");
  expect(body.text).toContain("escreva para suporte@nfe.freecorps.com.br.");
  expect(body.text).not.toMatch(/\d{8}/);
});
it("an installation of its own names its operator and its support, never Freecorps (#1394)", async () => {
  const fetch = vi.fn().mockImplementation(async () => accepted());
  vi.stubGlobal("fetch", fetch);
  const operator = { name: "Notas Exemplo", support: "ajuda@operator.invalid" };
  const provider = remote({ operator });
  const purposes: [AccountMessage["type"], string, string][] = [
    ["email-verification", message.otp, "Verifique seu e-mail em Notas Exemplo"],
    ["forget-password", message.otp, "Recuperação de acesso a Notas Exemplo"],
    ["email-change", message.otp, "Confirme seu novo e-mail em Notas Exemplo"],
    ["organization-invitation", "a".repeat(64), "Convite para uma organização em Notas Exemplo"],
    ["email-change-notice", "", "Pedido de troca do e-mail da sua conta em Notas Exemplo"],
  ];
  for (const [type, otp, subject] of purposes) {
    await provider.send({ ...message, type, otp });
    const body = JSON.parse(fetch.mock.lastCall?.[1].body);
    expect(body).toMatchObject({ subject, from: '"Notas Exemplo" <sender@development.invalid>' });
    expect(JSON.stringify(body)).not.toMatch(/freecorps/i);
  }
  const notice = JSON.parse(fetch.mock.lastCall?.[1].body);
  expect(notice.text).toContain("escreva para ajuda@operator.invalid.");
  expect(notice.html).toContain("escreva para ajuda@operator.invalid.");
  const about = {
    organization: "Cliente",
    slug: "cliente",
    closeAt: Date.UTC(2026, 10, 27),
    siteUrl: "https://console.operator.invalid",
    operator,
  };
  for (const { text } of [
    sandboxClosureMail({ ...about, kind: "free_idle" }),
    sandboxClosureMail({ ...about, kind: "sandbox" }),
    delinquencyMail({ ...about, mail: "due", dueAt: Date.UTC(2026, 9, 27) }),
  ]) {
    expect(text).toMatch(/Notas Exemplo (vai encerrá-la|encerra a organização)/);
    expect(text).not.toMatch(/freecorps/i);
  }
});
it("posts to the mail service with the deployment's key and explicit recipients", async () => {
  const fetch = vi.fn().mockImplementation(async () => accepted());
  vi.stubGlobal("fetch", fetch);
  const provider = remote();
  await provider.send(message);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(String(fetch.mock.calls[0]?.[0])).toBe("https://mail.development.invalid/emails");
  const headers = new Headers(fetch.mock.calls[0]?.[1].headers);
  expect(headers.get("authorization")).toBe("Bearer synthetic-key");
  expect(headers.get("idempotency-key")).toBeTruthy();
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({
    to: [message.email],
    from: '"Freecorps Fiscal · Validação" <sender@development.invalid>',
  });
  await expect(
    provider.send({ ...message, email: "unapproved@development.invalid" }),
  ).rejects.toThrow("not allowed");
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("a refusal is rejected; a 5xx or no answer is unavailable, and is never retried", async () => {
  const fetch = vi.fn(async () =>
    Response.json(
      { statusCode: 403, name: "invalid_from_address", message: "no" },
      { status: 403 },
    ),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(remote().send(message)).rejects.toThrow("Account email provider rejected delivery");
  fetch.mockImplementation(async () => new Response("private provider body", { status: 503 }));
  await expect(remote().send(message)).rejects.toThrow("Account email provider unavailable");
  fetch.mockImplementation(async () => {
    throw new TypeError("network");
  });
  await expect(remote().send(message)).rejects.toThrow("Account email provider unavailable");
  expect(fetch).toHaveBeenCalledTimes(3);
});
it("delivers with the caller's idempotency key on every retry, and tells refused from uncertain", async () => {
  const fetch = vi.fn(async () => new Response("busy", { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const mail = {
    from: "operacao@development.invalid",
    name: 'Freecorps "Fiscal"\r\n',
    to: ["plantao@development.invalid"],
    subject: "Alerta",
    text: "Texto",
    idempotencyKey: "capture-alert/a1",
  };
  expect(await deliverMail(service, mail, { timeoutMs: 1000, retries: 2 })).toBe("uncertain");
  expect(fetch).toHaveBeenCalledTimes(3);
  const keys = fetch.mock.calls.map((call: any) =>
    new Headers(call[1].headers).get("idempotency-key"),
  );
  expect(new Set(keys)).toEqual(new Set(["capture-alert/a1"]));
  expect(JSON.parse((fetch.mock.calls[0] as any)[1].body).from).toBe(
    '"Freecorps Fiscal" <operacao@development.invalid>',
  );
  fetch.mockImplementation(async () => Response.json({ message: "bad" }, { status: 422 }));
  expect(await deliverMail(service, mail, { timeoutMs: 1000, retries: 2 })).toBe("failed");
  fetch.mockImplementation(async () => accepted());
  expect(await deliverMail(service, mail, { timeoutMs: 1000, retries: 2 })).toBe("sent");
});

const emailSending = {
  provider: "cloudflare" as const,
  accountId: "ffffffffffffffffffffffffffffffff",
  apiKey: "synthetic-key",
};
const cloudflareMail = {
  from: "sender@development.invalid",
  name: "Freecorps Fiscal",
  to: [message.email],
  subject: "Assunto",
  text: "Texto",
};
it("Email Sending: posts to the operator's account and requires the recipient queued, never bounced", async () => {
  const fetch = vi.fn(async () =>
    Response.json({ success: true, result: { queued: [message.email], permanent_bounces: [] } }),
  );
  vi.stubGlobal("fetch", fetch);
  expect(await deliverMail(emailSending, cloudflareMail, { timeoutMs: 1000, retries: 0 })).toBe(
    "sent",
  );
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe(
    "https://api.cloudflare.com/client/v4/accounts/ffffffffffffffffffffffffffffffff/email/sending/send",
  );
  expect(JSON.parse(init.body as string)).toMatchObject({
    to: [message.email],
    from: { address: "sender@development.invalid", name: "Freecorps Fiscal" },
  });
  for (const [body, outcome] of [
    [
      { success: true, result: { delivered: [message.email], permanent_bounces: [message.email] } },
      "failed",
    ],
    [{ success: true, result: { queued: ["other@development.invalid"] } }, "uncertain"],
    [{ success: false }, "uncertain"],
  ] as const) {
    fetch.mockImplementation(async () => Response.json(body));
    expect(await deliverMail(emailSending, cloudflareMail, { timeoutMs: 1000, retries: 0 })).toBe(
      outcome,
    );
  }
  fetch.mockImplementation(async () => new Response("private provider body", { status: 403 }));
  expect(await deliverMail(emailSending, cloudflareMail, { timeoutMs: 1000, retries: 0 })).toBe(
    "failed",
  );
  fetch.mockImplementation(async () => new Response("x".repeat(32769)));
  expect(await deliverMail(emailSending, cloudflareMail, { timeoutMs: 1000, retries: 0 })).toBe(
    "uncertain",
  );
  // No retry: one call per attempt.
  expect(fetch).toHaveBeenCalledTimes(6);
});
