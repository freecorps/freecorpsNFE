import { vi } from "vite-plus/test";
import { protocolXml } from "../../packages/fiscal-nfe/src/issuance";
import * as certificateTransport from "../../platform/convex/lib/certificateTransport";
import { installCertificate } from "./issuance";
import { nfeFixture, type NfeFixture } from "./nfeIssuance";

/**
 * A controlled SEFAZ-SP homologation for the NF-e 55 suites (#594, #595): every mTLS call is
 * replaced by `certificateRequest` answers written by the test, the A1 is synthetic and every
 * CNPJ is fictitious. Nothing here reaches a tax authority, so nothing here proves an
 * authorization, a cancellation or a voiding in the fiscal world.
 */
export const NS = "http://www.portalfiscal.inf.br/nfe";
export const ORIGIN = "https://homologacao.nfe.fazenda.sp.gov.br";

export function openList(...companies: string[]) {
  vi.stubEnv("FNFE_NFE_HOMOLOGATION_COMPANIES", companies.join(","));
  vi.stubEnv("FNFE_NFE_SANDBOX_TRANSPORT", "sefaz-homologacao");
}

export const soap = (inner: string) =>
  `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg>${inner}</nfeResultMsg></soap:Body></soap:Envelope>`;
export const ret = (root: string, status: string, rest = "") =>
  soap(
    `<${root} xmlns="${NS}" versao="4.00"><tpAmb>2</tpAmb><verAplic>SP</verAplic><cStat>${status}</cStat><xMotivo>m</xMotivo><cUF>35</cUF>${rest}</${root}>`,
  );
export type Sent = { service: string; body: string; key: string | null };
/** A protocol of the authority for the NF-e it received, unless `digest` says otherwise. */
export const protocol = (key: string, digest: string, status = "100") =>
  protocolXml({
    environment: "2",
    appVersion: "SP_NFE_PL009_V4",
    accessKey: key,
    receivedAt: "2026-12-10T09:00:01-03:00",
    number: "135260000000001",
    digest,
    status,
    reason: status === "100" ? "Autorizado o uso da NF-e" : `Motivo ${status}`,
  });

/**
 * The SEFAZ-SP homologation, answered by `answer` per service. It records each request and the
 * digest of the NF-e it received, so a protocol can repeat it.
 */
export function sefaz(answer: (sent: Sent, state: { digest: string | null }) => string | Error) {
  const state = { digest: null as string | null };
  const sent: Sent[] = [];
  const spy = vi
    .spyOn(certificateTransport, "certificateRequest")
    .mockImplementation(async (target) => {
      const service = /\/ws\/(\w+)\.asmx$/.exec(target.url)![1]!;
      const body = target.body ?? "";
      const key =
        /Id="NFe(\w{44})"/.exec(body)?.[1] ?? /<chNFe>(\w{44})<\/chNFe>/.exec(body)?.[1] ?? null;
      if (service === "nfeautorizacao4")
        state.digest = /<DigestValue>([^<]+)<\/DigestValue>/.exec(body)![1]!;
      const entry = { service, body, key };
      sent.push(entry);
      const reply = answer(entry, state);
      if (reply instanceof Error) throw reply;
      return { status: 200, body: Buffer.from(reply, "utf8") };
    });
  return { spy, sent, state };
}
export const operating = (sent: Sent) =>
  sent.service === "nfestatusservico4" ? ret("retConsStatServ", "107") : null;
export const authorized = (key: string, digest: string) =>
  ret("retEnviNFe", "104", protocol(key, digest).replace(/ xmlns="[^"]+"/, ""));
export const found = (key: string, digest: string) =>
  ret("retConsSitNFe", "100", `<chNFe>${key}</chNFe>${protocol(key, digest)}`);
export const absent = (key: string) => ret("retConsSitNFe", "217", `<chNFe>${key}</chNFe>`);

export async function homologationFixture(options: { certificate?: boolean } = {}) {
  const f = await nfeFixture();
  if (options.certificate !== false) await installCertificate(f as never);
  openList(f.scope.companyId);
  return f;
}
/** The vault's answers to the NF-e transport, in order. */
export async function audits(f: NfeFixture) {
  const rows = await f.t.run((ctx) => ctx.db.query("certificateAudit").collect());
  return rows.filter((r) => r.action === "nfe-transport").map((r) => r.result);
}
export const services = (sent: Sent[]) => sent.map((s) => s.service.replace(/^nfe|4$/g, ""));
