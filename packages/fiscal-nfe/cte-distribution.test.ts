import { gzipSync } from "node:zlib";
import { expect, it } from "vite-plus/test";
import {
  CTE_DISTRIBUTION_ENDPOINTS,
  cteDistributionRequest,
  distributeCte,
  parseCteDistribution,
} from "./src/cte-distribution";

const CTE_NS = "http://www.portalfiscal.inf.br/cte";
const nsu = (value: number) => String(value).padStart(15, "0");
/** A synthetic `retDistDFeInt` of the CT-e service; `dhResp` has no offset in this layout. */
function answer(
  options: {
    status?: string;
    last?: number;
    max?: number;
    environment?: "1" | "2";
    ns?: string;
    envelopes?: { nsu: number; xml: string | Uint8Array; schema?: string }[];
  } = {},
) {
  const envelopes = options.envelopes ?? [];
  const last = options.last ?? envelopes.at(-1)?.nsu ?? 0;
  return Buffer.from(
    `<retDistDFeInt xmlns="${options.ns ?? CTE_NS}" versao="1.00"><tpAmb>${options.environment ?? "2"}</tpAmb><verAplic>synthetic</verAplic><cStat>${options.status ?? (envelopes.length ? "138" : "137")}</cStat><xMotivo>Resposta sintetica</xMotivo><dhResp>2026-12-11T12:00:00</dhResp><ultNSU>${nsu(last)}</ultNSU><maxNSU>${nsu(options.max ?? last)}</maxNSU>${envelopes.length ? `<loteDistDFeInt>${envelopes.map((e) => `<docZip NSU="${nsu(e.nsu)}" schema="${e.schema ?? "procCTe_v4.00.xsd"}">${gzipSync(e.xml).toString("base64")}</docZip>`).join("")}</loteDistDFeInt>` : ""}</retDistDFeInt>`,
  );
}
const event = (type: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><procEventoCTe xmlns="${CTE_NS}" versao="4.00"><eventoCTe versao="4.00"><infEvento Id="ID${type}000000000000000000000000000000000000000000001"><tpEvento>${type}</tpEvento></infEvento></eventoCTe></procEventoCTe>`;
const transport = `<cteProc xmlns="${CTE_NS}" versao="4.00"><CTe/></cteProc>`;

it("builds the queue and point queries of the CT-e service, validated by its own XSD", () => {
  const queue = cteDistributionRequest({
    cnpj: "00000000000191",
    uf: "35",
    environment: "production",
    nsu: "41",
  });
  expect(queue.url).toBe(CTE_DISTRIBUTION_ENDPOINTS.production);
  expect(queue.url).toBe(
    "https://www1.cte.fazenda.gov.br/CTeDistribuicaoDFe/CTeDistribuicaoDFe.asmx",
  );
  expect(queue.headers.SOAPAction).toBe(
    '"http://www.portalfiscal.inf.br/cte/wsdl/CTeDistribuicaoDFe/cteDistDFeInteresse"',
  );
  expect(queue.body).toContain(
    `<distDFeInt xmlns="${CTE_NS}" versao="1.00"><tpAmb>1</tpAmb><cUFAutor>35</cUFAutor><CNPJ>00000000000191</CNPJ><distNSU><ultNSU>${nsu(41)}</ultNSU></distNSU></distDFeInt>`,
  );
  expect(queue.body).toContain("<cteDadosMsg>");
  const point = cteDistributionRequest({
    cnpj: "00000000000191",
    uf: "41",
    environment: "sandbox",
    nsu: "7",
    mode: "consNSU",
  });
  expect(point.url).toBe(
    "https://hom1.cte.fazenda.gov.br/CTeDistribuicaoDFe/CTeDistribuicaoDFe.asmx",
  );
  expect(point.body).toContain(
    `<tpAmb>2</tpAmb><cUFAutor>41</cUFAutor><CNPJ>00000000000191</CNPJ><consNSU><NSU>${nsu(7)}</NSU></consNSU>`,
  );
});

it("refuses an invalid request before anything is sent", async () => {
  const valid = { cnpj: "00000000000191", uf: "35", environment: "sandbox" as const, nsu: "0" };
  // The service's `TCnpj` is numeric: an alphanumeric CNPJ, valid for the NF-e, is refused here.
  for (const cnpj of ["12ABC34501DE35", "00000000000192", "invalid"])
    expect(() => cteDistributionRequest({ ...valid, cnpj })).toThrow("DISTRIBUTION_CNPJ_INVALID");
  for (const uf of ["3", "SP", "135"])
    expect(() => cteDistributionRequest({ ...valid, uf })).toThrow("DISTRIBUTION_UF_INVALID");
  // Two digits, but not an IBGE state code: the schema refuses it.
  expect(() => cteDistributionRequest({ ...valid, uf: "99" })).toThrow(
    "DISTRIBUTION_SCHEMA_INVALID",
  );
  expect(() => cteDistributionRequest({ ...valid, nsu: "1234567890123456" })).toThrow(
    "DISTRIBUTION_NSU_INVALID",
  );
  // No query by access key in this service (NT 2015.002 §2.4).
  expect(() =>
    cteDistributionRequest({ ...valid, mode: "consChNFe" as unknown as "distNSU" }),
  ).toThrow("DISTRIBUTION_REQUEST_INVALID");
  let sent = 0;
  await expect(
    distributeCte({
      ...valid,
      uf: "99",
      credential: null,
      transport: async () => {
        sent++;
        return answer();
      },
    }),
  ).rejects.toThrow("DISTRIBUTION_SCHEMA_INVALID");
  expect(sent).toBe(0);
});

it("reads CT-e, CT-e OS and event envelopes with exact bytes and the event type", () => {
  const result = parseCteDistribution(
    answer({
      envelopes: [
        { nsu: 4, xml: transport },
        {
          nsu: 5,
          xml: `<cteOSProc xmlns="${CTE_NS}" versao="4.00"/>`,
          schema: "procCTeOS_v4.00.xsd",
        },
        { nsu: 6, xml: event("110111"), schema: "procEventoCTe_v4.00.xsd" },
        { nsu: 7, xml: event("610110"), schema: "procEventoCTe_v4.00.xsd" },
      ],
      max: 9,
    }),
    "sandbox",
  );
  expect(result.status).toBe("138");
  expect([result.lastNsu, result.maxNsu]).toEqual([nsu(7), nsu(9)]);
  expect(result.envelopes.map((e) => [e.nsu, e.schema, e.eventType])).toEqual([
    [nsu(4), "procCTe_v4.00.xsd", null],
    [nsu(5), "procCTeOS_v4.00.xsd", null],
    [nsu(6), "procEventoCTe_v4.00.xsd", "110111"],
    [nsu(7), "procEventoCTe_v4.00.xsd", "610110"],
  ]);
  expect(Buffer.from(result.envelopes[2]!.xml).toString()).toBe(event("110111"));
  expect(result.envelopes[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
});

it("bounds expansion and refuses entities and unsafe XML", () => {
  expect(() =>
    parseCteDistribution(
      Buffer.from('<!DOCTYPE root [<!ENTITY x SYSTEM "file:///secret">]><root/>'),
      "sandbox",
    ),
  ).toThrow();
  expect(() =>
    parseCteDistribution(
      answer({ envelopes: [{ nsu: 1, xml: Buffer.alloc(3 * 1024 * 1024, 32) }] }),
      "sandbox",
    ),
  ).toThrow("DISTRIBUTION_EXPANSION_LIMIT_OR_INVALID_GZIP");
  expect(() => parseCteDistribution(Buffer.alloc(2 * 1024 * 1024 + 1, 32), "sandbox")).toThrow(
    "DISTRIBUTION_RESPONSE_LIMIT",
  );
  const entity = '<!DOCTYPE x [<!ENTITY e "x">]><procEventoCTe/>';
  expect(() =>
    parseCteDistribution(answer({ envelopes: [{ nsu: 1, xml: entity }] }), "sandbox"),
  ).toThrow();
});
