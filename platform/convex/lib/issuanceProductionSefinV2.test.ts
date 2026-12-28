import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import * as certificateTransport from "./certificateTransport";
// Same source module the platform resolves under test, so the XSD catalog is registered once.
import { gunzipB64, gzipB64, validateDpsXml } from "../../../packages/fiscal-nfse/src/index";
import { usePlatformEnvironment } from "../../../tests/helpers/platform";
import {
  KEY,
  NOW,
  SEFIN,
  SEFIN_V2,
  code,
  fixture,
  json,
  nationalTaker,
  nfseOf,
  type Fixture,
} from "../../../tests/helpers/issuanceProduction";

/**
 * The two addresses of the production Sefin: `FNFE_ISSUANCE_SEFIN_API` chooses the one of a new
 * note, and the note keeps it to the end. Synthetic data and the mTLS call replaced: nothing here
 * reaches a tax authority.
 */
const LETTERED = "12ABC345000188";
const V101 = "nfse-1.01-20260209";
const V102 = "nfse-1.02-prodrest-20261208";

describe("endereço da Sefin de produção", () => {
  usePlatformEnvironment({
    siteUrl: "http://localhost:5199",
    convexSiteUrl: "http://127.0.0.1:3258",
    secret: "synthetic-issuance-production",
    now: NOW,
  });
  afterEach(() => vi.restoreAllMocks());

  const useApi = (value: string | undefined) => vi.stubEnv("FNFE_ISSUANCE_SEFIN_API", value);

  /** Both addresses replaced, each knowing only the notes it received. */
  function bothAddresses(options: { loseFirst?: boolean } = {}) {
    const sent = new Map<string, string>();
    let lose = options.loseFirst ?? false;
    const events: string[] = [];
    const missing = () =>
      json(404, { tipoAmbiente: 1, erros: [{ Codigo: "E2220", Descricao: "Não encontrada" }] });
    const spy = vi
      .spyOn(certificateTransport, "certificateRequest")
      .mockImplementation(async ({ url, body }) => {
        const base = [SEFIN, SEFIN_V2].find((candidate) => url.startsWith(`${candidate}/`));
        if (!base) return missing();
        const path = url.slice(base.length);
        if (body !== undefined && path === "/nfse") {
          const dps = gunzipB64(JSON.parse(String(body)).dpsXmlGZipB64);
          sent.set(base, dps);
          if (lose) {
            lose = false;
            throw new Error("CERTIFICATE_TIMEOUT");
          }
          return json(201, { chaveAcesso: KEY, nfseXmlGZipB64: gzipB64(nfseOf(dps)) });
        }
        const dps = sent.get(base);
        if (!dps) return missing();
        if (body !== undefined && path === `/nfse/${KEY}/eventos`) {
          events.push(gunzipB64(JSON.parse(String(body)).pedidoRegistroEventoXmlGZipB64));
          return json(201, { eventoXmlGZipB64: gzipB64("<evento>sintético</evento>") });
        }
        if (path.startsWith("/dps/")) return json(200, { tipoAmbiente: 1, chaveAcesso: KEY });
        if (path === `/nfse/${KEY}`) return json(200, { nfseXmlGZipB64: gzipB64(nfseOf(dps)) });
        return missing();
      });
    const calls = () =>
      spy.mock.calls.map(
        ([target]) =>
          `${target.body === undefined ? "GET" : "POST"} ${target.url.replace(/\/dps\/.*/, "/dps")}`,
      );
    return { calls, events };
  }

  async function released() {
    const f = await fixture();
    f.onProduction();
    await f.gate(true);
    return f;
  }

  /** Issues with the first answer lost, then cancels, with the variable changed after each step. */
  async function wholeCycle(f: Fixture, first: string | undefined, later: string | undefined) {
    const fake = bothAddresses({ loseFirst: true });
    useApi(first);
    const { issuance } = await f.request("ciclo");
    useApi(later);
    expect((await f.drive(issuance.operationId)).state).toBe("reconciling");
    expect((await f.drive(issuance.operationId)).state).toBe("succeeded");
    await f.cancel("ciclo-cancelar", issuance.id);
    const [cancellation] = (await f.rows()).cancellations;
    expect((await f.drive(cancellation!.operationId)).state).toBe("succeeded");
    expect(await f.issuanceRow(issuance.id)).toMatchObject({ state: "cancelled" });
    return { ...fake, issuance, dps: await f.dpsOf(issuance.id) };
  }
  const cycleAt = (base: string) => [
    `POST ${base}/nfse`,
    `GET ${base}/dps`,
    `GET ${base}/nfse/${KEY}`,
    `POST ${base}/nfse/${KEY}/eventos`,
  ];

  it("ligada, a nota sai em 1.02 no /v2 e termina lá, mesmo se a variável for retirada", async () => {
    const { calls, events, dps } = await wholeCycle(await released(), "v2", undefined);
    expect(calls()).toEqual(cycleAt(SEFIN_V2));
    expect(validateDpsXml(dps, V102)).toEqual({ valid: true });
    expect(dps).toContain("<tpAmb>1</tpAmb>");
    expect(events).toEqual([expect.stringMatching(/<pedRegEvento[^>]* versao="1\.02"/)]);
  });

  it("a nota aceita em 1.01 termina no endereço antigo, mesmo se a variável for ligada", async () => {
    const { calls, events, dps } = await wholeCycle(await released(), undefined, "v2");
    expect(calls()).toEqual(cycleAt(SEFIN));
    expect(validateDpsXml(dps, V101)).toEqual({ valid: true });
    expect(events).toEqual([expect.stringMatching(/<pedRegEvento[^>]* versao="1\.00"/)]);
  });

  it("só o valor exato liga, e ele não abre a emissão", async () => {
    const f = await released();
    const api = async () =>
      (await f.t.query(internal.operatorSummary.deployment, {})).issuanceSefinApi;
    for (const value of [undefined, "", "v1", "V2", "v2 ", "enabled"]) {
      useApi(value);
      expect(await api(), String(value)).toBe("v1");
    }
    useApi("v2");
    expect(await api()).toBe("v2");
    f.onProduction(null);
    expect(await code(f.request("cortada"))).toBe("ISSUANCE_PRODUCTION_DISABLED");
    f.onProduction();
    await f.gate(false);
    expect(await code(f.request("retirada"))).not.toBe("OK");
    expect((await f.rows()).numbers).toEqual([]);
  });

  it("o CNPJ com letras do tomador é aceito no /v2 e recusado no endereço antigo", async () => {
    const f = await released();
    const lettered = { taker: { ...nationalTaker, document: LETTERED } };
    expect(await code(f.request("antigo", lettered))).toBe("ISSUANCE_TAKER_CNPJ_UNSUPPORTED");
    expect((await f.rows()).numbers).toEqual([]);
    bothAddresses();
    useApi("v2");
    const { issuance } = await f.request("novo", lettered);
    expect((await f.drive(issuance.operationId)).state).toBe("succeeded");
    expect(await f.dpsOf(issuance.id)).toContain(`<toma><CNPJ>${LETTERED}</CNPJ>`);
  });

  it("a verificação da nota consulta o endereço em que ela foi emitida", async () => {
    const f = await released();
    const fake = bothAddresses();
    useApi("v2");
    const { issuance } = await f.request("verificar");
    await f.drive(issuance.operationId);
    useApi(undefined);
    const result = await f.t.action(internal.issuanceProbe.verifyIssued, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      issuanceId: issuance.id as Id<"issuances">,
      operator: "operador-freecorps",
      reason: "Verificação sintética do endereço",
    });
    expect(result).toMatchObject({ single: true, accessKey: KEY });
    expect(fake.calls().slice(1)).toEqual([
      `GET ${SEFIN_V2}/dps`,
      `GET ${SEFIN_V2}/nfse/${KEY}`,
      `GET ${SEFIN_V2}/nfse/${KEY}/eventos`,
    ]);
  });
});
