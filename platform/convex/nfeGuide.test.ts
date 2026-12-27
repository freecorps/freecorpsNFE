/// <reference types="vite/client" />
import { describe, expect, it } from "vite-plus/test";
import ts from "typescript";
import simulator from "./nfeIssuanceSimulator.ts?raw";
import guide from "../../apps/docs/content/docs/emitir-nfe.mdx?raw";
import { FreecorpsClient } from "../../packages/sdk/src/index";
import { drive } from "../../tests/helpers/issuance";
import { guideBlock } from "../../tests/helpers/guide";
import { nfeFixture, nfeView, type NfeFixture } from "../../tests/helpers/nfeIssuance";
import { usePlatformEnvironment } from "../../tests/helpers/platform";
import type { Id } from "./_generated/dataModel";

/**
 * The guide /docs/emitir-nfe against the server it describes (#1366): its request, its script and
 * its marker tables run on the simulated authorizer. The script's types are checked in
 * scripts/contracts/examples-published-sdk.test.ts.
 */
usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3259",
  secret: "synthetic-nfe-guide",
  now: Date.UTC(2026, 11, 10, 12),
});

type Body = Record<string, unknown>;
type View = Awaited<ReturnType<typeof nfeView>>;

const filled = (f: NfeFixture, title: string): Body => ({
  ...(JSON.parse(guideBlock(guide, title)) as Body),
  companyId: f.scope.companyId,
});
const send = (f: NfeFixture, path: string, key: string, body: Body) =>
  f.t.fetch(path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${f.secret}`,
      "X-Environment": "sandbox",
      "Idempotency-Key": key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
async function issue(f: NfeFixture, key: string, fields: Body = {}) {
  const answer = await send(f, "/v1/nfe-issuances", key, {
    ...filled(f, "pedido.json"),
    ...fields,
  });
  expect(answer.status).toBe(202);
  const { data } = (await answer.json()) as { data: { issuance: View } };
  await drive(f.t, data.issuance.operationId as Id<"operations">, 8);
  return nfeView(f, data.issuance.id);
}
/** The rows of the table after `heading`: the marker, and the last column. */
function markers(from: string, to: string) {
  const section = guide.slice(guide.indexOf(from), guide.indexOf(to));
  const rows = [...section.matchAll(/^\| (?:`\[simular:(\w+)\]`|\(nenhum\)) .*\| ([^|]+?) *\|$/gm)];
  return rows.map(([, name, last]) => [name ?? null, last!.replaceAll("`", "")] as const);
}
const issuing = markers("um marcador em `additionalInfo`", "Em `justification`");
const deciding = markers("Em `justification`", "Os nomes não são todos");
const mark = (name: string | null) => (name ? ` [simular:${name}]` : "");

describe("guia de emissão de NF-e no sandbox (#1366)", () => {
  it("o script pede a nota do pedido.json, espera o desfecho e salva o XML autorizado", async () => {
    const f = await nfeFixture();
    const saved = new Map<string, Uint8Array>();
    const printed: unknown[][] = [];
    const requested: string[] = [];
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      requested.push(`${url.origin} ${init?.method ?? "GET"}`);
      const operation = /^\/v1\/operations\/(\w+)$/.exec(url.pathname)?.[1];
      if (operation) await drive(f.t, operation as Id<"operations">, 8);
      return f.t.fetch(url.pathname + url.search, init);
    };
    class Client extends FreecorpsClient {
      constructor(options: ConstructorParameters<typeof FreecorpsClient>[0]) {
        super({ ...options, fetch });
      }
    }
    const script = ts
      .transpile(guideBlock(guide, "emitir-nfe.ts"), {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      })
      .replace(/^import .*$/gm, "");
    const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
    const run = new AsyncFunction(
      "FreecorpsClient",
      "readFile",
      "writeFile",
      "process",
      "console",
      script,
    );
    await run(
      Client,
      async () => JSON.stringify(filled(f, "pedido.json")),
      async (name: string, bytes: Uint8Array) => void saved.set(name, bytes),
      { env: { FREECORPS_API_KEY: f.secret } },
      { log: (...values: unknown[]) => printed.push(values) },
    );
    expect(printed).toEqual([["authorized", "succeeded", 1, []]]);
    expect(new TextDecoder().decode(saved.get("nota.xml"))).toMatch(/<nfeProc[\s\S]*<tpAmb>2</);
    expect(requested[0]).toBe("https://api.nfe.freecorps.com.br POST");
    // The curl of the page asks for the same note: same key and body, no second number.
    const curl = guideBlock(guide, "Pedir com curl");
    const key = /Idempotency-Key: ([\w-]+)/.exec(curl)![1]!;
    const path = /https:\/\/api\.nfe\.freecorps\.com\.br(\/\S+)/.exec(curl)![1]!;
    const again = await send(f, path, key, filled(f, "pedido.json"));
    expect(await again.json()).toMatchObject({
      data: { reused: true, issuance: { state: "authorized", number: 1 } },
    });
  });

  it("as tabelas trazem cada marcador do simulador", () => {
    const read = (field: string) => [
      ...new Set(
        [...simulator.matchAll(new RegExp(`marker\\(${field}, "(\\w+)"\\)`, "g"))].map(
          (m) => m[1]!,
        ),
      ),
    ];
    expect(read("info").length).toBeGreaterThan(0);
    expect(issuing.flatMap(([name]) => name ?? []).sort()).toEqual(read("info").sort());
    expect(deciding.flatMap(([name]) => name ?? []).sort()).toEqual(read("justification").sort());
  });

  it.each(issuing)("a emissão com o marcador %s termina em %s", async (name, state) => {
    const f = await nfeFixture();
    const view = await issue(f, "nota", { additionalInfo: `Pedido sintético${mark(name)}` });
    expect(view.state).toBe(state);
    expect(view.recoveredByConsult).toBe(name === "timeout" || name === "duplicidade");
    if (name === "rejeicao") expect(view.rejections).toMatchObject([{ code: "SIM100" }]);
    if (name === "denegacao") expect(view.protocol).toMatchObject({ status: "302" });
  });

  it.each([[null] as const, ...deciding.map(([name]) => [name] as const)])(
    "cancelamento e inutilização com o marcador %s",
    async (name) => {
      const f = await nfeFixture();
      const body = filled(f, "Corpo do cancelamento e da inutilização");
      body.justification = `${body.justification as string}${mark(name)}`;
      const refused = name === "rejeicao";

      const authorized = await issue(f, "cancelar");
      const path = `/v1/nfe-issuances/${authorized.id}/cancellation`;
      expect((await send(f, path, "cancelamento", body)).status).toBe(202);
      const asked = await nfeView(f, authorized.id);
      expect([asked.state, asked.cancellations[0]!.state]).toEqual(["authorized", "processing"]);
      await drive(f.t, asked.cancellations[0]!.operationId as Id<"operations">, 8);
      const cancelled = await nfeView(f, authorized.id);
      expect([cancelled.state, cancelled.cancellations[0]!.state]).toEqual(
        refused ? ["authorized", "rejected"] : ["cancelled", "registered"],
      );
      if (refused)
        expect(cancelled.cancellations[0]!.rejections).toMatchObject([{ code: "SIM100" }]);

      const rejected = await issue(f, "inutilizar", { additionalInfo: "[simular:rejeicao]" });
      const voiding = `/v1/nfe-issuances/${rejected.id}/voiding`;
      expect((await send(f, voiding, "inutilizacao", body)).status).toBe(202);
      expect((await nfeView(f, rejected.id)).voiding).toMatchObject({ state: "processing" });
      const operation = await f.t.run((ctx) => ctx.db.query("nfeVoidings").first());
      await drive(f.t, operation!.operationId, 8);
      const ended = await nfeView(f, rejected.id);
      expect(ended.state).toBe(refused ? "rejected" : "voided");
      if (refused) expect(ended.voiding).toBeNull();
    },
  );
});
