import { EventEmitter } from "node:events";
import type { lookup } from "node:dns/promises";
import type https from "node:https";
import { createSecureContext, rootCertificates } from "node:tls";
import { describe, expect, it, vi } from "vite-plus/test";
import { syntheticCertificate, syntheticServer } from "../../../tests/helpers/certificates";
import { certificateRequest, provenUnsent } from "./certificateTransport";

vi.mock("node:tls", async (original) => {
  const tls = await original<typeof import("node:tls")>();
  return { ...tls, createSecureContext: vi.fn(tls.createSecureContext) };
});

/**
 * When a failed call proves that nothing left (#590). The socket is simulated here; the same rule
 * runs over real TLS in `scripts/fiscal/prove-certificate-transport.ts`.
 */
const ORIGIN = "https://controlled.test";
vi.setSystemTime(Date.UTC(2026, 5, 15, 15));
const material = syntheticCertificate();
const address = (ip: string) =>
  (async () => [{ address: ip, family: 4 }]) as unknown as typeof lookup;

/** A request whose socket lives through `events`, in order, before the connection breaks. */
async function failure(
  events: string[],
  options: {
    connecting?: boolean;
    resolve?: typeof lookup;
    origins?: string[];
    trust?: { ca?: string; chainLink?: string };
  } = {},
) {
  const request = (() => {
    const socket = Object.assign(new EventEmitter(), { connecting: options.connecting ?? true });
    return Object.assign(new EventEmitter(), {
      destroy() {},
      end(this: EventEmitter) {
        this.emit("socket", socket);
        for (const event of events) socket.emit(event);
        this.emit("error", new Error("ECONNRESET"));
      },
    });
  }) as unknown as typeof https.request;
  return certificateRequest(
    {
      url: `${ORIGIN}/`,
      allowedOrigins: options.origins ?? [ORIGIN],
      body: "<a/>",
      ...options.trust,
    },
    material,
    { request, resolve: options.resolve ?? address("93.184.216.34") },
  ).then(
    () => null,
    (error: unknown) => error,
  );
}

describe("prova de que o pedido não saiu", () => {
  it.each([
    ["a conexão cai antes de abrir", failure([])],
    ["a conexão abre e cai no handshake", failure(["connect"])],
    ["o endereço é recusado", failure([], { origins: [] })],
    ["o endereço é privado", failure([], { resolve: address("127.0.0.1") })],
    [
      "o nome não resolve",
      failure([], {
        resolve: (async () => {
          throw new Error("ENOTFOUND");
        }) as unknown as typeof lookup,
      }),
    ],
  ])("%s: não saiu", async (_, error) => {
    expect(provenUnsent(await error)).toBe(true);
  });

  it.each([
    ["a conexão cai depois do handshake", failure(["connect", "secureConnect"])],
    ["o certificado do servidor é recusado ao fim do handshake", failure(["connect", "secure"])],
    ["o soquete já estava aberto", failure([], { connecting: false })],
  ])("%s: pode ter saído", async (_, error) => {
    expect(await error).toBeInstanceOf(Error);
    expect(provenUnsent(await error)).toBe(false);
  });

  it("outro erro com o mesmo código não prova nada", () => {
    expect(provenUnsent(new Error("CERTIFICATE_NETWORK_ERROR"))).toBe(false);
    expect(provenUnsent("CERTIFICATE_NETWORK_ERROR")).toBe(false);
  });
});

describe("raízes aceitas", () => {
  const link = syntheticServer("controlled.test").cert;
  it.each([
    ["sem nada, as do Node", {}, undefined],
    ["com o elo, as do Node e ele", { chainLink: link }, [...rootCertificates, link]],
    ["com a raiz fixada, só ela", { ca: link, chainLink: link }, link],
  ])("%s", async (_, trust, ca) => {
    await failure([], { trust });
    expect(vi.mocked(createSecureContext).mock.lastCall![0]!.ca).toEqual(ca);
  });
});
