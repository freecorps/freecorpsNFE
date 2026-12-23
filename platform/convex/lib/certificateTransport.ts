"use node";
import https from "node:https";
import { lookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import { createSecureContext, rootCertificates } from "node:tls";
import { isPublicWebhookAddress } from "./publicAddress";
import { certificateTlsPem } from "./certificateValidation";

export type TransportTarget = {
  body?: string;
  headers?: Record<string, string>;
  url: string;
  allowedOrigins: readonly string[];
  /** The only root accepted, in place of Node's. */
  ca?: string;
  /**
   * A link the server leaves out of its chain, added to the roots bundled with Node. Roots added
   * to the runtime (NODE_EXTRA_CA_CERTS) do not apply here. Ignored with `ca`.
   */
  chainLink?: string;
  timeoutMs?: number;
  maxBytes?: number;
};
/** `contentType` feeds only the diagnostics of unreadable answers, never a decision. */
export type TransportReply = {
  status: number;
  body: Buffer;
  contentType?: string | null;
  /** `Retry-After` as sent: seconds or an HTTP date. */
  retryAfter?: string | null;
};
/**
 * Errors of `certificateRequest` thrown while the request provably had not left: before the
 * connection, or before its TLS handshake ended, when no byte of the request can be on the wire.
 * Kept beside the error, whose message stays the code every caller reads. An error outside this
 * set proves nothing.
 */
const unsentErrors = new WeakSet<Error>();
export const provenUnsent = (error: unknown) => error instanceof Error && unsentErrors.has(error);

/** Targets/CA come from server configuration, never from certificate contents or user input. */
export async function certificateRequest(
  target: TransportTarget,
  material: { pfx: Buffer; password: Buffer },
  dependencies: { resolve?: typeof lookup; request?: typeof https.request } = {},
) {
  let url: URL;
  try {
    url = new URL(target.url);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.hash ||
      !target.allowedOrigins.includes(url.origin)
    )
      throw 0;
  } catch {
    const denied = new Error("CERTIFICATE_HOST_DENIED");
    unsentErrors.add(denied);
    throw denied;
  }
  const timeout = Math.min(target.timeoutMs ?? 15_000, 30_000);
  const maxBytes = Math.min(target.maxBytes ?? 1024 * 1024, 2 * 1024 * 1024);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeout);
  let abortLookup: (() => void) | undefined;
  let mayHaveLeft = false;
  try {
    const addresses = await Promise.race([
      (dependencies.resolve ?? lookup)(url.hostname, { all: true, verbatim: true }),
      new Promise<LookupAddress[]>((_, reject) => {
        abortLookup = () => reject(new Error("CERTIFICATE_TIMEOUT"));
        abort.signal.addEventListener("abort", abortLookup, { once: true });
      }),
    ]);
    if (!addresses.length || addresses.some((a) => !isPublicWebhookAddress(a.address)))
      throw new Error("CERTIFICATE_HOST_DENIED");
    const pem = certificateTlsPem(material.pfx, material.password);
    let secureContext;
    try {
      secureContext = createSecureContext({
        key: pem.key,
        cert: pem.cert,
        minVersion: "TLSv1.2",
        ...(target.ca
          ? { ca: target.ca }
          : target.chainLink
            ? { ca: [...rootCertificates, target.chainLink] }
            : {}),
      });
    } finally {
      pem.dispose();
    }
    const address = addresses[0]!;
    const tlsOptions = { secureContext };
    // From here the request may leave, unless its socket is seen before the handshake ends.
    mayHaveLeft = true;
    return await new Promise<TransportReply>((resolve, reject) => {
      const request = (dependencies.request ?? https.request)(
        url,
        {
          method: target.body === undefined ? "GET" : "POST",
          headers: target.headers,
          agent: false,
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
          servername: url.hostname,
          ...tlsOptions,
          maxHeaderSize: 16384,
          signal: abort.signal,
          lookup: (_host, options, callback) => {
            if (options.all) callback(null, [address]);
            else callback(null, address.address, address.family);
          },
        },
        (response) => {
          const status = response.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            reject(new Error("CERTIFICATE_REDIRECT_DENIED"));
            response.destroy();
            return;
          }
          const chunks: Buffer[] = [];
          let count = 0;
          response.on("data", (chunk: Buffer) => {
            count += chunk.length;
            if (count > maxBytes) {
              reject(new Error("CERTIFICATE_RESPONSE_LIMIT"));
              chunks.forEach((part) => part.fill(0));
              response.destroy();
              request.destroy();
            } else chunks.push(chunk);
          });
          response.on("end", () =>
            resolve({
              status,
              body: Buffer.concat(chunks),
              contentType: response.headers["content-type"] ?? null,
              retryAfter: response.headers["retry-after"] ?? null,
            }),
          );
          response.on("error", reject);
          response.on("aborted", () => reject(new Error("CERTIFICATE_NETWORK_ERROR")));
        },
      );
      request.on("error", reject);
      request.on("socket", (socket) => {
        if (!socket.connecting) return;
        mayHaveLeft = false;
        // `secure` comes as the handshake ends, also when the server's certificate is then
        // refused, which `secureConnect` does not report.
        for (const event of ["secure", "secureConnect"])
          socket.once(event, () => {
            mayHaveLeft = true;
          });
      });
      request.end(target.body);
    });
  } catch (error) {
    const failure = abort.signal.aborted
      ? new Error("CERTIFICATE_TIMEOUT")
      : error instanceof Error && error.message.startsWith("CERTIFICATE_")
        ? error
        : new Error("CERTIFICATE_NETWORK_ERROR");
    if (!mayHaveLeft) unsentErrors.add(failure);
    throw failure;
  } finally {
    clearTimeout(timer);
    if (abortLookup) abort.signal.removeEventListener("abort", abortLookup);
  }
}
