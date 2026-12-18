/**
 * A tabela fixa dos autorizadores de NF-e e o envelope SOAP 1.2 dos seus web services (ADR 0016,
 * §3 e §7), sem parser: o aceite (mutation do Convex) a lê para recusar a UF sem autorizador antes
 * de reservar número, e o worker para saber a única origem e o nome da raiz TLS. Só a homologação
 * (`tpAmb` 2) existe aqui: nenhuma URL de produção entra na tabela nesta entrega. O envelope é
 * genérico para que a recepção de eventos e a inutilização da #595 usem o mesmo.
 */
/** Os serviços NF-e 4.00 do autorizador; `event` e `voiding` servem ao cancelamento e à inutilização. */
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
  /**
   * Nome da raiz TLS do servidor. O PEM fica na plataforma (`platform/convex/lib/nfeIssuanceTrust.ts`):
   * o pacote publicado não leva certificado embutido.
   */
  trust: "icp-brasil-v10";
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
    trust: "icp-brasil-v10",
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
