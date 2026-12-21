import { gzipSync } from "node:zlib";
/**
 * A synthetic `retDistDFeInt` of the CT-e distribution (`CTeDistribuicaoDFe`, versão 1.00; its
 * `dhResp` has no offset). Envelopes default to `procCTe_v4.00.xsd`.
 */
export function cteDistributionXml(
  options: {
    status?: string;
    last?: number;
    max?: number;
    envelopes?: { nsu: number; xml: Uint8Array | string; schema?: string }[];
  } = {},
) {
  const envelopes = options.envelopes ?? [];
  const last = options.last ?? envelopes.at(-1)?.nsu ?? 0;
  return Buffer.from(
    `<retDistDFeInt xmlns="http://www.portalfiscal.inf.br/cte" versao="1.00"><tpAmb>2</tpAmb><verAplic>synthetic-57</verAplic><cStat>${options.status ?? (envelopes.length ? "138" : "137")}</cStat><xMotivo>Resposta sintetica</xMotivo><dhResp>2026-12-11T12:00:00</dhResp><ultNSU>${nsu(last)}</ultNSU><maxNSU>${nsu(options.max ?? last)}</maxNSU>${envelopes.length ? `<loteDistDFeInt>${envelopes.map((e) => `<docZip NSU="${nsu(e.nsu)}" schema="${e.schema ?? "procCTe_v4.00.xsd"}">${gzipSync(e.xml).toString("base64")}</docZip>`).join("")}</loteDistDFeInt>` : ""}</retDistDFeInt>`,
  );
}
export const nsu = (value: number) => String(value).padStart(15, "0");
export function distributionXml(
  options: {
    status?: string;
    last?: number;
    max?: number;
    environment?: "1" | "2";
    /** The Ambiente Nacional leaves both out of a rejection such as a `consChNFe` 217. */
    withoutNsu?: boolean;
    envelopes?: { nsu: number; xml: Uint8Array | string; schema?: string }[];
  } = {},
) {
  const envelopes = options.envelopes ?? [];
  return Buffer.from(
    `<retDistDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><tpAmb>${options.environment ?? "2"}</tpAmb><verAplic>synthetic-78</verAplic><cStat>${options.status ?? (envelopes.length ? "138" : "137")}</cStat><xMotivo>Resposta sintetica</xMotivo><dhResp>2026-09-23T12:00:00-03:00</dhResp>${options.withoutNsu ? "" : `<ultNSU>${nsu(options.last ?? envelopes.at(-1)?.nsu ?? 0)}</ultNSU><maxNSU>${nsu(options.max ?? options.last ?? envelopes.at(-1)?.nsu ?? 0)}</maxNSU>`}${envelopes.length ? `<loteDistDFeInt>${envelopes.map((e) => `<docZip NSU="${nsu(e.nsu)}" schema="${e.schema ?? "resNFe_v1.01.xsd"}">${gzipSync(e.xml).toString("base64")}</docZip>`).join("")}</loteDistDFeInt>` : ""}</retDistDFeInt>`,
  );
}
