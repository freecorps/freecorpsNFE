/// <reference types="vite/client" />
import { describe, expect, it } from "vite-plus/test";
import ts from "typescript";
import example from "../../examples/nfse-issuance.ts?raw";
import { FreecorpsClient, FreecorpsError } from "../../packages/sdk/src/index";
import { drive } from "../../tests/helpers/issuance";
import {
  ISSUANCE_SCOPES,
  issuerScope,
  nfseProfile,
  platformTest,
  syntheticApiKey,
  usePlatformEnvironment,
} from "../../tests/helpers/platform";
import { hashApiKey } from "./lib/apiKeyCrypto";

/**
 * /developer/nfse-issuance.ts, the script of /docs/emitir-nfse (#1426), against the simulated
 * authority: what it saves, and what running it again with the same key does. Its types are checked
 * against the SDK npm serves in scripts/contracts/examples-published-sdk.test.ts.
 */
usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3267",
  secret: "synthetic-nfse-guide",
  now: Date.UTC(2026, 9, 8, 15),
});

async function fixture() {
  const t = platformTest();
  const secret = syntheticApiKey();
  const scope = await issuerScope(t, {
    keyHash: await hashApiKey(secret),
    kind: "declared",
    grantScopes: ISSUANCE_SCOPES,
    keyScopes: ISSUANCE_SCOPES,
  });
  await nfseProfile(t, scope);
  return { t, scope, secret };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Runs the script; `lost` loses the answer of the request the server already accepted. */
async function run(f: Fixture, env: Record<string, string> = {}, lost = false) {
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (/^\/v1\/issuances\/\w+$/.test(url.pathname) && (init?.method ?? "GET") === "GET")
      for (const op of await f.t.run((ctx) => ctx.db.query("operations").collect()))
        await drive(f.t, op._id, 6);
    const response = await f.t.fetch(url.pathname + url.search, init);
    if (lost && init?.method === "POST") throw new TypeError("connection reset");
    return response;
  };
  class Client extends FreecorpsClient {
    constructor(options: ConstructorParameters<typeof FreecorpsClient>[0]) {
      super({ ...options, fetch, maxRetries: 0 });
    }
  }
  const saved = new Map<string, Uint8Array>();
  const printed: string[] = [];
  const script = ts
    .transpile(example, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext })
    .replace(/^import .*$/gm, "");
  const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
  const parameters = {
    FreecorpsClient: Client,
    FreecorpsError,
    fetch,
    delay: async () => {},
    writeFileSync: (name: string, bytes: Uint8Array) => void saved.set(name, bytes),
    console: { log: (line: string) => void printed.push(line) },
    process: {
      env: {
        FREECORPS_BASE_URL: "https://api.example.invalid",
        FREECORPS_API_KEY: f.secret,
        FREECORPS_COMPANY_ID: f.scope.companyId,
        FREECORPS_IDEMPOTENCY_KEY: "nota-1426",
        ...env,
      },
    },
  };
  await new AsyncFunction(...Object.keys(parameters), script)(...Object.values(parameters));
  return { printed, saved };
}
const notes = (f: Fixture) => f.t.run((ctx) => ctx.db.query("issuances").collect());

describe("exemplo de emissão de NFS-e em Node.js (#1426)", () => {
  it("vai do pedido ao XML e ao DANFSe, e repetir com a mesma chave não emite outra nota", async () => {
    const f = await fixture();
    const first = await run(f);
    const [note] = await notes(f);
    expect(first.printed).toEqual([
      `Emissão ${note!._id}: authorized`,
      `Salvo: nfse-${note!._id}.xml`,
      `Salvo: danfse-${note!._id}.pdf`,
    ]);
    const text = (name: string) => new TextDecoder("latin1").decode(first.saved.get(name));
    expect(text(`nfse-${note!._id}.xml`)).toContain("<NFSe");
    expect(text(`danfse-${note!._id}.pdf`)).toMatch(/^%PDF-/);

    expect((await run(f)).printed).toEqual(first.printed);
    expect(await notes(f)).toHaveLength(1);
  });

  it("resposta perdida: a segunda execução segue a nota que o servidor já aceitou", async () => {
    const f = await fixture();
    await expect(run(f, {}, true)).rejects.toThrow("Rode de novo com a mesma");
    const [accepted] = await notes(f);
    expect(accepted).toBeDefined();
    expect((await run(f)).printed[0]).toBe(`Emissão ${accepted!._id}: authorized`);
    expect(await notes(f)).toHaveLength(1);
  });

  it("a rejeição simulada sai com o código e sem arquivo", async () => {
    const f = await fixture();
    const { printed, saved } = await run(f, {
      FREECORPS_DESCRIPTION: "Serviço sintético [simular:rejeicao]",
    });
    expect(printed).toEqual([
      expect.stringMatching(/^Emissão \w+: rejected \(ADN_REJECTED\)$/),
      expect.stringMatching(/^Motivo: SIM100 \S/),
    ]);
    expect(saved.size).toBe(0);
  });
});
