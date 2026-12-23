import { createHmac } from "node:crypto";
import { expect, it } from "vite-plus/test";
import vectors from "./fixtures/webhooks.json";
import {
  signWebhook,
  verifyWebhook,
  webhookEventScope,
  webhookEvents,
  webhookResourceType,
  type WebhookEnvelope,
} from "./src/webhooks";
const timestamp = 1_800_000_000_000;
const event: WebhookEnvelope = {
  eventId: "event-73",
  type: "document.updated",
  version: "1",
  occurredAt: timestamp,
  environment: "sandbox",
  companyId: "company-73",
  resource: { type: "document", id: "document-73", version: 2 },
  synthetic: false,
};
const body = new TextEncoder().encode(JSON.stringify(event));
const headers = {
  "x-fnfe-event-id": event.eventId,
  "x-fnfe-delivery-id": "delivery-73",
  "x-fnfe-resource-version": "2",
  "x-fnfe-webhook-version": "1",
};
const secrets = [{ version: 1, secret: "synthetic-secret-73" }];
it("refuses signing key sets that cannot be represented by the verifier's grammar", async () => {
  for (const keys of [[], [1, 1], [1.5], [1_000_000_000]]) {
    await expect(
      signWebhook(
        body,
        headers,
        keys.map((version) => ({ version, secret: "synthetic" })),
        timestamp,
      ),
    ).rejects.toThrow("Invalid signing keys");
  }
  const signed = await signWebhook(
    body,
    headers,
    [{ version: 999_999_999, secret: "synthetic" }],
    timestamp,
  );
  expect(
    await verifyWebhook({
      body,
      headers: { ...signed },
      secrets: [{ version: 999_999_999, secret: "synthetic" }],
      now: timestamp,
    }),
  ).toMatchObject({ ok: true });
});
// Os vetores completos rodam no receptor em scripts/contracts/prove-webhook-contract.mjs;
// aqui ficam os que provam as regras do verificador: assinatura nova, janela de chave, bytes e tempo.
const VERIFIER_VECTORS = [
  "new",
  "old-key-within-window",
  "old-key-expired",
  "bytes-altered",
  "expired",
];
it.each(vectors.filter((vector) => VERIFIER_VECTORS.includes(vector.name)))(
  "shared producer/consumer vector: $name",
  async (vector) => {
    const bytes = new TextEncoder().encode(vector.body);
    if (vector.producer) {
      const { "x-fnfe-signature": _signature, ...unsigned } = vector.headers;
      expect(await signWebhook(bytes, unsigned, vector.secrets, vector.now)).toEqual(
        vector.headers,
      );
    }
    const result = await verifyWebhook({ ...vector, body: bytes });
    expect(result.ok ? "OK" : result.code).toBe(vector.expected);
  },
);
it("names the resource and the subscription scope of every published event", () => {
  const published = {
    "document.received": ["document", "documents:read"],
    "document.updated": ["document", "documents:read"],
    "document.event_received": ["document", "documents:read"],
    "import.completed": ["import", "documents:import"],
    "connection.attention_required": ["connection", "connections:read"],
    "connection.release_withdrawn": ["connection", "connections:read"],
    "connection.history_limited": ["connection", "connections:read"],
    "issuance.authorized": ["issuance", "documents:issue"],
    "issuance.rejected": ["issuance", "documents:issue"],
    "issuance.cancelled": ["issuance", "documents:cancel"],
    "issuance.cancellation_rejected": ["issuance", "documents:cancel"],
    "nfe_issuance.authorized": ["nfe_issuance", "nfe:issue"],
    "nfe_issuance.rejected": ["nfe_issuance", "nfe:issue"],
    "nfe_issuance.denied": ["nfe_issuance", "nfe:issue"],
    "nfe_issuance.cancelled": ["nfe_issuance", "nfe:cancel"],
    "nfe_issuance.cancellation_rejected": ["nfe_issuance", "nfe:cancel"],
    "nfe_issuance.voided": ["nfe_issuance", "nfe:cancel"],
    "nfe_issuance.voiding_rejected": ["nfe_issuance", "nfe:cancel"],
  };
  expect(
    Object.fromEntries(
      webhookEvents.map((type) => [type, [webhookResourceType(type), webhookEventScope(type)]]),
    ),
  ).toEqual(published);
  expect(webhookResourceType("webhook.test")).toBe("endpoint");
});
it("matches independent Node HMAC over original UTF-8 bytes and the exact headers", async () => {
  const signed = await signWebhook(body, headers, secrets, timestamp);
  const expected = createHmac("sha256", secrets[0]!.secret)
    .update(`${timestamp}.1.1.event-73.delivery-73.2.`)
    .update(body)
    .digest("hex");
  expect(signed["x-fnfe-signature"]).toBe(`t=${timestamp};k=1,v1=${expected}`);
  expect(await verifyWebhook({ body, headers: { ...signed }, secrets, now: timestamp })).toEqual({
    ok: true,
    event,
    deliveryId: "delivery-73",
    secretVersion: 1,
  });
});
it("reads the published document of an issuance event and refuses an empty one (#1042)", async () => {
  const verify = async (documentId?: unknown) => {
    const envelope = {
      ...event,
      type: "issuance.cancelled",
      resource: { type: "issuance", id: "issuance-73", version: 2, documentId },
    };
    const bytes = new TextEncoder().encode(JSON.stringify(envelope));
    const signed = await signWebhook(bytes, headers, secrets, timestamp);
    return verifyWebhook({ body: bytes, headers: { ...signed }, secrets, now: timestamp });
  };
  expect(await verify("document-73")).toMatchObject({
    ok: true,
    event: { resource: { documentId: "document-73" } },
  });
  expect(await verify()).toMatchObject({ ok: true });
  for (const documentId of ["", null, 73])
    expect(await verify(documentId)).toEqual({ ok: false, code: "BODY_INVALID" });
});
it("reads the service of a connection event and refuses an empty one (ADR 0018)", async () => {
  const verify = async (service?: unknown) => {
    const envelope = {
      ...event,
      type: "connection.attention_required",
      resource: { type: "connection", id: "connection-73", version: 2, service },
    };
    const bytes = new TextEncoder().encode(JSON.stringify(envelope));
    const signed = await signWebhook(bytes, headers, secrets, timestamp);
    return verifyWebhook({ body: bytes, headers: { ...signed }, secrets, now: timestamp });
  };
  // The list may grow: a service this SDK does not know is still a valid event.
  for (const service of ["nfse", "nfe", "outro"])
    expect(await verify(service)).toMatchObject({ ok: true, event: { resource: { service } } });
  expect(await verify()).toMatchObject({ ok: true });
  for (const service of ["", null, 73])
    expect(await verify(service)).toEqual({ ok: false, code: "BODY_INVALID" });
});
it("rejects byte changes, header changes, wrong secrets and timestamps on either side of tolerance", async () => {
  const signed = await signWebhook(body, headers, secrets, timestamp);
  const verify = (overrides: Partial<Parameters<typeof verifyWebhook>[0]>) =>
    verifyWebhook({ body, headers: { ...signed }, secrets, now: timestamp, ...overrides });
  expect(
    await verify({ body: new TextEncoder().encode(JSON.stringify(event, null, 2)) }),
  ).toMatchObject({ ok: false, code: "SIGNATURE_INVALID" });
  for (const field of Object.keys(headers))
    expect(
      await verify({ headers: { ...signed, [field]: `${signed[field as keyof typeof signed]}9` } }),
    ).toMatchObject({ ok: false });
  expect(await verify({ secrets: [{ version: 1, secret: "wrong" }] })).toMatchObject({
    ok: false,
    code: "SIGNATURE_INVALID",
  });
  for (const now of [timestamp - 300_001, timestamp + 300_001, NaN])
    expect(await verify({ now })).toMatchObject({ ok: false, code: "TIMESTAMP_INVALID" });
  expect(await verify({ now: timestamp + 300_000 })).toMatchObject({ ok: true });
  expect(
    await verify({ headers: { ...signed, "x-fnfe-signature": "t=nan;k=1,v1=abc" } }),
  ).toMatchObject({ ok: false });
});
it("accepts both keys only inside rotation and signs retries with a fresh timestamp", async () => {
  const keys = [
    { version: 2, secret: "new-synthetic" },
    { ...secrets[0]!, validUntil: timestamp + 1000 },
  ];
  const signed = await signWebhook(body, headers, keys, timestamp);
  for (const secret of keys)
    expect(
      await verifyWebhook({ body, headers: { ...signed }, secrets: [secret], now: timestamp }),
    ).toMatchObject({ ok: true, secretVersion: secret.version });
  expect(
    await verifyWebhook({
      body,
      headers: { ...signed },
      secrets: [keys[1]!],
      now: timestamp + 1000,
    }),
  ).toMatchObject({ ok: false });
  const retry = await signWebhook(body, headers, keys, timestamp + 600_000);
  expect(retry["x-fnfe-signature"]).not.toContain("k=1,");
  expect(
    await verifyWebhook({ body, headers: { ...retry }, secrets: keys, now: timestamp + 600_000 }),
  ).toMatchObject({ ok: true });
  expect(retry["x-fnfe-event-id"]).toBe(signed["x-fnfe-event-id"]);
});
