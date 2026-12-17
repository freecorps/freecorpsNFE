import { expect, it } from "vite-plus/test";
import { isPublicWebhookAddress } from "./publicAddress";
import { normalizeWebhookUrl } from "./webhookUrl";

// Regras puras de URL e endereço público de webhook, de platform/convex/lib/.
// O transporte que as aplica fica em webhookNetwork.test.ts, nesta pasta.
it("normaliza aliases DNS para a mesma URL de destino", () => {
  expect(normalizeWebhookUrl("https://EXAMPLE.com.:443/hook#fragment")).toBe(
    normalizeWebhookUrl("https://example.com/hook"),
  );
});

// Um endereço por faixa reservada: cada uma tem um ramo próprio de classificação.
it.each([
  "0.0.0.0",
  "127.0.0.1",
  "169.254.169.254",
  "192.168.1.1",
  "::1",
  "::ffff:127.0.0.1",
  "fc00::1",
  "2002:7f00:1::",
  "64:ff9b::7f00:1",
  "not-an-ip",
])("bloqueia endereço não público %s", (address) =>
  expect(isPublicWebhookAddress(address)).toBe(false),
);

it("permite endereço público", () => {
  expect(isPublicWebhookAddress("93.184.216.34")).toBe(true);
  expect(isPublicWebhookAddress("2606:4700:4700::1111")).toBe(true);
});

it.each([
  "http://example.com",
  "https://localhost.",
  "https://x.internal",
  "https://127.1",
  "https://0x7f000001",
  "https://[::1]",
  "https://user:password@example.com",
])("cadastro recusa destino %s", (url) => expect(() => normalizeWebhookUrl(url)).toThrow());
