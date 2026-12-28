import { generateKeyPairSync } from "node:crypto";
import { accessKeyDigit } from "@freecorps/fiscal-core";
import { describe, expect, it, vi } from "vite-plus/test";
import { syntheticCertificate } from "../../tests/helpers/certificates";
import { processNfe } from "./src/index";
import {
  buildNfe,
  checkNfeRequest,
  HOMOLOGATION_RECIPIENT_NAME,
  newNumericCode,
  prepareNfe,
  buildNfeProc,
  protocolMatches,
  protocolXml,
  readProtocol,
  type NfeAssignment,
  type NfeIssueRequest,
} from "./src/issuance";
import { verifyNfeSignature } from "./src/signature";
import { NfeError } from "./src/xml";

/**
 * Corpus sintético: CNPJs fictícios com dígito válido (scripts/public-copy/public-identifiers) e o
 * alfanumérico do manual da RFB; certificado autoassinado gerado aqui, sem validade fiscal.
 */
vi.setSystemTime(Date.UTC(2026, 11, 1));
const certificate = syntheticCertificate();
const keys = { privateKeyPem: certificate.key, certificatePem: certificate.cert };

const address = (city: string, cityName: string) => ({
  street: "Rua Exemplo",
  number: "100",
  district: "Centro",
  cityCode: city,
  cityName,
  state: "SP",
  postalCode: "01001000",
});

function request(): NfeIssueRequest {
  return {
    operationNature: "VENDA DE MERCADORIA",
    presence: "9",
    issuer: {
      cnpj: "11222333000181",
      name: "EMITENTE SINTETICO DE TESTE LTDA",
      stateRegistration: "110042490114",
      taxRegime: "3",
      address: { ...address("3550308", "Sao Paulo"), phone: "1130000000" },
    },
    recipient: {
      cnpj: "11444777000161",
      name: "DESTINATARIO SINTETICO S/A",
      stateRegistration: "244000000110",
      address: address("3509502", "Campinas"),
    },
    items: [
      {
        code: "COD-1",
        description: "PRODUTO SINTETICO 1",
        ncm: "21069090",
        cfop: "5102",
        unit: "UN",
        quantity: "2.0000",
        unitPrice: "50.00",
        total: "100.00",
        freight: "10.00",
        discount: "5.00",
        icms: { cst: "00", origin: "0", base: "105.00", rate: "18.00", amount: "18.90" },
        pis: { cst: "01", base: "105.00", rate: "1.65", amount: "1.73" },
        cofins: { cst: "01", base: "105.00", rate: "7.60", amount: "7.98" },
        ibsCbs: {
          cst: "000",
          classification: "000001",
          base: "105.00",
          stateRate: "0.10",
          stateAmount: "0.11",
          municipalRate: "0.00",
          municipalAmount: "0.00",
          ibsAmount: "0.11",
          cbsRate: "0.90",
          cbsAmount: "0.95",
        },
      },
      {
        code: "COD-2",
        gtin: "7891234567895",
        description: "PRODUTO SINTETICO 2",
        ncm: "21069090",
        cfop: "5102",
        unit: "CX",
        quantity: "3",
        unitPrice: "33.3333333333",
        total: "100.00",
        icms: { cst: "40", origin: "0" },
        pis: { cst: "07" },
        cofins: { cst: "07" },
        ibsCbs: {
          cst: "000",
          classification: "000001",
          base: "100.00",
          stateRate: "0.10",
          stateAmount: "0.10",
          municipalRate: "0.00",
          municipalAmount: "0.00",
          ibsAmount: "0.10",
          cbsRate: "0.90",
          cbsAmount: "0.90",
        },
      },
    ],
    totals: {
      icmsBase: "105.00",
      icms: "18.90",
      products: "200.00",
      freight: "10.00",
      insurance: "0.00",
      discount: "5.00",
      pis: "1.73",
      cofins: "7.98",
      other: "0.00",
      invoice: "205.00",
      ibsCbsBase: "205.00",
      ibsState: "0.21",
      ibsMunicipal: "0.00",
      ibs: "0.21",
      cbs: "1.85",
    },
    freightMode: "0",
    payments: [{ method: "15", amount: "205.00" }],
  };
}

/** O mesmo pedido de um emitente do Simples Nacional (CRT 1): CSOSN, PIS e COFINS e sem IBSCBS. */
function simples(): NfeIssueRequest {
  const r = request();
  r.issuer.taxRegime = "1";
  const zero = { base: "0.00", rate: "0.00", amount: "0.00" };
  const [first, second] = r.items as [NfeIssueRequest["items"][0], NfeIssueRequest["items"][0]];
  first.icms = { cst: "102", origin: "0" };
  first.pis = { cst: "99", ...zero };
  first.cofins = { cst: "49", ...zero };
  second.icms = { cst: "400", origin: "0" };
  for (const entry of r.items) delete entry.ibsCbs;
  Object.assign(r.totals, {
    icmsBase: "0.00",
    icms: "0.00",
    pis: "0.00",
    cofins: "0.00",
    ibsCbsBase: "0.00",
    ibsState: "0.00",
    ibsMunicipal: "0.00",
    ibs: "0.00",
    cbs: "0.00",
  });
  return r;
}

/** O Simples sem regime regular, com as alíquotas efetivas em cada item (`gTribSN`). */
function simplesIbsCbs(): NfeIssueRequest {
  const r = simples();
  const group = { cst: "000", classification: "000001" } as const;
  r.items.forEach((entry, index) => {
    entry.simplesActivity = "01";
    entry.ibsCbsSimples = {
      ...group,
      ibsRate: "0.0500",
      ibsAmount: index ? "0.06" : "0.05",
      cbsRate: "0.6200",
      cbsAmount: "0.65",
    };
  });
  r.totals.ibsSimples = "0.11";
  r.totals.cbsSimples = "1.30";
  return r;
}

/** O Simples que optou pelo regime regular: os grupos do CRT 3 com `tpRegimeIBSCBS` 1. */
function simplesRegular(): NfeIssueRequest {
  const r = simples();
  const normal = request();
  r.issuer.regularIbsCbs = true;
  r.items.forEach((entry, index) => {
    entry.simplesActivity = "01";
    entry.ibsCbs = normal.items[index]!.ibsCbs;
  });
  const { ibsCbsBase, ibsState, ibsMunicipal, ibs, cbs } = normal.totals;
  Object.assign(r.totals, { ibsCbsBase, ibsState, ibsMunicipal, ibs, cbs });
  return r;
}

/** A conferência na véspera da obrigatoriedade do Simples, salvo quando o caso é a data. */
const check = (r: NfeIssueRequest, issuedOn = "2027-02-28") => checkNfeRequest(r, issuedOn);

const assignment = (overrides: Partial<NfeAssignment> = {}): NfeAssignment => ({
  environment: "homologation",
  series: "1",
  number: "123",
  numericCode: "40718263",
  // 02h30 UTC de 01/12 ainda é 30/11 em Brasília: a chave leva novembro.
  issuedAt: "2026-12-01T02:30:00Z",
  software: "freecorpsNFE 1.0",
  ...overrides,
});

const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof NfeError) return { code: error.code, field: error.field };
    throw error;
  }
  throw new Error("expected NfeError");
};
const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1];

describe("emissão NF-e 55: montagem, chave e assinatura", () => {
  it("assina um NFe que passa no XSD, no parser da importação e na verificação da assinatura", () => {
    const prepared = prepareNfe(request(), assignment(), keys);
    const result = processNfe(new TextEncoder().encode(prepared.xml));
    expect(result.checks).toMatchObject({
      parsing: { status: "passed" },
      xsd: { status: "passed", code: "XSD_VALID" },
      identity: { status: "passed", code: "NFE_IDENTITY_VALID" },
      signature: { status: "passed", code: "SIGNATURE_INTEGRITY_VALID" },
      normalization: { status: "passed" },
      // Sem protocolo: assinatura válida não é autorização.
      fiscalEvidence: { status: "not_checked", code: "FISCAL_EVIDENCE_ABSENT" },
    });
    const signature = verifyNfeSignature(prepared.xml, result.parsing!);
    expect(signature.integrity.code).toBe("SIGNATURE_INTEGRITY_VALID");
    expect(signature.referenceId).toBe("NFe" + prepared.accessKey);
    expect(prepared.digest).toBe(tag(prepared.xml, "DigestValue"));

    const document = result.parsing!.document;
    if (document.kind !== "invoice") throw new Error("kind");
    expect(document).toMatchObject({
      key: prepared.accessKey,
      environment: "2",
      series: "1",
      number: "123",
      issuedAt: "2026-11-30T23:30:00-03:00",
    });
    expect(document.products.map((p) => p.description)).toEqual([
      "PRODUTO SINTETICO 1",
      "PRODUTO SINTETICO 2",
    ]);
  });

  it("forma a chave com cUF, mês de Brasília, CNPJ, série, número, tpEmis, cNF e dígito", () => {
    const { accessKey, issuedAt, xml } = buildNfe(request(), assignment());
    expect(issuedAt).toBe("2026-11-30T23:30:00-03:00");
    expect(tag(xml, "dhEmi")).toBe(issuedAt);
    const base = "35" + "2611" + "11222333000181" + "55" + "001" + "000000123" + "1" + "40718263";
    expect(accessKey).toBe(base + accessKeyDigit(base));
    expect(tag(xml, "cDV")).toBe(accessKey[43]);
    expect(tag(xml, "cNF")).not.toBe(tag(xml, "nNF")!.padStart(8, "0"));
  });

  it("homologação sai com tpAmb 2 e o nome literal do destinatário; produção, com o nome do pedido", () => {
    const homologation = buildNfe(request(), assignment()).xml;
    expect(tag(homologation, "tpAmb")).toBe("2");
    expect(homologation).toContain(
      `<dest><CNPJ>11444777000161</CNPJ><xNome>${HOMOLOGATION_RECIPIENT_NAME}</xNome>`,
    );
    const production = prepareNfe(request(), assignment({ environment: "production" }), keys);
    expect(tag(production.xml, "tpAmb")).toBe("1");
    expect(production.xml).toContain("<xNome>DESTINATARIO SINTETICO S/A</xNome>");
  });

  it("emite com CNPJ alfanumérico do emitente na chave e no XML", () => {
    const alphanumeric = request();
    alphanumeric.issuer.cnpj = "12ABC34501DE35";
    const prepared = prepareNfe(alphanumeric, assignment(), keys);
    const base = "352611" + "12ABC34501DE35" + "55001000000123140718263";
    expect(prepared.accessKey).toBe(base + accessKeyDigit(base));
    const result = processNfe(new TextEncoder().encode(prepared.xml));
    expect(result.checks.xsd.status).toBe("passed");
    expect(result.checks.identity.status).toBe("passed");
    expect(result.checks.signature.status).toBe("passed");
  });

  it("a mesma entrada produz os mesmos bytes, montados e assinados", () => {
    expect(prepareNfe(request(), assignment(), keys).xml).toBe(
      prepareNfe(request(), assignment(), keys).xml,
    );
  });

  it("escapa o texto do integrador e o lê de volta igual", () => {
    const escaped = request();
    escaped.items[0]!.description = `PARAFUSO 3/8" & PORCA <M10> D'AGUA <Signature> ds:Signature`;
    const prepared = prepareNfe(escaped, assignment(), keys);
    const document = processNfe(new TextEncoder().encode(prepared.xml)).parsing!.document;
    if (document.kind !== "invoice") throw new Error("kind");
    expect(document.products[0]!.description).toBe(
      `PARAFUSO 3/8" & PORCA <M10> D'AGUA <Signature> ds:Signature`,
    );
  });

  it("Simples Nacional: CRT 1 com ICMSSN102, PIS e COFINS Outr e sem IBSCBS passa no XSD e na importação", () => {
    const prepared = prepareNfe(simples(), assignment(), keys);
    const result = processNfe(new TextEncoder().encode(prepared.xml));
    expect(result.checks).toMatchObject({
      xsd: { status: "passed", code: "XSD_VALID" },
      identity: { status: "passed" },
      signature: { status: "passed", code: "SIGNATURE_INTEGRITY_VALID" },
      normalization: { status: "passed" },
    });
    expect(tag(prepared.xml, "CRT")).toBe("1");
    expect(prepared.xml).toContain("<ICMSSN102><orig>0</orig><CSOSN>102</CSOSN></ICMSSN102>");
    expect(prepared.xml).toContain("<ICMSSN102><orig>0</orig><CSOSN>400</CSOSN></ICMSSN102>");
    expect(prepared.xml).toContain(
      "<PISOutr><CST>99</CST><vBC>0.00</vBC><pPIS>0.00</pPIS><vPIS>0.00</vPIS></PISOutr>",
    );
    expect(prepared.xml).toContain("<COFINSOutr><CST>49</CST>");
    expect(prepared.xml).not.toContain("IBSCBS");
    expect(prepared.xml).not.toContain("cAtivSN");
  });

  it.each<[string, NfeIssueRequest, string[], string[]]>([
    [
      "sem regime regular leva gTribSN no item e no total",
      simplesIbsCbs(),
      [
        "<indTot>1</indTot><cAtivSN>01</cAtivSN></prod>",
        "<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gTribSN>" +
          "<gIBSSN><pIBSSN>0.0500</pIBSSN><vIBSSN>0.05</vIBSSN></gIBSSN>" +
          "<gCBSSN><pCBSSN>0.6200</pCBSSN><vCBSSN>0.65</vCBSSN></gCBSSN></gTribSN></IBSCBS>",
        "<IBSCBSTot><gTribSN><vIBSSN>0.11</vIBSSN><vCBSSN>1.30</vCBSSN></gTribSN></IBSCBSTot>",
      ],
      ["tpRegimeIBSCBS", "gIBSCBS", "vBCIBSCBS"],
    ],
    [
      "com regime regular leva tpRegimeIBSCBS e gIBSCBS",
      simplesRegular(),
      [
        "<CRT>1</CRT><tpRegimeIBSCBS>1</tpRegimeIBSCBS></emit>",
        "<cAtivSN>01</cAtivSN></prod>",
        "<cClassTrib>000001</cClassTrib><gIBSCBS>",
        "<IBSCBSTot><vBCIBSCBS>",
      ],
      ["gTribSN"],
    ],
  ])("Simples Nacional %s, no XSD e na importação", (_, r, present, absent) => {
    const { xml } = prepareNfe(r, assignment({ issuedAt: "2027-03-01T12:00:00Z" }), keys);
    for (const part of present) expect(xml).toContain(part);
    for (const part of absent) expect(xml).not.toContain(part);
  });

  it("monta pela data de Brasília: 28/02 às 23h59 sai sem o grupo, 01/03 à meia-noite recusa", () => {
    const at = (issuedAt: string) => () => prepareNfe(simples(), assignment({ issuedAt }), keys);
    expect(at("2027-03-01T02:59:59Z")().xml).not.toContain("IBSCBS");
    expect(refusal(at("2027-03-01T03:00:00Z"))).toEqual({
      code: "NFE_ISSUE_GROUP_UNSUPPORTED",
      field: "items[0].simplesActivity",
    });
  });

  it("recusa o certificado que não confere com a chave antes de devolver o XML", () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    expect(
      refusal(() =>
        prepareNfe(request(), assignment(), {
          privateKeyPem: other.export({ type: "pkcs8", format: "pem" }).toString(),
          certificatePem: certificate.cert,
        }),
      ),
    ).toEqual({ code: "NFE_ISSUE_SELF_CHECK_FAILED", field: "signature" });
  });
});

type Edit = (r: NfeIssueRequest) => void;
const item0 = (r: NfeIssueRequest) => r.items[0]!;

describe("conferência do pedido, antes de qualquer reserva", () => {
  it("aceita o pedido do corpus e devolve a UF do emitente", () => {
    expect(check(request())).toEqual({ stateCode: "35", ibsCbs: "regular" });
  });

  it.each<[string, Edit, string, string]>([
    [
      "regime fora do CRT 1 e do 3",
      (r) => (r.issuer.taxRegime = "2"),
      "NFE_ISSUE_REGIME_UNSUPPORTED",
      "issuer.taxRegime",
    ],
    [
      "CSOSN no regime normal (regra 591)",
      (r) => (item0(r).icms = { cst: "102", origin: "0" }),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].icms.cst",
    ],
    [
      "CFOP fora da venda interna",
      (r) => (item0(r).cfop = "6102"),
      "NFE_ISSUE_OPERATION_UNSUPPORTED",
      "items[0].cfop",
    ],
    [
      "destinatário de outra UF",
      (r) => (r.recipient.address = { ...r.recipient.address, state: "RJ", cityCode: "3304557" }),
      "NFE_ISSUE_OPERATION_UNSUPPORTED",
      "recipient.address.state",
    ],
    [
      "ICMS com substituição tributária",
      (r) => (item0(r).icms = { cst: "10", origin: "0" } as never),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].icms.cst",
    ],
    [
      "PIS fora do conjunto",
      (r) => (item0(r).pis = { cst: "49" } as never),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].pis.cst",
    ],
    [
      "IBS/CBS com alíquota reduzida",
      (r) => (item0(r).ibsCbs = { ...item0(r).ibsCbs, cst: "200" } as never),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].ibsCbs",
    ],
    [
      "frete por conta do destinatário",
      (r) => (r.freightMode = "1" as never),
      "NFE_ISSUE_OPERATION_UNSUPPORTED",
      "freightMode",
    ],
    [
      "pagamento com cartão",
      (r) => (r.payments[0]!.method = "03"),
      "NFE_ISSUE_PAYMENT_UNSUPPORTED",
      "payments[0].method",
    ],
  ])("recusa grupo ou operação fora do recorte: %s", (_, edit, code, field) => {
    const r = request();
    edit(r);
    expect(refusal(() => check(r))).toEqual({ code, field });
  });

  it("aceita o pedido do Simples Nacional", () => {
    expect(check(simples())).toEqual({ stateCode: "35", ibsCbs: "none" });
    expect(check(simplesIbsCbs())).toEqual({ stateCode: "35", ibsCbs: "simples" });
    expect(check(simplesRegular())).toEqual({ stateCode: "35", ibsCbs: "regular" });
  });

  it.each<[string, () => NfeIssueRequest, Edit, string, string]>([
    [
      "item sem o grupo que os outros levam",
      simplesIbsCbs,
      (r) => delete r.items[1]!.ibsCbsSimples,
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[1].ibsCbsSimples",
    ],
    [
      "grupo sem a atividade",
      simplesIbsCbs,
      (r) => delete item0(r).simplesActivity,
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].simplesActivity",
    ],
    [
      "atividade fora do CFOP 5102",
      simplesIbsCbs,
      (r) => (item0(r).simplesActivity = "03" as never),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].simplesActivity",
    ],
    [
      "CST de outra tributação",
      simplesIbsCbs,
      (r) => (item0(r).ibsCbsSimples!.cst = "410" as never),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].ibsCbsSimples",
    ],
    [
      "gIBSCBS sem a opção no perfil",
      simplesIbsCbs,
      (r) => (item0(r).ibsCbs = request().items[0]!.ibsCbs),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].ibsCbs",
    ],
    [
      "valor com alíquota zero",
      simplesIbsCbs,
      (r) => (item0(r).ibsCbsSimples!.ibsRate = "0.00"),
      "NFE_ISSUE_TAX_AMOUNT_MISMATCH",
      "items[0].ibsCbsSimples.ibsAmount",
    ],
    [
      "total do gTribSN fora da soma (W59j-10)",
      simplesIbsCbs,
      (r) => (r.totals.cbsSimples = "1.31"),
      "NFE_ISSUE_TOTAL_MISMATCH",
      "totals.cbsSimples",
    ],
    [
      "total do gTribSN ausente (W59h-10)",
      simplesIbsCbs,
      (r) => delete r.totals.ibsSimples,
      "NFE_ISSUE_VALUE_INVALID",
      "totals.ibsSimples",
    ],
    [
      "total do gTribSN sem o grupo nos itens (W59h-20)",
      simples,
      (r) => (r.totals.ibsSimples = "0.11"),
      "NFE_ISSUE_TOTAL_MISMATCH",
      "totals.ibsSimples",
    ],
    [
      "gTribSN com o regime regular",
      simplesRegular,
      (r) => (item0(r).ibsCbsSimples = simplesIbsCbs().items[0]!.ibsCbsSimples),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].ibsCbsSimples",
    ],
    [
      "regime regular sem gIBSCBS",
      simplesRegular,
      (r) => delete item0(r).ibsCbs,
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].ibsCbs",
    ],
    [
      "gTribSN no CRT 3",
      request,
      (r) => (item0(r).ibsCbsSimples = simplesIbsCbs().items[0]!.ibsCbsSimples),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].ibsCbsSimples",
    ],
    [
      "atividade do Simples no CRT 3",
      request,
      (r) => (item0(r).simplesActivity = "01"),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].simplesActivity",
    ],
    [
      "opção pelo regime regular no CRT 3",
      request,
      (r) => (r.issuer.regularIbsCbs = true),
      "NFE_ISSUE_REGIME_UNSUPPORTED",
      "issuer.regularIbsCbs",
    ],
  ])("recusa IBS e CBS do Simples: %s", (_, from, edit, code, field) => {
    const r = from();
    edit(r);
    expect(refusal(() => check(r))).toEqual({ code, field });
  });

  it.each<[string, Edit, string, string]>([
    [
      "CST de ICMS no Simples (regra 590)",
      (r) => (item0(r).icms = { cst: "40", origin: "0" }),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].icms.cst",
    ],
    [
      "CSOSN com crédito ou ST",
      (r) => (item0(r).icms = { cst: "101", origin: "0" } as never),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].icms.cst",
    ],
    [
      "grupo IBSCBS antes da obrigatoriedade do Simples",
      (r) => (item0(r).ibsCbs = request().items[0]!.ibsCbs),
      "NFE_ISSUE_GROUP_UNSUPPORTED",
      "items[0].ibsCbs",
    ],
    [
      "total de IBS/CBS sem IBSCBS nos itens",
      (r) => (r.totals.cbs = "1.85"),
      "NFE_ISSUE_TOTAL_MISMATCH",
      "totals.cbs",
    ],
    [
      "vPIS do Outr diferente de vBC × pPIS",
      (r) => (item0(r).pis = { cst: "99", base: "105.00", rate: "0.65", amount: "0.70" }),
      "NFE_ISSUE_TAX_AMOUNT_MISMATCH",
      "items[0].pis.amount",
    ],
  ])("recusa no Simples Nacional: %s", (_, edit, code, field) => {
    const r = simples();
    edit(r);
    expect(refusal(() => check(r))).toEqual({ code, field });
  });

  it.each<[string, Edit, string, string]>([
    [
      "vProd além de R$ 0,01 de qCom × vUnCom",
      (r) => (item0(r).total = "100.02"),
      "NFE_ISSUE_ITEM_TOTAL_MISMATCH",
      "items[0].total",
    ],
    [
      "vICMS diferente de vBC × pICMS",
      (r) => (item0(r).icms = { ...item0(r).icms, amount: "18.92" } as never),
      "NFE_ISSUE_TAX_AMOUNT_MISMATCH",
      "items[0].icms.amount",
    ],
    [
      "vPIS diferente de vBC × pPIS",
      (r) => (item0(r).pis = { cst: "01", base: "105.00", rate: "1.65", amount: "1.80" }),
      "NFE_ISSUE_TAX_AMOUNT_MISMATCH",
      "items[0].pis.amount",
    ],
    [
      "vIBSUF diferente de vBC × pIBSUF",
      (r) => (item0(r).ibsCbs!.stateAmount = "0.13"),
      "NFE_ISSUE_TAX_AMOUNT_MISMATCH",
      "items[0].ibsCbs.stateAmount",
    ],
    [
      "vIBS diferente de vIBSUF + vIBSMun",
      (r) => (item0(r).ibsCbs!.ibsAmount = "0.10"),
      "NFE_ISSUE_TAX_AMOUNT_MISMATCH",
      "items[0].ibsCbs.ibsAmount",
    ],
    [
      "vBC do ICMSTot",
      (r) => (r.totals.icmsBase = "105.01"),
      "NFE_ISSUE_TOTAL_MISMATCH",
      "totals.icmsBase",
    ],
    [
      "vProd do ICMSTot",
      (r) => (r.totals.products = "199.99"),
      "NFE_ISSUE_TOTAL_MISMATCH",
      "totals.products",
    ],
    ["vNF", (r) => (r.totals.invoice = "210.00"), "NFE_ISSUE_TOTAL_MISMATCH", "totals.invoice"],
    ["vCBS do IBSCBSTot", (r) => (r.totals.cbs = "1.86"), "NFE_ISSUE_TOTAL_MISMATCH", "totals.cbs"],
    [
      "soma dos pagamentos",
      (r) => (r.payments = [{ method: "15", amount: "200.00" }]),
      "NFE_ISSUE_PAYMENT_MISMATCH",
      "payments",
    ],
  ])("recusa valor incoerente sem recalcular: %s", (_, edit, code, field) => {
    const r = request();
    edit(r);
    expect(refusal(() => check(r))).toEqual({ code, field });
  });

  // vFrete, vSeg, vDesc e vOutro do item são TDec_1302Opc no PL 010i: ausentes ou acima de zero.
  it.each(["freight", "insurance", "discount", "other"] as const)(
    "%s do item: recusa zero com o campo e assina o menor valor que o XSD aceita",
    (name) => {
      const only = (value?: string) => {
        const r = request();
        for (const key of ["freight", "insurance", "discount", "other"] as const) {
          delete item0(r)[key];
          r.totals[key] = "0.00";
        }
        if (value !== undefined) item0(r)[name] = value;
        const invoice = value !== "0.01" ? "200.00" : name === "discount" ? "199.99" : "200.01";
        if (value === "0.01") r.totals[name] = value;
        r.totals.invoice = invoice;
        r.payments = [{ method: "15", amount: invoice }];
        return r;
      };
      for (const zero of ["0", "0.00"])
        expect(refusal(() => check(only(zero)))).toEqual({
          code: "NFE_ISSUE_VALUE_INVALID",
          field: `items[0].${name}`,
        });
      const element = { freight: "vFrete", insurance: "vSeg", discount: "vDesc", other: "vOutro" };
      const products = (xml: string) => xml.slice(0, xml.indexOf("<total>"));
      const least = products(prepareNfe(only("0.01"), assignment(), keys).xml);
      expect(tag(least, element[name])).toBe("0.01");
      const absent = products(prepareNfe(only(), assignment(), keys).xml);
      expect(absent).not.toContain(`<${element[name]}>`);
    },
  );

  it("aceita a tolerância de R$ 0,01 da multiplicação e nada além", () => {
    const r = request();
    item0(r).icms = { ...item0(r).icms, amount: "18.91" } as never;
    r.totals.icms = "18.91";
    expect(check(r).stateCode).toBe("35");
  });

  it.each<[string, Edit, string, string]>([
    [
      "valor com três casas",
      (r) => (item0(r).total = "100.000"),
      "NFE_ISSUE_VALUE_INVALID",
      "items[0].total",
    ],
    [
      "valor como número",
      (r) => (r.totals.cbs = 1.85 as never),
      "NFE_ISSUE_VALUE_INVALID",
      "totals.cbs",
    ],
    [
      "texto fora do Latin-1",
      (r) => (item0(r).description = "PRODUTO \u{1F4E6}"),
      "NFE_ISSUE_TEXT_INVALID",
      "items[0].description",
    ],
    [
      "texto com espaço na ponta",
      (r) => (r.recipient.name = "DESTINATARIO "),
      "NFE_ISSUE_TEXT_INVALID",
      "recipient.name",
    ],
    [
      "e-mail com espaço",
      (r) => (r.recipient.email = "compras @exemplo.com.br"),
      "NFE_ISSUE_FIELD_INVALID",
      "recipient.email",
    ],
    [
      "CNPJ com dígito errado",
      (r) => (r.recipient.cnpj = "11444777000162"),
      "NFE_ISSUE_CNPJ_INVALID",
      "recipient.cnpj",
    ],
    [
      "GTIN com dígito errado",
      (r) => (r.items[1]!.gtin = "7891234567890"),
      "NFE_ISSUE_GTIN_INVALID",
      "items[1].gtin",
    ],
    [
      "município de outra UF",
      (r) => (r.issuer.address.cityCode = "3304557"),
      "NFE_ISSUE_CITY_STATE_MISMATCH",
      "issuer.address.cityCode",
    ],
  ])("recusa campo malformado: %s", (_, edit, code, field) => {
    const r = request();
    edit(r);
    expect(refusal(() => check(r))).toEqual({ code, field });
  });
});

describe("numeração da emissão", () => {
  it.each<[string, Partial<NfeAssignment>, string]>([
    ["cNF igual ao número", { number: "40718263" }, "NFE_ISSUE_NUMERIC_CODE_INVALID"],
    ["cNF em sequência proibida", { numericCode: "12345678" }, "NFE_ISSUE_NUMERIC_CODE_INVALID"],
    ["série acima de 889", { series: "890" }, "NFE_ISSUE_SERIES_INVALID"],
    ["número com zero à esquerda", { number: "0123" }, "NFE_ISSUE_NUMBER_INVALID"],
    ["data sem fuso", { issuedAt: "2026-12-01T02:30:00" }, "NFE_ISSUE_ISSUED_AT_INVALID"],
    ["31 de fevereiro", { issuedAt: "2026-02-31T10:00:00Z" }, "NFE_ISSUE_ISSUED_AT_INVALID"],
    ["hora 24", { issuedAt: "2026-02-28T24:00:00.000Z" }, "NFE_ISSUE_ISSUED_AT_INVALID"],
  ])("recusa %s", (_, overrides, code) => {
    expect(refusal(() => buildNfe(request(), assignment(overrides))).code).toBe(code);
  });

  it("sorteia um cNF que a regra 897 aceita", () => {
    const draws = [11111111, 123, 12345678, 4_071_826];
    expect(newNumericCode("123", () => draws.shift()!)).toBe("04071826");
  });
});

describe("autorização: protocolo e nfeProc", () => {
  const prepared = () => prepareNfe(request(), assignment(), keys);
  const protocol = (p: ReturnType<typeof prepareNfe>, status = "100", digest = p.digest) =>
    protocolXml({
      environment: "2",
      appVersion: "SANDBOX",
      accessKey: p.accessKey,
      receivedAt: "2026-12-01T00:00:00-03:00",
      number: "135260000000001",
      digest,
      status,
      reason: status === "100" ? "Autorizado o uso da NF-e" : "Uso Denegado",
    });

  it("o nfeProc do XML guardado com o protocolo passa no parser e prova a autorização", () => {
    const p = prepared();
    const proc = buildNfeProc(p.xml, protocol(p));
    expect(proc).toContain(p.xml.replace(/^<\?xml[^?]*\?>/, ""));
    const result = processNfe(new TextEncoder().encode(proc));
    expect(result.checks).toMatchObject({
      xsd: { status: "passed" },
      identity: { status: "passed" },
      signature: { status: "passed", code: "SIGNATURE_INTEGRITY_VALID" },
      normalization: { status: "passed" },
    });
    const document = result.parsing!.document;
    if (document.kind !== "invoice") throw new Error("kind");
    expect(document.protocol).toMatchObject({ status: "100", digest: p.digest, key: p.accessKey });
  });

  it("lê autorização e denegação e confere chave, ambiente e digest", () => {
    const p = prepared();
    const read = readProtocol(protocol(p));
    expect(read).toMatchObject({ kind: "authorized", status: "100", environment: "2" });
    const expected = { accessKey: p.accessKey, environment: "2" as const, digest: p.digest };
    expect(protocolMatches(read, expected)).toBe(true);
    expect(readProtocol(protocol(p, "302")).kind).toBe("denied");
    expect(readProtocol(protocol(p, "204")).kind).toBe("other");
    // Outro XML com a mesma chave nunca vale para a emissão guardada.
    expect(protocolMatches(readProtocol(protocol(p, "100", "outro")), expected)).toBe(false);
    expect(protocolMatches(read, { ...expected, environment: "1" })).toBe(false);
  });

  it("recusa protocolo ilegível ou de outra raiz", () => {
    expect(refusal(() => readProtocol("<retConsSitNFe/>")).code).toBe("NFE_PROTOCOL_INVALID");
    expect(refusal(() => buildNfeProc("<x/>", "<protNFe/>")).code).toBe("NFE_PROTOCOL_INVALID");
  });
});
