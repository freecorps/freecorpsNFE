/**
 * Alvos do contrato ADN: JSON {dpsXmlGZipB64} no envio, consulta por DPS,
 * consulta da NFS-e pela chave e registro de eventos. Os quatro caminhos são
 * explícitos por alvo, porque a base de cada um difere:
 *   - Sefin Nacional: hosts e caminhos de `convex/engine/sefin.ts`, base
 *     `/SefinNacional`: POST /nfse, GET /dps/{id}, GET /nfse/{chave},
 *     POST /nfse/{chave}/eventos. Na produção, os mesmos sob `/v2` recebem o
 *     leiaute 1.02 (`api: "v2"`).
 *   - Campinas (IMA): guia da Prefeitura de 18/09/2026, produção desde
 *     21/09/2026, registrado no ADR 0004. Substitui o par do legado
 *     (`novanfse.campinas.sp.gov.br` + `/notafiscal-ws/api/adn` + `/dps`),
 *     que ficou desatualizado. Base `/notafiscal-ws/nfse`: POST {base},
 *     GET {base}/dps/{id}, GET {base}/{chave}, POST {base}/{chave}/eventos.
 */
import { fail } from "./errors.js";

/**
 * Política por validador: Sefin Nacional = RSA-SHA256; Campinas (IMA) só
 * aceita RSA-SHA1/SHA1 (E0714 no homolog em 29/08/2026 com SHA-256, herança
 * do validador ABRASF).
 */
export type SignaturePolicy = "rsa-sha256" | "rsa-sha1";

export type NfseTargetId = "sefin-nacional" | "campinas-adn";
export type NfseEnvironment = "producao-restrita" | "producao";

export interface NfseTarget {
  id: NfseTargetId;
  environment: NfseEnvironment;
  /**
   * `v2`: o endereço da Sefin Nacional de produção que só recebe o leiaute 1.02. Ausente, a base
   * de sempre, que na produção só recebe o 1.01. Uma nota segue até o fim no endereço em que foi
   * emitida; a produção restrita e os outros alvos não têm `v2`.
   */
  api?: "v2";
}

/** Base do `v2` da Sefin de produção (página de APIs do Portal NFS-e, desde 08/12/2026). */
const SEFIN_V2_BASE_PATH = "/v2";

export interface NfseEndpoint extends NfseTarget {
  host: string;
  /** Base comum aos quatro caminhos abaixo, todos relativos a ela. */
  basePath: string;
  /** Envio da DPS: POST {basePath}{submitPath}. */
  submitPath: string;
  /** Consulta por DPS: GET {basePath}{dpsPath}/{id}. */
  dpsPath: string;
  /**
   * Forma do {id} na consulta por DPS: `digits`, os 42 dígitos sem o prefixo
   * "DPS"; `prefixed`, o Id inteiro de 45 caracteres.
   */
  dpsIdForm: "digits" | "prefixed";
  /** NFS-e: GET {basePath}{nfsePath}/{chave}; eventos: POST {basePath}{nfsePath}/{chave}/eventos. */
  nfsePath: string;
  signature: SignaturePolicy;
  /** tpAmb exigido na DPS e nos eventos deste ambiente. */
  tpAmb: 1 | 2;
}

export const SEFIN_HOSTS = {
  producaoRestrita: "sefin.producaorestrita.nfse.gov.br",
  producao: "sefin.nfse.gov.br",
} as const;

export const CAMPINAS_HOSTS = {
  homologacao: "preprod-nfseapi.ima.sp.gov.br",
  producao: "nfseapi.campinas.sp.gov.br",
} as const;

// O guia dá a base `/notafiscal-ws/nfse`: envio por POST na própria base,
// consulta por DPS em {base}/dps/{id}, NFS-e em {base}/{chave} e eventos em
// {base}/{chave}/eventos (a biblioteca `4success/nfse-campinas` usa os
// mesmos). Até 09/10/2026 a base era `/notafiscal-ws` com os caminhos da
// Sefin, e a consulta por DPS caía em `/notafiscal-ws/dps/{id}`, rota que não
// existe: a IMA respondeu 404 e a reconciliação reenviou a DPS (#197).
const CAMPINAS_BASE_PATH = "/notafiscal-ws/nfse";

type EndpointSpec = Pick<
  NfseEndpoint,
  "basePath" | "submitPath" | "dpsPath" | "dpsIdForm" | "nfsePath" | "signature"
> & { hosts: Readonly<Record<NfseEnvironment, string>> };

/**
 * Fonte dos alvos: um `NfseTargetId` sem entrada aqui não compila, e
 * `isNfseTargetId` e `NFSE_TARGET_IDS` derivam destas chaves.
 */
const ENDPOINTS: Readonly<Record<NfseTargetId, EndpointSpec>> = {
  "sefin-nacional": {
    hosts: { producao: SEFIN_HOSTS.producao, "producao-restrita": SEFIN_HOSTS.producaoRestrita },
    basePath: "/SefinNacional",
    submitPath: "/nfse",
    dpsPath: "/dps",
    // A Sefin restrita passou a recusar o Id com o prefixo com E2400 ("O ID da
    // DPS deve conter 42 números"): visto pela plataforma em 07/12/2026, e o
    // 404 de DPS ausente com o prefixo ainda valia em 16/11/2026. Na produção,
    // os 42 dígitos também respondem (E2404 para DPS ausente).
    dpsIdForm: "digits",
    nfsePath: "/nfse",
    signature: "rsa-sha256",
  },
  "campinas-adn": {
    hosts: { producao: CAMPINAS_HOSTS.producao, "producao-restrita": CAMPINAS_HOSTS.homologacao },
    basePath: CAMPINAS_BASE_PATH,
    submitPath: "",
    dpsPath: "/dps",
    // Provado com o Id inteiro na homologação da IMA em 09/10/2026 (#197).
    dpsIdForm: "prefixed",
    nfsePath: "",
    // O validador da IMA rejeitou SHA-256 com E0714 no homolog antigo
    // (29/08/2026). Na homologação nova (preprod-nfseapi), em 09/10/2026, a
    // DPS assinada em RSA-SHA1 foi autorizada e o pedido de cancelamento
    // registrado (docs/v1.0/evidence/197/README.md). A produção da IMA não
    // foi exercitada pela plataforma.
    signature: "rsa-sha1",
  },
};

/** Motivo do cancelamento (`cMotivo`): 1 erro na emissão, 2 serviço não prestado, 9 outros. */
export type CancelReason = "1" | "2" | "9";

/**
 * Motivos que o alvo registra. Campinas recusa o 1 com L5: o art. 21 da IN DRM/SMF 02/2025 só
 * prevê serviço não prestado (2) e emissão em duplicidade (9), como a Prefeitura respondeu em
 * 15/12/2026 (ADR 0004, seção 6).
 */
export const cancelReasonsOf = (target: string): readonly CancelReason[] =>
  target === "campinas-adn" ? ["2", "9"] : ["1", "2", "9"];

/** Estreita um id persistido ou recebido como texto; só chaves próprias de `ENDPOINTS` contam. */
export const isNfseTargetId = (value: string): value is NfseTargetId =>
  Object.hasOwn(ENDPOINTS, value);

// O literal de `ENDPOINTS` não admite chave fora de `NfseTargetId` e o
// `Record` exige todas, então as chaves são exatamente os alvos.
export const NFSE_TARGET_IDS = Object.freeze(Object.keys(ENDPOINTS)) as readonly NfseTargetId[];

export function resolveEndpoint(target: NfseTarget): NfseEndpoint {
  const { id, environment } = target;
  if (environment !== "producao" && environment !== "producao-restrita")
    return fail("TARGET_INVALID", "Ambiente deve ser producao ou producao-restrita.");
  if (!isNfseTargetId(id)) return fail("TARGET_INVALID", "Alvo NFS-e desconhecido.");
  const { api } = target;
  if (api !== undefined && (api !== "v2" || id !== "sefin-nacional" || environment !== "producao"))
    return fail("TARGET_INVALID", "Só a Sefin Nacional de produção tem o endereço v2.");
  const { hosts, ...paths } = ENDPOINTS[id];
  return {
    id,
    environment,
    host: hosts[environment],
    ...paths,
    ...(api ? { api, basePath: SEFIN_V2_BASE_PATH } : {}),
    tpAmb: environment === "producao" ? 1 : 2,
  };
}

export const endpointUrl = (endpoint: NfseEndpoint, path: string) =>
  `https://${endpoint.host}${endpoint.basePath}${path}`;

/** URL do envio da DPS. */
export const submitUrl = (endpoint: NfseEndpoint) => endpointUrl(endpoint, endpoint.submitPath);
/** URL da consulta por Id da DPS. */
export const dpsUrl = (endpoint: NfseEndpoint, dpsId: string) =>
  endpointUrl(
    endpoint,
    `${endpoint.dpsPath}/${endpoint.dpsIdForm === "digits" ? dpsId.replace(/^DPS/, "") : dpsId}`,
  );
/** URL da NFS-e pela chave de acesso. */
export const nfseUrl = (endpoint: NfseEndpoint, chaveAcesso: string) =>
  endpointUrl(endpoint, `${endpoint.nfsePath}/${chaveAcesso}`);
/** URL dos eventos da NFS-e: POST registra um evento, GET lista os registrados. */
export const eventsUrl = (endpoint: NfseEndpoint, chaveAcesso: string) =>
  `${nfseUrl(endpoint, chaveAcesso)}/eventos`;
