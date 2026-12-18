/**
 * A tabela fixa dos autorizadores de NF-e e o envelope SOAP 1.2 dos seus web services (ADR 0016,
 * §3 e §7), sem parser: o aceite (mutation do Convex) a lê para recusar a UF sem autorizador antes
 * de reservar número, e o worker para saber a única origem e a raiz TLS. Só a homologação
 * (`tpAmb` 2) existe aqui: nenhuma URL de produção entra na tabela nesta entrega. O envelope é
 * genérico para que a recepção de eventos e a inutilização da #595 usem o mesmo.
 */
/**
 * Raiz da cadeia TLS dos servidores da SEFAZ-SP (AC SOLUTI SSL EV G4 ← Autoridade Certificadora
 * Raiz Brasileira v10), que o Node não traz no repositório dele. Baixada de
 * https://acraiz.icpbrasil.gov.br/credenciadas/RAIZ/ICP-Brasilv10.crt em 18/12/2026; SHA-256
 * 6E0BFF069A26994C15DE2C4888CC54AF84882E5495B7FBF66BE9CCFFEC7489F6, vale até 01/07/2032. Se o
 * servidor trocar de cadeia, o status falha antes de qualquer envio (`transient`); troque aqui.
 */
export const ICP_BRASIL_ROOT_V10 = `-----BEGIN CERTIFICATE-----
MIIGrDCCBJSgAwIBAgIJANLVi0S/gZNCMA0GCSqGSIb3DQEBDQUAMIGYMQswCQYD
VQQGEwJCUjETMBEGA1UECgwKSUNQLUJyYXNpbDE9MDsGA1UECww0SW5zdGl0dXRv
IE5hY2lvbmFsIGRlIFRlY25vbG9naWEgZGEgSW5mb3JtYWNhbyAtIElUSTE1MDMG
A1UEAwwsQXV0b3JpZGFkZSBDZXJ0aWZpY2Fkb3JhIFJhaXogQnJhc2lsZWlyYSB2
MTAwHhcNMTkwNzAxMTkxNTU5WhcNMzIwNzAxMTIwMDU5WjCBmDELMAkGA1UEBhMC
QlIxEzARBgNVBAoMCklDUC1CcmFzaWwxPTA7BgNVBAsMNEluc3RpdHV0byBOYWNp
b25hbCBkZSBUZWNub2xvZ2lhIGRhIEluZm9ybWFjYW8gLSBJVEkxNTAzBgNVBAMM
LEF1dG9yaWRhZGUgQ2VydGlmaWNhZG9yYSBSYWl6IEJyYXNpbGVpcmEgdjEwMIIC
IjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAk3AxKl1ZtP0pNyjChqO7qNkn
+/sClZeqiV/Kd7KnnbkDbI2y3VWcUG7feCE/deIxot6GH6JXncRG794UZl+4doD0
D0/cEwBd4DvrDSZm0RT40xhmYYOTxZDJxv+coTHdmsT5aNmSkktfjzYX4HQHh/7M
em+kTOpT/3E4K6B7KVs9HkOT7nXx5yU1qYbVWqI0qpJM9mOTSFx8C9HiKcHvLCvt
1ioXKPAmFuHPkayOcXP2MXeb+VRNjWKU4E+L2t5uZPKVx1M/9i1DztlLb4K8OfYg
GaPDUSF1sxnoGk5qZHLleO6KjCpmuQepmgsBvxi2YNO7X2YUwQQx1AXNSolgtkAR
5gt+1WzxhbFUhItQqlhqxgWHefLmiT5T/Ctz/P2v+zSO4efkkIzsi1iwD+ypZvM2
lnIvB24RcSN6jzmCahLPX4CwjwIK6JsSoMVxIhpZHCguUP4LXqP8IWUZ6WgS/4zB
7B9E0EICl2rM1PRy+6ulv+ZOW256e8a0pijUB+hXM1msUq9L92476FAAX8va3sP7
+Uut94+bGHmubcTLImWUPrxNT7QyrvE3FyHicfiHioeFL2oV4cXTLZrEq2wS8R4P
KPdSzNn5Z9e2uMEGYQaSNO+OwvVycpIhOBOqrm12wJ9ZhWKtM5UOo34/o37r5ZBI
TYXAGbhqQDB9mWXwH+0CAwEAAaOB9jCB8zBOBgNVHSAERzBFMEMGBWBMAQEAMDow
OAYIKwYBBQUHAgEWLGh0dHA6Ly9hY3JhaXouaWNwYnJhc2lsLmdvdi5ici9EUENh
Y3JhaXoucGRmMEAGA1UdHwQ5MDcwNaAzoDGGL2h0dHA6Ly9hY3JhaXouaWNwYnJh
c2lsLmdvdi5ici9MQ1JhY3JhaXp2MTAuY3JsMB8GA1UdIwQYMBaAFHTzfv/8n1N6
8Xzrqz6kptoYukVjMB0GA1UdDgQWBBR0837//J9TevF866s+pKbaGLpFYzAPBgNV
HRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjANBgkqhkiG9w0BAQ0FAAOCAgEA
eCNhBSuy/Ih/T+1VOtAJju85SrtoE3vET1qXASpmjQllDHG/ph7VFNRAkC+gha+B
CbjoA5oJ/8wwl+Qdp1KGz6nXXFTLx3osU+kjm0srmBf9nyXHPqvFyvBeB0A7sYb7
TmII9GKD20oCxsdkccR/oE/JuTaNnGq0GYZ2aDb5v62uLi21Y6P9UBiTxZqQ4ojW
ET6kXNjlK238jpXv17FR8Sg3VusCvX7Q8eJkavvHHZDeWck2fSA+ycAc2JeL2Z0B
MSxGWpH32WM9J8+6XqCJUXHiWEV0zCE8wDYiYC+047pTxQI/gB/FcU7jvylh98DJ
kQPHd/Tp6Og3ynlDA9n9uBbxYHVRZs9vsZ/7xTFaxRe+zk8dhgKgZ/3RrcMFB570
2t8LFbyuUE/kQVY6rZ0QJ9qMWQ7VPLRwRhiMeU3k8WDJb/tBbOXHBqldTbWyQ+mp
MEDWhbrzE/IED82wAuO23Tb05cYk2xC7+Izef8fSc3XdJDuPSbcDpWukzyCDtSEH
isLiGEtIbYRiPsF3czlQPsnIEVoTTCWxHCH1zYR6zScSv18Qh69qVe2J40K5jZoP
GEOhq/oKhVJQAdvAFW5Odp7mF3Tk9nivjjsctJSxY26LFiV5GRV+07SSse4ti0aO
jO5PLg5SWjfcOtBG2rz02EIvQAmLcb0kGBtfdj0lW/w=
-----END CERTIFICATE-----
`;

/** Os serviços NF-e 4.00 do autorizador. `event` e `voiding` ficam para a #595. */
export type NfeService = "status" | "authorize" | "receipt" | "consult" | "event" | "voiding";

/** WSDL e operação SOAP de cada serviço (MOC 7.0, web services 4.00). */
const SERVICES: Record<NfeService, { wsdl: string; operation: string; path: string }> = {
  status: { wsdl: "NFeStatusServico4", operation: "nfeStatusServicoNF", path: "nfestatusservico4" },
  authorize: {
    wsdl: "NFeAutorizacao4",
    operation: "nfeAutorizacaoLote",
    path: "nfeautorizacao4",
  },
  receipt: {
    wsdl: "NFeRetAutorizacao4",
    operation: "nfeRetAutorizacaoLote",
    path: "nferetautorizacao4",
  },
  consult: {
    wsdl: "NFeConsultaProtocolo4",
    operation: "nfeConsultaNF",
    path: "nfeconsultaprotocolo4",
  },
  event: { wsdl: "NFeRecepcaoEvento4", operation: "nfeRecepcaoEvento", path: "nferecepcaoevento4" },
  voiding: { wsdl: "NFeInutilizacao4", operation: "nfeInutilizacaoNF", path: "nfeinutilizacao4" },
};

export interface NfeAuthority {
  /** UF do emitente que este autorizador atende. */
  state: string;
  /** `cUF` do IBGE. */
  stateCode: string;
  /** A única origem para onde o A1 pode ir. */
  origin: string;
  /** Raízes TLS do servidor, em PEM. */
  ca: string;
  urls: Record<NfeService, string>;
}

/**
 * Homologação da SEFAZ-SP, da "Relação de Serviços Web" do Portal da NF-e
 * (hom.nfe.fazenda.gov.br/portal/webServices.aspx), lida em 18/12/2026. Uma UF só, a do
 * primeiro emitente (ADR 0016, §1); outra UF não tem autorizador e é recusada antes do número.
 */
const SP_ORIGIN = "https://homologacao.nfe.fazenda.sp.gov.br";
const NFE_HOMOLOGATION_AUTHORITIES: Readonly<Record<string, NfeAuthority>> = Object.freeze({
  SP: Object.freeze({
    state: "SP",
    stateCode: "35",
    origin: SP_ORIGIN,
    ca: ICP_BRASIL_ROOT_V10,
    urls: Object.freeze(
      Object.fromEntries(
        Object.entries(SERVICES).map(([service, { path }]) => [
          service,
          `${SP_ORIGIN}/ws/${path}.asmx`,
        ]),
      ) as Record<NfeService, string>,
    ),
  }),
});

/** O autorizador de homologação da UF, ou `null` se a UF não tem um nesta entrega. */
export function nfeHomologationAuthority(state: string): NfeAuthority | null {
  const key = state.trim().toUpperCase();
  return Object.hasOwn(NFE_HOMOLOGATION_AUTHORITIES, key)
    ? NFE_HOMOLOGATION_AUTHORITIES[key]!
    : null;
}

const WSDL_NS = "http://www.portalfiscal.inf.br/nfe/wsdl/";
const SOAP12_NS = "http://www.w3.org/2003/05/soap-envelope";

export interface NfeSoapRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** Envelope SOAP 1.2 com `dadosXml` (sem prólogo) em `nfeDadosMsg`, como o MOC pede no 4.00. */
export function nfeSoapRequest(
  authority: NfeAuthority,
  service: NfeService,
  dadosXml: string,
): NfeSoapRequest {
  const { wsdl, operation } = SERVICES[service];
  const ns = WSDL_NS + wsdl;
  return {
    url: authority.urls[service],
    headers: {
      "Content-Type": `application/soap+xml; charset=utf-8; action="${ns}/${operation}"`,
    },
    body:
      `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="${SOAP12_NS}">` +
      `<soap12:Body><nfeDadosMsg xmlns="${ns}">${dadosXml}</nfeDadosMsg></soap12:Body>` +
      `</soap12:Envelope>`,
  };
}
