// SPDX-License-Identifier: MIT
/*
MIT License

Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
*/
import { FreecorpsClient } from "@freecorps/freecorpsnfe-sdk";
import { verifyWebhook } from "@freecorps/freecorpsnfe-sdk/webhooks";

// Reference receiver for the issuance.* webhooks, as a Cloudflare Worker with D1 (#388). It keeps
// what the delivery evidence needs and nothing else: event and delivery ids, versions, the
// issuance state and an effect counter. No body, signature, secret, XML, access key or taker data.

const maxBody = 65_536;
const unique = /UNIQUE constraint failed/;

/**
 * `db` is a D1 binding (or anything with its prepare/bind/first/batch surface); `batch` is one
 * transaction, so the event row and the business effect commit together or not at all.
 */
export function createReceiver({ db, secrets, client, environment, now = Date.now }) {
  const attempt = (deliveryId, eventId, code, receivedAt) =>
    db
      .prepare("INSERT INTO deliveries(delivery_id,event_id,code,received_at) VALUES (?,?,?,?)")
      .bind(deliveryId, eventId, code, receivedAt);
  const duplicate = async (deliveryId, eventId, receivedAt) => {
    await attempt(deliveryId, eventId, "DUPLICATE", receivedAt).run();
    return { status: 204, code: "DUPLICATE" };
  };
  return {
    async receive(body, headers) {
      const receivedAt = now();
      const checked = await verifyWebhook({ body, headers, secrets: secrets(), now: receivedAt });
      if (!checked.ok) return { status: 400, code: checked.code };
      const { event, deliveryId, secretVersion } = checked;
      // A production key cannot read a sandbox issuance, and the other way round.
      if (event.environment !== environment) return { status: 400, code: "ENVIRONMENT_MISMATCH" };
      if (await db.prepare("SELECT id FROM events WHERE id=?").bind(event.eventId).first())
        return duplicate(deliveryId, event.eventId, receivedAt);
      // A resource that came back from the cold archive keeps its first id as originalId.
      const key = event.resource.originalId ?? event.resource.id;
      let code = event.type === "webhook.test" ? "TEST" : "IGNORED";
      let issuance = null;
      if (event.type !== "webhook.test" && event.resource.type === "issuance") {
        const current = await db
          .prepare("SELECT version FROM issuances WHERE id=?")
          .bind(key)
          .first();
        if (current && current.version >= event.resource.version) code = "STALE_VERSION";
        else {
          // The body carries ids only; the state comes from the API, read with this project's key.
          issuance = (await client.issuances.get(event.resource.id, { companyId: event.companyId }))
            .data;
          // The read replica can lag the event: answer 503 and let the platform retry.
          if (issuance.version < event.resource.version)
            return { status: 503, code: "ISSUANCE_BEHIND" };
          code = "APPLIED";
        }
      }
      const statements = [
        db
          .prepare(
            "INSERT INTO events(id,delivery_id,type,resource_type,resource_id,resource_version,secret_version,received_at) VALUES (?,?,?,?,?,?,?,?)",
          )
          .bind(
            event.eventId,
            deliveryId,
            event.type,
            event.resource.type,
            key,
            event.resource.version,
            secretVersion,
            receivedAt,
          ),
        attempt(deliveryId, event.eventId, code, receivedAt),
      ];
      // The reference business effect: the latest state and a counter. A real app does its own
      // work here, in this same batch, so a retried delivery never repeats it.
      if (issuance)
        statements.push(
          db
            .prepare(
              "INSERT INTO issuances(id,company_id,state,version,effects,updated_at) VALUES (?,?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,version=excluded.version,effects=issuances.effects+1,updated_at=excluded.updated_at WHERE excluded.version > issuances.version",
            )
            .bind(key, event.companyId, issuance.state, issuance.version, receivedAt),
        );
      try {
        await db.batch(statements);
      } catch (error) {
        // Another delivery of the same event committed first.
        if (unique.test(String(error?.message ?? error)))
          return duplicate(deliveryId, event.eventId, receivedAt);
        throw error;
      }
      return { status: 204, code };
    },
  };
}

/**
 * The SDK calls fetch as a method of the client and with `redirect: "error"`; Workers refuse both
 * (another `this` is an illegal invocation, and only "follow" and "manual" exist at the edge).
 * "manual" plus refusing every 3xx keeps the SDK rule: a redirect never carries the API key, and the
 * SDK reports the refusal as NETWORK_ERROR, as it does for "error".
 */
async function workersFetch(input, init) {
  const response = await fetch(input, { ...init, redirect: "manual" });
  if (response.status >= 300 && response.status < 400) throw new TypeError("Redirect refused");
  return response;
}

function receiverFor(env) {
  const environment = env.FREECORPS_ENVIRONMENT;
  if (environment !== "sandbox" && environment !== "production")
    throw new Error("FREECORPS_ENVIRONMENT inválido");
  return createReceiver({
    db: env.DB,
    environment,
    // JSON with one or two { version, secret, validUntil? }; two during a rotation.
    secrets: () => JSON.parse(env.FREECORPS_WEBHOOK_SECRETS),
    client: new FreecorpsClient({
      baseUrl: env.FREECORPS_BASE_URL,
      apiKey: env.FREECORPS_API_KEY,
      environment,
      // The platform retries the delivery after a 503; retrying here only holds the request open.
      maxRetries: 0,
      timeoutMs: 10_000,
      fetch: workersFetch,
    }),
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/webhook")
      return new Response(null, { status: 404 });
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > maxBody) return new Response(null, { status: 413 });
    try {
      // The signature covers the original bytes: never parse and re-serialize before verifying.
      const body = new Uint8Array(await request.arrayBuffer());
      if (body.length > maxBody) return new Response(null, { status: 413 });
      const result = await receiverFor(env).receive(body, Object.fromEntries(request.headers));
      // The code helps the delivery history without echoing anything the platform sent.
      console.log(JSON.stringify({ status: result.status, code: result.code }));
      return new Response(null, {
        status: result.status,
        headers: { "x-receiver-code": result.code },
      });
    } catch {
      console.log(JSON.stringify({ status: 503, code: "RECEIVER_ERROR" }));
      return new Response(null, { status: 503 });
    }
  },
};
