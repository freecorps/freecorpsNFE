import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import {
  buildDpsId,
  dpsUrl,
  eventsUrl,
  extractRejections,
  gunzipB64,
  gzipB64,
  isNfseTargetId,
  nacional,
  NFSE_TARGET_IDS,
  nfseUrl,
  resolveEndpoint,
  submitUrl,
  verifySignature,
  type CancelEventInput,
  type NfseContext,
  type NfseHttpRequest,
  type NfseHttpResponse,
  type NfseTarget,
} from "./src/index";
import { campinasInput, nationalInput, PRESTADOR_CNPJ, signerKeys } from "./tests/inputs";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/adn/${name}`, import.meta.url), "utf8");
const NFSE_XML = fixture("nfse-autorizada.xml");
const CHAVE = "3".repeat(50);
const SEFIN: NfseTarget = { id: "sefin-nacional", environment: "producao-restrita" };
const CAMPINAS: NfseTarget = { id: "campinas-adn", environment: "producao-restrita" };

/** Transporte gravador: responde da fila, ou lança o erro dado. */
function recorder(...replies: (NfseHttpResponse | Error)[]) {
  const requests: NfseHttpRequest[] = [];
  const transport = async (request: NfseHttpRequest) => {
    requests.push(request);
    const reply = replies.shift();
    if (!reply) throw new Error("resposta não programada");
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { requests, transport };
}

const ctx = (transport: NfseContext["transport"], target = SEFIN): NfseContext => ({
  signer: signerKeys(),
  transport,
  target,
});
const authorized = (status = 201) => ({
  status,
  body: JSON.stringify({ chaveAcesso: CHAVE, nfseXmlGZipB64: gzipB64(NFSE_XML) }),
});

describe("alvos", () => {
  it("sefin-nacional: hosts por ambiente, envio em /nfse, RSA-SHA256", () => {
    expect(resolveEndpoint({ id: "sefin-nacional", environment: "producao" })).toEqual({
      id: "sefin-nacional",
      environment: "producao",
      host: "sefin.nfse.gov.br",
      basePath: "/SefinNacional",
      submitPath: "/nfse",
      dpsPath: "/dps",
      dpsIdForm: "digits",
      nfsePath: "/nfse",
      signature: "rsa-sha256",
      tpAmb: 1,
    });
    expect(resolveEndpoint(SEFIN).host).toBe("sefin.producaorestrita.nfse.gov.br");
  });

  it("sefin-nacional v2: só na produção, com os mesmos caminhos sob /v2", () => {
    const v2 = { id: "sefin-nacional", environment: "producao", api: "v2" } as const;
    const endpoint = resolveEndpoint(v2);
    const { api: _, ...old } = v2;
    expect(endpoint).toEqual({ ...resolveEndpoint(old), api: "v2", basePath: "/v2" });
    expect(submitUrl(endpoint)).toBe("https://sefin.nfse.gov.br/v2/nfse");
    for (const target of [
      { ...v2, environment: "producao-restrita" },
      { ...v2, id: "campinas-adn" },
      { ...v2, api: "v3" },
    ])
      expect(() => resolveEndpoint(target as never)).toThrow(
        expect.objectContaining({ code: "TARGET_INVALID" }),
      );
  });

  it("campinas-adn: hosts do guia de 18/09/2026, base /notafiscal-ws/nfse, RSA-SHA1", () => {
    expect(resolveEndpoint({ id: "campinas-adn", environment: "producao" })).toEqual({
      id: "campinas-adn",
      environment: "producao",
      host: "nfseapi.campinas.sp.gov.br",
      basePath: "/notafiscal-ws/nfse",
      submitPath: "",
      dpsPath: "/dps",
      dpsIdForm: "prefixed",
      nfsePath: "",
      signature: "rsa-sha1",
      tpAmb: 1,
    });
    expect(resolveEndpoint(CAMPINAS)).toMatchObject({
      host: "preprod-nfseapi.ima.sp.gov.br",
      basePath: "/notafiscal-ws/nfse",
      tpAmb: 2,
    });
  });

  // Sefin: /SefinNacional + /nfse, /dps/{id}, /nfse/{chave}, /nfse/{chave}/eventos.
  // IMA (guia de 18/09/2026): base /notafiscal-ws/nfse + "", /dps/{id}, /{chave}, /{chave}/eventos.
  it.each([
    [
      "sefin-nacional",
      "producao-restrita",
      "https://sefin.producaorestrita.nfse.gov.br/SefinNacional",
      ["/nfse", "/dps/", "/nfse/", "/nfse/"],
      "digits",
    ],
    [
      "campinas-adn",
      "producao-restrita",
      "https://preprod-nfseapi.ima.sp.gov.br/notafiscal-ws/nfse",
      ["", "/dps/", "/", "/"],
      "prefixed",
    ],
  ] as const)(
    "URLs de %s em %s: envio, consulta por DPS, NFS-e e eventos",
    (id, environment, base, paths, form) => {
      const endpoint = resolveEndpoint({ id, environment });
      const dpsId = buildDpsId(nationalInput);
      expect(submitUrl(endpoint)).toBe(`${base}${paths[0]}`);
      // A Sefin consulta pelos 42 dígitos (E2400 com o prefixo); a IMA, pelo Id inteiro.
      expect(dpsUrl(endpoint, dpsId)).toBe(
        `${base}${paths[1]}${form === "digits" ? dpsId.slice(3) : dpsId}`,
      );
      expect(nfseUrl(endpoint, CHAVE)).toBe(`${base}${paths[2]}${CHAVE}`);
      expect(eventsUrl(endpoint, CHAVE)).toBe(`${base}${paths[3]}${CHAVE}/eventos`);
    },
  );

  it("recusa alvo e ambiente desconhecidos", () => {
    expect(() =>
      resolveEndpoint({ id: "abrasf" as "sefin-nacional", environment: "producao" }),
    ).toThrow(/desconhecido/);
    expect(() =>
      resolveEndpoint({ id: "sefin-nacional", environment: "homologacao" as "producao" }),
    ).toThrow(/Ambiente/);
  });

  it("reconhece só os alvos com endpoint, sem aceitar nomes herdados do objeto", () => {
    expect(NFSE_TARGET_IDS).toEqual(["sefin-nacional", "campinas-adn"]);
    for (const value of ["abrasf", "toString", "__proto__", "SEFIN-NACIONAL"])
      expect(isNfseTargetId(value)).toBe(false);
  });
});

describe("issue", () => {
  it("envia a DPS assinada em gzip+base64 e devolve a NFS-e autorizada", async () => {
    const { requests, transport } = recorder(authorized());
    const outcome = await nacional.issue({ dps: nationalInput }, ctx(transport));
    expect(outcome).toMatchObject({
      kind: "success",
      dpsId: buildDpsId(nationalInput),
      chaveAcesso: CHAVE,
      nfseXml: NFSE_XML,
      httpStatus: 201,
    });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request!.method).toBe("POST");
    expect(request!.url).toBe("https://sefin.producaorestrita.nfse.gov.br/SefinNacional/nfse");
    expect(request!.headers["Content-Type"]).toBe("application/json");
    const sent = gunzipB64(JSON.parse(request!.body!).dpsXmlGZipB64);
    expect(sent).toBe(outcome.signedDpsXml);
    expect(sent).toContain("xmldsig-more#rsa-sha256");
    expect(verifySignature(sent, signerKeys().certificatePem)).toBe(true);
  });

  it("submitDps reenvia o mesmo XML persistido, byte a byte, sem reassinar", async () => {
    const first = recorder(authorized());
    const issued = await nacional.issue({ dps: nationalInput }, ctx(first.transport));
    const second = recorder(authorized());
    const resent = await nacional.submitDps(
      { dpsId: issued.dpsId!, signedDpsXml: issued.signedDpsXml! },
      { transport: second.transport, target: SEFIN },
    );
    expect(resent).toMatchObject({ kind: "success", dpsId: issued.dpsId, chaveAcesso: CHAVE });
    expect(gunzipB64(JSON.parse(second.requests[0]!.body!).dpsXmlGZipB64)).toBe(
      issued.signedDpsXml,
    );
  });

  it("submitDps recusa Id divergente ou ambiente trocado sem enviar", async () => {
    const { requests, transport } = recorder();
    const { signedDpsXml, dpsId } = await nacional.issue(
      { dps: nationalInput },
      ctx(recorder(authorized()).transport),
    );
    const other = buildDpsId({ ...nationalInput, nDPS: 43 });
    expect(
      await nacional.submitDps(
        { dpsId: other, signedDpsXml: signedDpsXml! },
        { transport, target: SEFIN },
      ),
    ).toMatchObject({ kind: "definitive", code: "DPS_ID_MISMATCH", sent: false });
    expect(
      await nacional.submitDps(
        { dpsId: dpsId!, signedDpsXml: signedDpsXml! },
        { transport, target: { id: "sefin-nacional", environment: "producao" } },
      ),
    ).toMatchObject({ kind: "definitive", code: "ENVIRONMENT_MISMATCH", sent: false });
    expect(requests).toHaveLength(0);
  });

  it("submitDps confere Id e tpAmb no infDPS parseado, não no texto", async () => {
    const { requests, transport } = recorder();
    const issued = await nacional.issue(
      { dps: nationalInput },
      ctx(recorder(authorized()).transport),
    );
    const xml = issued.signedDpsXml!;
    const dpsId = issued.dpsId!;
    const submit = (signedDpsXml: string, id = dpsId) =>
      nacional.submitDps({ dpsId: id, signedDpsXml }, { transport, target: SEFIN });
    const refused = (code: string) => ({ kind: "definitive", code, sent: false });

    // O Id esperado só aparece num comentário; o infDPS enviado é de outra DPS.
    const other = buildDpsId({ ...nationalInput, nDPS: 43 });
    expect(await submit(xml.replace("<DPS ", `<!-- Id="${other}" --><DPS `), other)).toMatchObject(
      refused("DPS_ID_MISMATCH"),
    );
    // O tpAmb esperado só aparece fora do infDPS; o enviado é de produção.
    const production = xml.replace("<tpAmb>2</tpAmb>", "<tpAmb>1</tpAmb>");
    expect(await submit(production.replace("<DPS ", "<!--<tpAmb>2</tpAmb>--><DPS "))).toMatchObject(
      refused("ENVIRONMENT_MISMATCH"),
    );
    expect(
      await submit(production.replace("</DPS>", '<x:tpAmb xmlns:x="urn:x">2</x:tpAmb></DPS>')),
    ).toMatchObject(refused("ENVIRONMENT_MISMATCH"));
    // Mais de um alvo e XML malformado.
    expect(
      await submit(xml.replace("</DPS>", `<infDPS Id="${dpsId}"><tpAmb>2</tpAmb></infDPS></DPS>`)),
    ).toMatchObject(refused("DPS_ID_MISMATCH"));
    expect(await submit(xml.replace("</DPS>", ""))).toMatchObject(refused("DPS_ID_MISMATCH"));
    // DTD e encoding diferente de UTF-8 mudam o que outro parser lê.
    expect(await submit(xml.replace("<DPS ", "<!DOCTYPE DPS []><DPS "))).toMatchObject(
      refused("DPS_ID_MISMATCH"),
    );
    expect(await submit(xml.replace('encoding="UTF-8"', 'encoding="UTF-7"'))).toMatchObject(
      refused("DPS_ID_MISMATCH"),
    );
    expect(requests).toHaveLength(0);
  });

  it("Campinas envia na base nova (guia de 18/09/2026) com RSA-SHA1", async () => {
    const { requests, transport } = recorder(authorized());
    const outcome = await nacional.issue({ dps: campinasInput }, ctx(transport, CAMPINAS));
    expect(outcome.kind).toBe("success");
    expect(requests[0]!.url).toBe("https://preprod-nfseapi.ima.sp.gov.br/notafiscal-ws/nfse");
    expect(outcome.signedDpsXml).toContain("xmldsig#rsa-sha1");
  });

  it("rejeição 400 com erros estruturados é definitiva e preserva todos os códigos", async () => {
    const { transport } = recorder({ status: 400, body: fixture("rejeicao-e0714.json") });
    const outcome = await nacional.issue({ dps: nationalInput }, ctx(transport));
    expect(outcome).toMatchObject({
      kind: "definitive",
      code: "ADN_REJECTED",
      sent: true,
      httpStatus: 400,
    });
    expect(outcome.kind === "definitive" && outcome.rejections).toEqual([
      {
        code: "E0714",
        message: "Algoritmo de assinatura não suportado (mensagem sintética de teste).",
        complement: "SignatureMethod rsa-sha256",
      },
      {
        code: "E0316",
        message: "cNBS obrigatório (mensagem sintética de teste).",
        complement: null,
      },
    ]);
  });

  it("'já existe NFS-e para a DPS' é incerto: reconciliar pela consulta", async () => {
    const { transport } = recorder({ status: 400, body: fixture("rejeicao-dps-existente.json") });
    const outcome = await nacional.issue({ dps: nationalInput }, ctx(transport));
    expect(outcome).toMatchObject({ kind: "uncertain", code: "DPS_ALREADY_EXISTS" });
  });

  it.each([
    ["no código", { Codigo: "DPS_DUPLICADA" }],
    ["no complemento", { Codigo: "E9", Descricao: "Rejeição", Complemento: "DPS já existe" }],
  ])("duplicidade sinalizada %s também é incerta", async (_label, erro) => {
    const { transport } = recorder({ status: 400, body: JSON.stringify({ erros: [erro] }) });
    const outcome = await nacional.issue({ dps: nationalInput }, ctx(transport));
    expect(outcome).toMatchObject({ kind: "uncertain", code: "DPS_ALREADY_EXISTS" });
  });

  it("2xx fora do formato da Sefin é incerto, com diagnóstico sem valores (09/10/2026)", async () => {
    const { transport } = recorder({
      status: 201,
      body: JSON.stringify({ numero: "987", protocolo: "abc", [CHAVE]: 1 }),
      contentType: "application/json",
    });
    const outcome = await nacional.issue({ dps: campinasInput }, ctx(transport, CAMPINAS));
    expect(outcome).toMatchObject({
      kind: "uncertain",
      code: "RESPONSE_UNREADABLE",
      httpStatus: 201,
      diagnostic: {
        httpStatus: 201,
        contentType: "application/json",
        body: "json-object",
        keys: ["numero", "protocolo"],
      },
    });
    const { signedDpsXml: _xml, ...rest } = outcome;
    expect(JSON.stringify(rest)).not.toMatch(/987|abc|3{50}/);
  });

  it("rejeição só com código é incerta: sem texto não se descarta duplicidade", async () => {
    const { transport } = recorder({
      status: 400,
      body: JSON.stringify({ erros: [{ Codigo: "E0001" }] }),
    });
    const outcome = await nacional.issue({ dps: nationalInput }, ctx(transport));
    expect(outcome).toMatchObject({
      kind: "uncertain",
      code: "RESPONSE_UNREADABLE",
      rejections: [{ code: "E0001", message: "", complement: null }],
    });
  });

  it.each([
    [503, "ADN_UNAVAILABLE"],
    [429, "ADN_RATE_LIMITED"],
    [403, "ADN_ACCESS_DENIED"],
  ])("HTTP %s é transitório (%s), inclusive com corpo HTML", async (status, code) => {
    const { transport } = recorder({ status, body: fixture("gateway-503.html") });
    const outcome = await nacional.issue({ dps: nationalInput }, ctx(transport));
    expect(outcome).toMatchObject({ kind: "transient", code, httpStatus: status });
    expect(outcome.dpsId).toBe(buildDpsId(nationalInput));
  });

  it("exceção do transporte após o envio (timeout) é incerta", async () => {
    const { transport } = recorder(new Error("timeout de 30s"));
    const outcome = await nacional.issue({ dps: nationalInput }, ctx(transport));
    expect(outcome).toMatchObject({
      kind: "uncertain",
      code: "TRANSPORT_UNCERTAIN",
      httpStatus: null,
      dpsId: buildDpsId(nationalInput),
    });
    expect(outcome.signedDpsXml).toContain("<Signature");
  });

  it.each([
    ["4xx sem JSON", { status: 400, body: "<html>bad request</html>" }, "RESPONSE_UNREADABLE"],
    [
      "201 sem NFS-e",
      { status: 201, body: JSON.stringify({ chaveAcesso: CHAVE }) },
      "RESPONSE_UNREADABLE",
    ],
    [
      "201 com gzip corrompido",
      { status: 201, body: JSON.stringify({ chaveAcesso: CHAVE, nfseXmlGZipB64: "bm9wZQ==" }) },
      "RESPONSE_UNREADABLE",
    ],
    [
      "201 com chave fora do formato",
      {
        status: 201,
        body: JSON.stringify({ chaveAcesso: "123", nfseXmlGZipB64: gzipB64(NFSE_XML) }),
      },
      "RESPONSE_UNREADABLE",
    ],
    ["302", { status: 302, body: "" }, "HTTP_UNEXPECTED"],
  ])("%s é incerto", async (_label, response, code) => {
    const { transport } = recorder(response);
    const outcome = await nacional.issue({ dps: nationalInput }, ctx(transport));
    expect(outcome).toMatchObject({ kind: "uncertain", code });
  });

  it("transporte que devolve objeto inválido é incerto", async () => {
    const transport = async () => ({ status: 201 }) as unknown as NfseHttpResponse;
    const outcome = await nacional.issue({ dps: nationalInput }, ctx(transport));
    expect(outcome).toMatchObject({ kind: "uncertain", code: "TRANSPORT_UNCERTAIN" });
  });

  it("tpAmb divergente do ambiente é definitivo e nada é enviado", async () => {
    const { requests, transport } = recorder();
    const outcome = await nacional.issue(
      { dps: nationalInput },
      ctx(transport, { id: "sefin-nacional", environment: "producao" }),
    );
    expect(outcome).toMatchObject({
      kind: "definitive",
      code: "ENVIRONMENT_MISMATCH",
      sent: false,
    });
    expect(requests).toHaveLength(0);
  });

  it("entrada inválida é definitiva, com mensagem pt-BR, e nada é enviado", async () => {
    const { requests, transport } = recorder();
    const valores = { ...nationalInput.valores, vServ: "1.234" };
    const outcome = await nacional.issue({ dps: { ...nationalInput, valores } }, ctx(transport));
    expect(outcome).toMatchObject({ kind: "definitive", code: "DECIMAL_PRECISION", sent: false });
    expect(outcome.kind === "definitive" && !outcome.sent && outcome.message).toMatch(
      /casas decimais/,
    );
    expect(requests).toHaveLength(0);
  });
});

describe("consultByDps", () => {
  const dpsId = buildDpsId(nationalInput);

  it("200 com chave recupera a autorização", async () => {
    const { requests, transport } = recorder({
      status: 200,
      body: JSON.stringify({ chaveAcesso: CHAVE }),
    });
    expect(await nacional.consultByDps(dpsId, { transport, target: SEFIN })).toEqual({
      kind: "found",
      dpsId,
      chaveAcesso: CHAVE,
      httpStatus: 200,
    });
    expect(requests[0]).toMatchObject({
      method: "GET",
      // Os 42 dígitos, sem o prefixo: com ele, a Sefin restrita responde E2400.
      url: `https://sefin.producaorestrita.nfse.gov.br/SefinNacional/dps/${dpsId.slice(3)}`,
    });
    expect(dpsId).toMatch(/^DPS\d{42}$/);
  });

  it("Campinas consulta em {base}/dps/{id} (prova de 09/10/2026, #197)", async () => {
    const { requests, transport } = recorder({
      status: 200,
      body: JSON.stringify({
        tipoAmbiente: 2,
        versaoAplicativo: "x",
        dataHoraProcessamento: "2026-10-09T10:00:00-03:00",
        chaveAcesso: CHAVE,
      }),
    });
    expect(await nacional.consultByDps(dpsId, { transport, target: CAMPINAS })).toMatchObject({
      kind: "found",
      chaveAcesso: CHAVE,
    });
    expect(requests[0]!.url).toBe(
      `https://preprod-nfseapi.ima.sp.gov.br/notafiscal-ws/nfse/dps/${dpsId}`,
    );
  });

  it("aceita a chave como Id da NFS-e (NFS + 50 posições) e devolve só a chave", async () => {
    const { transport } = recorder({
      status: 200,
      body: JSON.stringify({ chaveAcesso: `NFS${CHAVE}` }),
    });
    expect(await nacional.consultByDps(dpsId, { transport, target: CAMPINAS })).toMatchObject({
      kind: "found",
      chaveAcesso: CHAVE,
    });
  });

  it.each([
    // Envelope do padrão nacional, como a IMA devolve no 404 de DPS ausente.
    { tipoAmbiente: 2, versaoAplicativo: "1.0", dataHoraProcessamento: "2026-10-09T10:00:00" },
    { erros: [{ Codigo: "E0001", Descricao: "DPS não encontrada" }] },
  ])("404 com o JSON do fisco confirma inexistência (%#)", async (body) => {
    const { transport } = recorder({ status: 404, body: JSON.stringify(body) });
    expect(await nacional.consultByDps(dpsId, { transport, target: SEFIN })).toEqual({
      kind: "not-found",
      dpsId,
      httpStatus: 404,
    });
  });

  it.each([
    [
      { status: 404, body: "", contentType: null },
      { httpStatus: 404, contentType: null, body: "empty", keys: [] },
    ],
    [
      {
        status: 404,
        body: "<!DOCTYPE html><html><body>Not Found</body></html>",
        contentType: "text/html; charset=UTF-8",
      },
      { httpStatus: 404, contentType: "text/html", body: "html", keys: [] },
    ],
    [
      // Erro de rota do servidor de aplicação: JSON, mas não o do fisco.
      {
        status: 404,
        body: JSON.stringify({
          timestamp: "2026-10-09T13:00:00.000+00:00",
          status: 404,
          error: "Not Found",
          path: "/notafiscal-ws/dps/x",
        }),
        contentType: "application/json",
      },
      {
        httpStatus: 404,
        contentType: "application/json",
        body: "json-object",
        keys: ["timestamp", "status", "error", "path"],
      },
    ],
  ])(
    "404 sem o JSON do fisco é inconclusivo e não libera reenvio (%#)",
    async (reply, diagnostic) => {
      const { transport } = recorder(reply);
      expect(await nacional.consultByDps(dpsId, { transport, target: CAMPINAS })).toEqual({
        kind: "uncertain",
        dpsId,
        code: "CONSULT_INCONCLUSIVE",
        httpStatus: 404,
        diagnostic,
      });
    },
  );

  it("o diagnóstico guarda só nomes de chaves, nunca valores", async () => {
    const { transport } = recorder({
      status: 200,
      body: JSON.stringify({
        numeroNfse: "123",
        [CHAVE]: "chave como nome",
        "nome com espaço": 1,
        dados: { chave: CHAVE },
      }),
      contentType: "application/json;charset=utf-8",
    });
    const outcome = await nacional.consultByDps(dpsId, { transport, target: CAMPINAS });
    expect(outcome).toEqual({
      kind: "uncertain",
      dpsId,
      code: "CONSULT_INCONCLUSIVE",
      httpStatus: 200,
      diagnostic: {
        httpStatus: 200,
        contentType: "application/json",
        body: "json-object",
        keys: ["numeroNfse", "dados"],
      },
    });
    expect(JSON.stringify(outcome)).not.toContain("123");
    expect(JSON.stringify(outcome)).not.toContain(CHAVE);
  });

  it.each([
    [{ status: 200, body: "{}" }, "uncertain", "CONSULT_INCONCLUSIVE"],
    [{ status: 400, body: fixture("rejeicao-e0714.json") }, "uncertain", "CONSULT_INCONCLUSIVE"],
    [{ status: 503, body: fixture("gateway-503.html") }, "transient", "ADN_UNAVAILABLE"],
    [new Error("ECONNRESET"), "transient", "TRANSPORT_FAILED"],
  ])("resposta sem chave não autoriza reenvio (%#)", async (reply, kind, code) => {
    const { transport } = recorder(reply);
    const outcome = await nacional.consultByDps(dpsId, { transport, target: SEFIN });
    expect(outcome).toMatchObject({ kind, code });
  });

  it("recusa Id fora do formato antes de chamar o transporte", async () => {
    const { requests, transport } = recorder();
    await expect(nacional.consultByDps("DPS-x/../", { transport, target: SEFIN })).rejects.toThrow(
      /45 caracteres/,
    );
    expect(requests).toHaveLength(0);
  });
});

describe("consultByAccessKey", () => {
  it("baixa e descompacta a NFS-e", async () => {
    const { requests, transport } = recorder({
      status: 200,
      body: JSON.stringify({ chaveAcesso: CHAVE, nfseXmlGZipB64: gzipB64(NFSE_XML) }),
    });
    expect(await nacional.consultByAccessKey(CHAVE, { transport, target: CAMPINAS })).toEqual({
      kind: "found",
      chaveAcesso: CHAVE,
      nfseXml: NFSE_XML,
      httpStatus: 200,
    });
    expect(requests[0]!.url).toBe(
      `https://preprod-nfseapi.ima.sp.gov.br/notafiscal-ws/nfse/${CHAVE}`,
    );
  });

  it("404, indisponibilidade e corpo ilegível", async () => {
    const replies = recorder(
      { status: 404, body: JSON.stringify({ tipoAmbiente: 2, versaoAplicativo: "1.0" }) },
      { status: 404, body: "<html><body>Not Found</body></html>" },
      { status: 502, body: "" },
      { status: 200, body: "{}" },
    );
    const q = { transport: replies.transport, target: SEFIN };
    expect(await nacional.consultByAccessKey(CHAVE, q)).toMatchObject({ kind: "not-found" });
    expect(await nacional.consultByAccessKey(CHAVE, q)).toMatchObject({
      kind: "uncertain",
      code: "CONSULT_INCONCLUSIVE",
      diagnostic: { httpStatus: 404, body: "html", keys: [] },
    });
    expect(await nacional.consultByAccessKey(CHAVE, q)).toMatchObject({ kind: "transient" });
    expect(await nacional.consultByAccessKey(CHAVE, q)).toMatchObject({
      kind: "uncertain",
      code: "CONSULT_INCONCLUSIVE",
    });
  });
});

/** XML `evento` como o da Sefin (TCEvento), com o pedido de registro de um tipo. */
const eventoXml = (chave = CHAVE, type = "101101", sequence = "001") =>
  `<evento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">` +
  `<infEvento Id="EVT${chave}${type}${sequence}"><verAplic>SefinNac_1.0</verAplic><ambGer>2</ambGer>` +
  `<nSeqEvento>${sequence}</nSeqEvento><dhProc>2026-12-08T14:05:00-03:00</dhProc><nDFSe>7</nDFSe>` +
  `<pedRegEvento versao="1.01"><infPedReg Id="PRE${chave}${type}"><tpAmb>1</tpAmb>` +
  `<verAplic>freecorpsNFE</verAplic><dhEvento>2026-12-08T14:04:00-03:00</dhEvento>` +
  `<CNPJAutor>${PRESTADOR_CNPJ}</CNPJAutor><chNFSe>${chave}</chNFSe>` +
  `<e${type}><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>1</cMotivo>` +
  `<xMotivo>Erro na emissao da nota fiscal</xMotivo></e${type}></infPedReg></pedRegEvento>` +
  `</infEvento></evento>`;

describe("consultEvents", () => {
  it("lê tipo, sequência e data de cada evento da NFS-e", async () => {
    const { requests, transport } = recorder({
      status: 200,
      body: JSON.stringify({
        tipoAmbiente: 1,
        eventos: [{ eventoXmlGZipB64: gzipB64(eventoXml()) }],
      }),
    });
    expect(await nacional.consultEvents(CHAVE, { transport, target: SEFIN })).toEqual({
      kind: "found",
      chaveAcesso: CHAVE,
      events: [
        {
          type: "101101",
          sequence: 1,
          processedAt: "2026-12-08T14:05:00-03:00",
          xml: eventoXml(),
        },
      ],
      httpStatus: 200,
    });
    expect(requests[0]).toMatchObject({
      method: "GET",
      url: `https://sefin.producaorestrita.nfse.gov.br/SefinNacional/nfse/${CHAVE}/eventos`,
    });
    expect(requests[0]!.body).toBeUndefined();
  });

  it("mantém todos os eventos; acima do limite, dhProc fora de data ou outro namespace não provam nada", async () => {
    const many = (n: number) =>
      JSON.stringify({
        eventos: Array.from({ length: n }, () => ({ eventoXmlGZipB64: gzipB64(eventoXml()) })),
      });
    const q = {
      target: SEFIN,
      transport: recorder(
        {
          status: 200,
          body: JSON.stringify({
            eventos: [
              { eventoXmlGZipB64: gzipB64(eventoXml(CHAVE, "202201")) },
              { eventoXmlGZipB64: gzipB64(eventoXml(CHAVE, "105102", "002")) },
            ],
          }),
        },
        { status: 200, body: many(51) },
        {
          status: 200,
          body: JSON.stringify({
            eventoXmlGZipB64: gzipB64(
              eventoXml().replace("2026-12-08T14:05:00-03:00</dhProc>", "ontem</dhProc>"),
            ),
          }),
        },
        {
          status: 200,
          body: JSON.stringify({
            eventoXmlGZipB64: gzipB64(
              eventoXml().replace(
                'evento xmlns="http://www.sped.fazenda.gov.br/nfse"',
                'evento xmlns="urn:outro"',
              ),
            ),
          }),
        },
      ).transport,
    };
    expect(await nacional.consultEvents(CHAVE, q)).toMatchObject({
      kind: "found",
      events: [
        { type: "202201", sequence: 1 },
        { type: "105102", sequence: 2 },
      ],
    });
    for (let i = 0; i < 3; i++)
      expect(await nacional.consultEvents(CHAVE, q)).toMatchObject({ kind: "uncertain" });
  });

  it("nota sem evento: 404 com o JSON do fisco ou lista vazia", async () => {
    const q = {
      target: SEFIN,
      transport: recorder(
        { status: 404, body: JSON.stringify({ erros: [{ codigo: "E2404", descricao: "x" }] }) },
        { status: 200, body: JSON.stringify({ tipoAmbiente: 1, eventos: [] }) },
        { status: 200, body: "[]" },
      ).transport,
    };
    for (let i = 0; i < 3; i++)
      expect(await nacional.consultEvents(CHAVE, q)).toMatchObject({ kind: "none" });
  });

  it("falha, resposta sem evento reconhecível e evento de outra nota não provam nada", async () => {
    const q = {
      target: SEFIN,
      transport: recorder(
        new Error("CERTIFICATE_TIMEOUT"),
        { status: 503, body: "" },
        { status: 404, body: "<html>Not Found</html>" },
        { status: 200, body: JSON.stringify({ tipoAmbiente: 1, lista: [] }) },
        {
          status: 200,
          body: JSON.stringify({ eventoXmlGZipB64: gzipB64(eventoXml("4".repeat(50))) }),
        },
        { status: 200, body: JSON.stringify({ eventoXmlGZipB64: "não é gzip" }) },
        { status: 200, body: JSON.stringify({ eventoXmlGZipB64: gzipB64("<evento/>") }) },
      ).transport,
    };
    expect(await nacional.consultEvents(CHAVE, q)).toMatchObject({
      kind: "transient",
      code: "TRANSPORT_FAILED",
      httpStatus: null,
    });
    expect(await nacional.consultEvents(CHAVE, q)).toMatchObject({
      kind: "transient",
      code: "ADN_UNAVAILABLE",
    });
    expect(await nacional.consultEvents(CHAVE, q)).toMatchObject({
      kind: "uncertain",
      code: "CONSULT_INCONCLUSIVE",
      diagnostic: { httpStatus: 404, body: "html" },
    });
    expect(await nacional.consultEvents(CHAVE, q)).toMatchObject({
      kind: "uncertain",
      code: "CONSULT_INCONCLUSIVE",
      diagnostic: { keys: ["tipoAmbiente", "lista"] },
    });
    for (let i = 0; i < 3; i++)
      expect(await nacional.consultEvents(CHAVE, q)).toMatchObject({
        kind: "uncertain",
        code: "RESPONSE_UNREADABLE",
      });
  });

  it("recusa chave fora do formato antes de qualquer pedido", async () => {
    const { requests, transport } = recorder();
    await expect(nacional.consultEvents("123", { transport, target: SEFIN })).rejects.toThrow(
      "50 posições",
    );
    expect(requests).toHaveLength(0);
  });
});

describe("cancel", () => {
  const event: CancelEventInput = {
    tpAmb: 2,
    verAplic: "FiscalNfseTest_1.0",
    dhEvento: "2026-08-29T10:00:00-03:00",
    cnpjAutor: PRESTADOR_CNPJ,
    chNFSe: CHAVE,
    cMotivo: "1",
    xMotivo: "Erro na emissao da nota fiscal",
  };
  const eventXml = "<evento>sintético</evento>";

  it("evento duplicado sinalizado só no código também é sucesso marcado", async () => {
    const { transport } = recorder({
      status: 400,
      body: JSON.stringify({ erros: [{ Codigo: "EVENTO_DUPLICADO" }] }),
    });
    expect(await nacional.cancel({ event }, ctx(transport))).toMatchObject({
      kind: "success",
      alreadyRegistered: true,
    });
  });
  it("rejeição de evento só com código é incerta", async () => {
    const { transport } = recorder({
      status: 400,
      body: JSON.stringify({ erros: [{ codigo: "E0840" }] }),
    });
    expect(await nacional.cancel({ event }, ctx(transport))).toMatchObject({
      kind: "uncertain",
      code: "RESPONSE_UNREADABLE",
    });
  });

  it("registra o evento assinado e devolve o XML do evento", async () => {
    const { requests, transport } = recorder({
      status: 201,
      body: JSON.stringify({ eventoXmlGZipB64: gzipB64(eventXml) }),
    });
    const outcome = await nacional.cancel({ event }, ctx(transport, CAMPINAS));
    expect(outcome).toMatchObject({
      kind: "success",
      eventId: `PRE${CHAVE}101101`,
      eventXml,
      alreadyRegistered: false,
    });
    expect(requests[0]!.url).toBe(
      `https://preprod-nfseapi.ima.sp.gov.br/notafiscal-ws/nfse/${CHAVE}/eventos`,
    );
    const sent = gunzipB64(JSON.parse(requests[0]!.body!).pedidoRegistroEventoXmlGZipB64);
    expect(sent).toContain("xmldsig#rsa-sha1");
    expect(verifySignature(sent, signerKeys().certificatePem)).toBe(true);
  });

  it("submitCancelEvent reenvia o pedido persistido e confere o Id contra a chave", async () => {
    const signed = await nacional.cancel(
      { event },
      ctx(recorder({ status: 201, body: "{}" }).transport),
    );
    const { requests, transport } = recorder({ status: 201, body: "{}" });
    const input = {
      eventId: signed.eventId!,
      chNFSe: CHAVE,
      signedEventXml: signed.signedEventXml!,
    };
    expect(await nacional.submitCancelEvent(input, { transport, target: SEFIN })).toMatchObject({
      kind: "success",
      eventId: `PRE${CHAVE}101101`,
    });
    expect(gunzipB64(JSON.parse(requests[0]!.body!).pedidoRegistroEventoXmlGZipB64)).toBe(
      signed.signedEventXml,
    );
    expect(
      await nacional.submitCancelEvent(
        { ...input, chNFSe: "4".repeat(50) },
        { transport, target: SEFIN },
      ),
    ).toMatchObject({ kind: "definitive", code: "EVENT_ID_MISMATCH", sent: false });
    expect(requests).toHaveLength(1);
  });

  it("submitCancelEvent confere Id e tpAmb no infPedReg parseado, não no texto", async () => {
    const { requests, transport } = recorder();
    const other = "4".repeat(50);
    const signed = await nacional.cancel(
      { event: { ...event, chNFSe: other } },
      ctx(recorder({ status: 201, body: "{}" }).transport),
    );
    const xml = signed.signedEventXml!;
    const eventId = `PRE${CHAVE}101101`;
    const submit = (signedEventXml: string, chNFSe = CHAVE, id = eventId) =>
      nacional.submitCancelEvent(
        { eventId: id, chNFSe, signedEventXml },
        { transport, target: SEFIN },
      );

    // O Id da NFS-e informada só aparece num comentário; o evento é de outra nota.
    expect(
      await submit(xml.replace("<pedRegEvento ", `<!-- Id="${eventId}" --><pedRegEvento `)),
    ).toMatchObject({ kind: "definitive", code: "EVENT_ID_MISMATCH", sent: false });
    // O tpAmb esperado só aparece num comentário; o pedido enviado é de produção.
    const production = xml.replace("<tpAmb>2</tpAmb>", "<tpAmb>1</tpAmb>");
    expect(
      await submit(
        production.replace("<pedRegEvento ", "<!--<tpAmb>2</tpAmb>--><pedRegEvento "),
        other,
        signed.eventId!,
      ),
    ).toMatchObject({ kind: "definitive", code: "ENVIRONMENT_MISMATCH", sent: false });
    // Mais de um alvo, raiz trocada e XML malformado.
    const own = (signedEventXml: string) => submit(signedEventXml, other, signed.eventId!);
    const refusedEvent = { kind: "definitive", code: "EVENT_ID_MISMATCH", sent: false };
    expect(
      await own(
        xml.replace(
          "</pedRegEvento>",
          `<infPedReg Id="${signed.eventId}"><tpAmb>2</tpAmb></infPedReg></pedRegEvento>`,
        ),
      ),
    ).toMatchObject(refusedEvent);
    expect(
      await own(xml.replace("<pedRegEvento ", "<DPS ").replace("</pedRegEvento>", "</DPS>")),
    ).toMatchObject(refusedEvent);
    expect(await own(xml.replace("</infPedReg>", ""))).toMatchObject(refusedEvent);
    expect(requests).toHaveLength(0);
  });

  it("2xx sem XML do evento ainda é sucesso", async () => {
    const { transport } = recorder({ status: 200, body: "{}" });
    expect(await nacional.cancel({ event }, ctx(transport))).toMatchObject({
      kind: "success",
      eventXml: null,
    });
  });

  it("evento já registrado é sucesso marcado", async () => {
    const { transport } = recorder({
      status: 400,
      body: JSON.stringify({
        erros: [{ Codigo: "E0840", Descricao: "Evento já registrado (sintético)" }],
      }),
    });
    expect(await nacional.cancel({ event }, ctx(transport))).toMatchObject({
      kind: "success",
      alreadyRegistered: true,
    });
  });

  it("rejeição, indisponibilidade e timeout", async () => {
    const replies = recorder(
      {
        status: 400,
        body: JSON.stringify({ erros: [{ codigo: "E1", mensagem: "Prazo expirado" }] }),
      },
      { status: 503, body: "" },
      new Error("socket hang up"),
    );
    const c = ctx(replies.transport);
    expect(await nacional.cancel({ event }, c)).toMatchObject({
      kind: "definitive",
      code: "ADN_REJECTED",
      rejections: [{ code: "E1", message: "Prazo expirado", complement: null }],
    });
    expect(await nacional.cancel({ event }, c)).toMatchObject({ kind: "transient" });
    expect(await nacional.cancel({ event }, c)).toMatchObject({
      kind: "uncertain",
      code: "TRANSPORT_UNCERTAIN",
    });
  });

  it("entrada inválida não chega ao transporte", async () => {
    const { requests, transport } = recorder();
    const outcome = await nacional.cancel(
      { event: { ...event, xMotivo: "curto" } },
      ctx(transport),
    );
    expect(outcome).toMatchObject({ kind: "definitive", code: "EVENT_FIELD_INVALID", sent: false });
    expect(requests).toHaveLength(0);
  });
});

describe("envelope de erro com outros nomes de campo (#1401)", () => {
  const E = { codigo: "E0010", descricao: "Série fora da faixa (sintético)" };
  const READ = [{ code: E.codigo, message: E.descricao, complement: null }];
  const reply = (status: number, body: unknown) => ({ status, body: JSON.stringify(body) });
  const issue = (status: number, body: unknown) =>
    nacional.issue({ dps: nationalInput }, ctx(recorder(reply(status, body)).transport));
  const cancel = (status: number, body: unknown) =>
    nacional.cancel(
      {
        event: {
          tpAmb: 2,
          verAplic: "FiscalNfseTest_1.0",
          dhEvento: "2026-08-29T10:00:00-03:00",
          cnpjAutor: PRESTADOR_CNPJ,
          chNFSe: CHAVE,
          cMotivo: "1",
          xMotivo: "Erro na emissao da nota fiscal",
        },
      },
      ctx(recorder(reply(status, body)).transport),
    );
  const consult = (body: unknown) =>
    nacional.consultByDps(buildDpsId(nationalInput), {
      transport: recorder(reply(404, body)).transport,
      target: SEFIN,
    });

  it("código sem texto num campo não vira rejeição pelo texto de outro", async () => {
    const body = { erros: [{ codigo: "E0001" }], erro: { mensagem: "Falha" } };
    const uncertain = { kind: "uncertain", code: "RESPONSE_UNREADABLE" };
    expect(await issue(400, body)).toMatchObject(uncertain);
    expect(await cancel(400, body)).toMatchObject(uncertain);
  });

  it("E0014, o código de DPS já existente, reconcilia mesmo com mensagem genérica", async () => {
    for (const body of [
      { erro: { codigo: "E0014" }, mensagem: "Falha geral" },
      { erros: [{ codigo: "E0014", descricao: "Rejeição" }] },
    ])
      expect(await issue(400, body)).toMatchObject({
        kind: "uncertain",
        code: "DPS_ALREADY_EXISTS",
      });
  });

  it.each(["erro", "Erro", "erros", "Erros", "errors"])(
    "%s, objeto ou lista, é rejeição com a mensagem do fisco, na emissão e no cancelamento",
    async (name) => {
      for (const value of [E, [E]]) {
        const refused = { kind: "definitive", code: "ADN_REJECTED", rejections: READ };
        expect(await issue(400, { [name]: value })).toMatchObject(refused);
        expect(await cancel(400, { [name]: value })).toMatchObject(refused);
        // `errors` é nome de gateway: rejeita, mas sozinho não prova que a nota não existe.
        expect(await consult({ [name]: value })).toMatchObject({
          kind: name === "errors" ? "uncertain" : "not-found",
        });
      }
    },
  );

  it("lê todos os campos do envelope, sem repetir a rejeição igual", async () => {
    const other = { codigo: "E0014", descricao: "DPS já existe" };
    expect(extractRejections({ erros: [], erro: E })).toEqual(READ);
    expect(extractRejections({ erros: [E], erro: E })).toEqual(READ);
    expect(await issue(400, { erros: [E], erro: other })).toMatchObject({
      kind: "uncertain",
      code: "DPS_ALREADY_EXISTS",
    });
  });

  it.each([
    [{}],
    [[]],
    [[{}]],
    [[null]],
    [""],
    [null],
    ["Rota não encontrada"],
    [["texto"]],
    [404],
  ])("erro sem código nem mensagem não é rejeição nem prova de ausência: %j", async (erro) => {
    const uncertain = { kind: "uncertain", code: "RESPONSE_UNREADABLE", rejections: [] };
    expect(await issue(400, { erro })).toMatchObject(uncertain);
    expect(await cancel(400, { erro })).toMatchObject(uncertain);
    expect(await consult({ erro })).toMatchObject({
      kind: "uncertain",
      code: "CONSULT_INCONCLUSIVE",
    });
  });

  it("erro sem leitura não esconde a mensagem de topo", () => {
    for (const erro of ["Bad Request", {}, null, []])
      expect(extractRejections({ erro, mensagem: "Falha geral" })).toEqual([
        { code: null, message: "Falha geral", complement: null },
      ]);
  });

  it("a mensagem de topo junto de erro continua lida, com a duplicidade que só ela diz", async () => {
    const mensagem = "DPS já existe";
    expect(await issue(400, { mensagem, erro: E })).toMatchObject({
      kind: "uncertain",
      code: "DPS_ALREADY_EXISTS",
    });
    expect(await issue(400, { mensagem: "Falha geral", erro: { codigo: "E0010" } })).toMatchObject({
      kind: "definitive",
      rejections: [{ code: "E0010" }, { message: "Falha geral" }],
    });
    expect(await issue(400, { mensagem: "Falha geral", erros: { codigo: "E0010" } })).toMatchObject(
      { kind: "definitive" },
    );
    expect(
      await cancel(400, { mensagem: "Evento já registrado", erros: { codigo: "E0840" } }),
    ).toMatchObject({ kind: "success", alreadyRegistered: true });
    expect(extractRejections({ mensagem: E.descricao, erro: E })).toEqual(READ);
    expect(extractRejections({ mensagem: "Falha geral", erros: [{}] })).toEqual([]);
    // Na lista `erros`, a mensagem genérica não descarta que o código seja de duplicidade.
    expect(
      await issue(400, { mensagem: "Falha geral", erros: [{ codigo: "E0001" }] }),
    ).toMatchObject({ kind: "uncertain", code: "RESPONSE_UNREADABLE" });
  });

  it("erro só com código é incerto", async () => {
    const only = { erro: { codigo: "E0010" } };
    expect(await issue(400, only)).toMatchObject({ kind: "uncertain" });
    expect(await cancel(400, only)).toMatchObject({ kind: "uncertain" });
  });

  it("duplicidade em erro: a DPS reconcilia e o evento já registrado é sucesso", async () => {
    expect(
      await issue(400, { erro: { codigo: "E0014", descricao: "DPS já existe" } }),
    ).toMatchObject({ kind: "uncertain", code: "DPS_ALREADY_EXISTS" });
    expect(
      await cancel(400, { erro: { codigo: "E0840", descricao: "Evento já registrado" } }),
    ).toMatchObject({ kind: "success", alreadyRegistered: true, eventXml: null });
  });

  it.each([
    [401, "transient", "ADN_ACCESS_DENIED"],
    [403, "transient", "ADN_ACCESS_DENIED"],
    [408, "uncertain", "HTTP_UNEXPECTED"],
    [429, "transient", "ADN_RATE_LIMITED"],
    [500, "transient", "ADN_UNAVAILABLE"],
    [503, "transient", "ADN_UNAVAILABLE"],
  ])("HTTP %s com erro mantém o próprio tratamento", async (status, kind, code) => {
    expect(await issue(status, { erro: E })).toMatchObject({ kind, code });
    expect(await cancel(status, { erro: E })).toMatchObject({ kind, code });
  });

  it("2xx com a nota e erro junto é a nota; só com erro é incerto", async () => {
    const nota = { chaveAcesso: CHAVE, nfseXmlGZipB64: gzipB64(NFSE_XML) };
    expect(await issue(201, { ...nota, erro: E })).toMatchObject({ kind: "success" });
    expect(await issue(200, { erro: E })).toMatchObject({
      kind: "uncertain",
      code: "RESPONSE_UNREADABLE",
    });
  });

  it("2xx com erro e sem o evento não confirma o cancelamento", async () => {
    const evento = "<evento>sintético</evento>";
    for (const body of [{ erro: E }, { erros: [E] }])
      expect(await cancel(200, body)).toMatchObject({
        kind: "uncertain",
        code: "RESPONSE_UNREADABLE",
        rejections: READ,
      });
    for (const erro of ["Prazo expirado", ["Prazo expirado"], { motivo: "Prazo expirado" }])
      expect(await cancel(200, { erro })).toMatchObject({
        kind: "uncertain",
        code: "RESPONSE_UNREADABLE",
        rejections: [],
      });
    expect(await cancel(200, { eventoXmlGZipB64: gzipB64(evento), erro: E })).toMatchObject({
      kind: "success",
      eventXml: evento,
    });
    expect(await cancel(200, { erro: { descricao: "Evento já registrado" } })).toMatchObject({
      kind: "success",
      alreadyRegistered: true,
    });
    for (const body of [
      { erros: [] },
      { erro: null },
      { erro: "" },
      { erro: {} },
      { mensagem: "Evento registrado" },
    ])
      expect(await cancel(200, body)).toMatchObject({ kind: "success", alreadyRegistered: false });
  });

  it("errors de um gateway no 404 não prova que a nota não existe", async () => {
    for (const errors of [
      [{ code: "404", message: "Not Found" }],
      [{ code: "E404", message: "Not Found" }],
      [{ code: "route_not_found", message: "no route matched" }],
      { id: ["The value is not valid."] },
    ])
      expect(await consult({ errors })).toMatchObject({
        kind: "uncertain",
        code: "CONSULT_INCONCLUSIVE",
      });
  });
});

describe("extractRejections", () => {
  it("tolera variações de caixa, mensagem de topo e lixo", () => {
    expect(extractRejections({ errors: [{ code: "X1", message: "m" }] })).toEqual([
      { code: "X1", message: "m", complement: null },
    ]);
    expect(extractRejections({ mensagem: "Falha geral" })).toEqual([
      { code: null, message: "Falha geral", complement: null },
    ]);
    expect(extractRejections({ erros: [null, 1, {}] })).toEqual([]);
    expect(extractRejections(null)).toEqual([]);
  });
});

describe("diagnóstico de resposta ilegível", () => {
  it("guarda os códigos de erro do fisco, nunca a mensagem", async () => {
    const { diagnose } = await import("./src/nacional");
    const answer = (body: unknown) =>
      diagnose({ status: 400, body: JSON.stringify(body), contentType: "application/json" });
    expect(
      answer({
        tipoAmbiente: 2,
        dataHoraProcessamento: "2026-12-07T08:51:50-03:00",
        erro: { codigo: "E0010", descricao: "Série fora da faixa: 11444777000161" },
      }),
    ).toEqual({
      httpStatus: 400,
      contentType: "application/json",
      body: "json-object",
      keys: ["tipoAmbiente", "dataHoraProcessamento", "erro"],
      codes: ["E0010"],
    });
    expect(
      answer({ erros: [{ Codigo: "L0006" }, { codigo: "L0006" }, { codigo: "texto livre" }] })
        .codes,
    ).toEqual(["L0006"]);
    expect(answer({ erro: "sem código" })).not.toHaveProperty("codes");
  });
});
