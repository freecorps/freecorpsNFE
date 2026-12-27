/**
 * Entradas sintéticas. CNPJs e CPF são números de exemplo com dígitos
 * válidos, sem relação com clientes; o certificado é autoassinado em memória.
 */
import { syntheticCertificate } from "../../../tests/helpers/certificates";
import { COM_EXT_DEFAULTS, buildDps, type DpsInput, type SignerKeys } from "../src/index";

export const PRESTADOR_CNPJ = "11222333000181";
export const TOMADOR_CNPJ = "11444777000161";
/** CNPJ alfanumérico fictício: raiz do exemplo da Receita (12.ABC.345) com a ordem 0001. */
export const LETTERED_CNPJ = "12ABC345000188";

let keys: SignerKeys | undefined;
export function signerKeys(): SignerKeys {
  if (!keys) {
    const certificate = syntheticCertificate({ cnpj: PRESTADOR_CNPJ });
    keys = { privateKeyPem: certificate.key, certificatePem: certificate.cert };
  }
  return keys;
}

export const nationalInput: DpsInput = {
  tpAmb: 2,
  dhEmi: "2026-08-29T10:00:00-03:00",
  verAplic: "FiscalNfseTest_1.0",
  serie: 1,
  nDPS: 42,
  dCompet: "2026-07-31",
  cLocEmi: "3550308",
  prest: {
    cnpj: PRESTADOR_CNPJ,
    email: "fiscal@prestador.example",
    opSimpNac: 3,
    regApTribSN: 1,
    regEspTrib: 0,
  },
  toma: {
    tipo: "CPF",
    cpfCnpj: "11144477735",
    xNome: "Pessoa Sintética",
    cMun: "3550308",
    cep: "01001000",
    xLgr: "Praca da Se",
    nro: "115",
    xBairro: "Centro",
  },
  serv: {
    cLocPrestacao: "3550308",
    cTribNac: "100202",
    xDescServ: "Servico de teste",
  },
  valores: {
    vServ: "67.6",
    tribISSQN: 1,
    tpRetISSQN: 1,
    vTotTribFed: "0",
    vTotTribEst: "0",
    vTotTribMun: "0",
  },
};

/** Campinas: cTribMun, cNBS, pAliq e o grupo IBSCBS (destinatário = tomador). */
export const campinasInput: DpsInput = {
  ...nationalInput,
  serie: 10001,
  nDPS: 1,
  dCompet: "2026-08-20",
  cLocEmi: "3509502",
  toma: {
    tipo: "CNPJ",
    cpfCnpj: TOMADOR_CNPJ,
    xNome: "Tomador Sintético Ltda",
    cMun: "3509502",
    cep: "13000000",
    xLgr: "Rua Exemplo",
    nro: "10",
    xBairro: "Bairro Exemplo",
    email: "fiscal@tomador.example",
  },
  serv: {
    cLocPrestacao: "3509502",
    cTribNac: "010501",
    cTribMun: "001",
    xDescServ: "Licenciamento de software (teste)",
    cNBS: "111032200",
  },
  valores: {
    vServ: "397",
    tribISSQN: 1,
    tpRetISSQN: 2,
    pAliq: "2",
    vTotTribFed: "0",
    vTotTribEst: "0",
    vTotTribMun: "7.94",
  },
  ibsCbs: { finNFSe: 0, cIndOp: "100501", indDest: 0, cst: "000", cClassTrib: "000001" },
};

/** Exportação: tomador fictício nos EUA, valor em USD. */
export const exportInput: DpsInput = {
  ...nationalInput,
  nDPS: 99,
  dCompet: "2026-08-29",
  toma: {
    tipo: "NIF",
    nif: "98-7654321",
    xNome: "Example Grocery LLC",
    cPais: "US",
    cEndPost: "94105",
    xCidade: "San Francisco",
    xEstProvReg: "CA",
    xLgr: "Market St",
    nro: "548",
    xBairro: "SoMa",
    email: "billing@grocery.example",
  },
  serv: {
    cLocPrestacao: "3550308",
    cTribNac: "100202",
    xDescServ: "Assinatura de software - agosto/2026",
    comExt: { ...COM_EXT_DEFAULTS, tpMoeda: "220", vServMoeda: "49" },
  },
  valores: {
    vServ: "269.50",
    tribISSQN: 3,
    cPaisResult: "US",
    tpRetISSQN: 1,
    vTotTribFed: "0",
    vTotTribEst: "0",
    vTotTribMun: "0",
  },
};

/**
 * NFS-e sintética no formato do ADN: infNFSe com emit, valores e a DPS embutida. Chave, nomes e
 * valores são fictícios; nada aqui foi autorizado.
 */
export const CHAVE = "35503082112223330001810000000000000042260800000001";
/**
 * Chave sintética no leiaute do `TSIdNFSe`: município, ambiente gerador, tipo de inscrição, o CNPJ
 * com letras nas posições 10 a 23, número, ano e mês, código e dígito verificador.
 */
export const LETTERED_CHAVE = `355030822${LETTERED_CNPJ}000000000004226080000000012`;
/** `CHAVE` no leiaute 1.02: depois do ano e mês, série da DPS (5), código com letras (4) e DV. */
export const CHAVE_102 = "355030822112223330001810000000000042260800001A7KZ1";
export function nfseXml(
  dps: DpsInput,
  emit = `<CNPJ>${dps.prest.cnpj}</CNPJ><IM>12345</IM>`,
  key = CHAVE,
) {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infNFSe Id="NFS${key}">` +
    `<xLocEmi>São Paulo</xLocEmi><nNFSe>42</nNFSe><cStat>100</cStat>` +
    `<dhProc>2026-08-29T10:00:05-03:00</dhProc>` +
    `<emit>${emit}<xNome>Prestador Sintético Ltda</xNome></emit>` +
    `<valores><vBC>67.6</vBC><pAliqAplic>2.00</pAliqAplic><vISSQN>1.35</vISSQN>` +
    `<vLiq>67.6</vLiq></valores>` +
    `${buildDps(dps).xml}</infNFSe></NFSe>`
  );
}
/**
 * Evento registrado sintético (TCEvento): o pedido de cancelamento da plataforma dentro do
 * `infEvento` que o ADN devolveria. Sem assinatura e sem validade.
 */
export function eventXml(
  options: {
    key?: string;
    author?: string;
    group?: string;
    sequence?: string;
    registeredAt?: string;
  } = {},
) {
  const key = options.key ?? CHAVE;
  const group =
    options.group ??
    `<e101101><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>1</cMotivo>` +
      `<xMotivo>Erro na emissão da nota sintética</xMotivo></e101101>`;
  const type = /^<e(\d{6})>/.exec(group)![1];
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<evento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00">` +
    `<infEvento Id="EVT${key}${type}001"><verAplic>ADN-sintetico</verAplic><ambGer>2</ambGer>` +
    `<nSeqEvento>${options.sequence ?? "1"}</nSeqEvento>` +
    `<dhProc>${options.registeredAt ?? "2026-08-30T09:00:02-03:00"}</dhProc><nDFSe>7</nDFSe>` +
    `<pedRegEvento versao="1.00"><infPedReg Id="PRE${key}${type}"><tpAmb>2</tpAmb>` +
    `<verAplic>freecorpsNFE/1</verAplic><dhEvento>2026-08-30T09:00:00-03:00</dhEvento>` +
    `<CNPJAutor>${options.author ?? PRESTADOR_CNPJ}</CNPJAutor><chNFSe>${key}</chNFSe>${group}</infPedReg>` +
    `</pedRegEvento></infEvento></evento>`
  );
}
