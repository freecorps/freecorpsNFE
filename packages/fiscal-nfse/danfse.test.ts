import { describe, expect, it } from "vite-plus/test";
import { inspectPdf, readPdfText } from "../../tests/helpers/pdf";
import { buildDps, type DpsInput } from "./src/index";
import { breakLines } from "./src/lineBreak";
import { consultaPublicaUrl, readNfseForDanfse, renderDanfse } from "./src/danfse";
import { campinasInput, nationalInput } from "./tests/inputs";

/**
 * NFS-e sintética no formato do ADN: infNFSe com o grupo emit, valores calculados
 * e a DPS embutida. Chave, nomes e valores são fictícios; nada aqui foi autorizado.
 */
const CHAVE = "35503082112223330001810000000000000042260800000001";
/**
 * `readPdfText` and `inspectPdf` measure text boxes without rotation, so the diagonal watermark looks wider
 * than it is; its geometry is centered on the page in the renderer. Everything else must fit.
 */
const outside = (pages: Array<{ outside: string[] }>) =>
  pages.flatMap((p) => p.outside).filter((item) => item !== "SIMULADA");
/** Nomes que o fisco devolve na NFS-e para os municípios das entradas sintéticas. */
const NAMES: Record<string, string> = { "3509502": "Campinas", "3550308": "São Paulo" };
function nfseXml(dps: DpsInput, extra = "", tail = "") {
  const inner = buildDps(dps).xml;
  const emi = dps.cLocEmi,
    // As entradas sintéticas informam o município, não o país (cPaisPrestacao).
    prestacao = dps.serv.cLocPrestacao!;
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infNFSe Id="NFS${CHAVE}">` +
    `<xLocEmi>${NAMES[emi]}</xLocEmi><xLocPrestacao>${NAMES[prestacao]}</xLocPrestacao>` +
    `<nNFSe>42</nNFSe><cLocIncid>${prestacao}</cLocIncid><xLocIncid>${NAMES[prestacao]}</xLocIncid>` +
    `<xTribNac>Licenciamento ou cessão de direito de uso de programas de computação.</xTribNac>` +
    `<verAplic>SefinNac</verAplic><ambGer>2</ambGer><tpEmis>1</tpEmis><cStat>100</cStat>` +
    `<dhProc>2026-08-29T10:00:05-03:00</dhProc><nDFSe>1</nDFSe>` +
    `<emit><CNPJ>${dps.prest.cnpj}</CNPJ><IM>12345</IM><xNome>Prestador Sintético Ltda</xNome>` +
    `<enderNac><xLgr>Rua do Prestador</xLgr><nro>100</nro><xCpl>Sala 2</xCpl>` +
    `<xBairro>Centro</xBairro><cMun>${emi}</cMun><UF>SP</UF><CEP>13010000</CEP></enderNac>` +
    `<fone>1930000000</fone></emit>` +
    `<valores><vBC>${dps.valores.vServ}</vBC><pAliqAplic>2.00</pAliqAplic><vISSQN>7.94</vISSQN>` +
    `<vTotalRet>7.94</vTotalRet><vLiq>389.06</vLiq></valores>` +
    extra +
    `${inner}${tail}</infNFSe></NFSe>`
  );
}
/** Grupo IBSCBS calculado pelo fisco, com valores fictícios. */
const IBSCBS_NFSE =
  `<IBSCBS><cLocalidadeIncid>3509502</cLocalidadeIncid><xLocalidadeIncid>Campinas</xLocalidadeIncid>` +
  `<valores><vBC>389.06</vBC><uf><pIBSUF>0.10</pIBSUF><pAliqEfetUF>0.10</pAliqEfetUF></uf>` +
  `<mun><pIBSMun>0.00</pIBSMun><pAliqEfetMun>0.00</pAliqEfetMun></mun>` +
  `<fed><pCBS>0.90</pCBS><pRedAliqCBS>10.00</pRedAliqCBS><pAliqEfetCBS>0.81</pAliqEfetCBS></fed></valores>` +
  `<totCIBS><vTotNF>392.87</vTotNF><gIBS><vIBSTot>0.39</vIBSTot><gIBSUFTot><vIBSUF>0.39</vIBSUF></gIBSUFTot>` +
  `<gIBSMunTot><vIBSMun>0.00</vIBSMun></gIBSMunTot></gIBS><gCBS><vCBS>3.42</vCBS></gCBS></totCIBS></IBSCBS>`;

const naoOptante: DpsInput = {
  ...campinasInput,
  prest: { ...campinasInput.prest, opSimpNac: 1, regApTribSN: undefined },
};
/** Optante com os campos que a NT 009 criou e nenhum XSD publicado traz ainda. */
const simplesXml = nfseXml(
  campinasInput,
  IBSCBS_NFSE.replace(
    "<valores><vBC>389.06</vBC>",
    "<valores><vBC>389.06</vBC><vReceitaBrutaSN>397.00</vReceitaBrutaSN>",
  ).replace(
    "</totCIBS>",
    "<gTribSN><pIBSSN>1.25</pIBSSN><vIBSSN>4.96</vIBSSN><pCBSSN>0.75</pCBSSN>" +
      "<vCBSSN>2.98</vCBSSN></gTribSN></totCIBS>",
  ),
)
  .replace("</regApTribSN>", "</regApTribSN><regApIBSCBSSN>1</regApIBSCBSSN>")
  .replace("</cServ>", "<cAtvSN>14</cAtvSN></cServ>");

/** Rótulos dos campos obrigatórios da NT 008 v1.03.01 (itens 2.1.2 a 2.1.13), como no Anexo I. */
const NT008_LABELS = [
  "DANFSe v2.1",
  "Documento Auxiliar da NFS-e",
  "Ambiente Gerador:",
  "Tipo de Ambiente:",
  "CHAVE DE ACESSO DA NFS-E",
  "NÚMERO DA NFS-E",
  "COMPETÊNCIA DA NFS-E",
  "DATA E HORA DA EMISSÃO DA NFS-E",
  "NÚMERO DA DPS",
  "SÉRIE DA DPS",
  "DATA E HORA DA EMISSÃO DA DPS",
  "EMITENTE DA NFS-E",
  "SITUAÇÃO DA NFS-E",
  "FINALIDADE",
  "A autenticidade desta NFS-e pode ser verificada",
  "PRESTADOR / FORNECEDOR",
  "CNPJ / CPF / NIF",
  "Indicador Municipal (Inscrição)",
  "Telefone",
  "Nome / Nome Empresarial",
  "Município / Sigla UF",
  "Código IBGE / CEP",
  "Endereço",
  "E-mail",
  "Simples Nacional na Data de Competência",
  "Regime de Apuração Tributária pelo SN",
  "Reg. Apur. Tributária pelo SN para IBS/CBS",
  "TOMADOR / ADQUIRENTE",
  "SERVIÇO PRESTADO",
  "Código de Tributação Nacional / Municipal",
  "Código da NBS",
  "Local da Prestação / Sigla UF / País",
  "Descrição do Serviço",
  "TRIBUTAÇÃO MUNICIPAL (ISSQN)",
  "Tipo de Tributação do ISSQN",
  "Município / Sigla UF / País de Incidência do ISSQN",
  "Regime Especial de Tributação do ISSQN",
  "Tipo de Imunidade do ISSQN",
  "Suspensão da Exigibilidade do ISSQN",
  "Número Processo Suspensão",
  "BC ISSQN",
  "Alíquota Aplicada",
  "Retenção do ISSQN",
  "ISSQN Apurado",
  "TRIBUTAÇÃO FEDERAL (EXCETO CBS)",
  "IRRF",
  "Contribuição Previdenciária - Retida",
  "Contribuições Sociais - Retidas",
  "PIS - Débito Apuração Própria",
  "COFINS - Débito Apuração Própria",
  "Descrição Contrib. Sociais - Retidas",
  "TRIBUTAÇÃO IBS / CBS",
  "CST / cClassTrib",
  "Indicador de Operação / Código IBGE Incidência / Município Incidência / Sigla UF",
  "Ajustes da Base de Cálculo",
  "Base de Cálculo Após Ajustes",
  "Red. Alíquota IBS / Red. Alíquota CBS",
  "Alíquota - IBS UF / IBS Mun",
  "Alíq. Efetiva Municipal - IBS",
  "Valor Apurado Municipal - IBS",
  "Alíq. Efetiva Estadual - IBS",
  "Valor Apurado Estadual - IBS",
  "Valor Total Apurado - IBS",
  "Alíquota - CBS",
  "Alíquota Efetiva - CBS",
  "Valor Total Apurado - CBS",
  "SIMPLES NACIONAL",
  "Receita Bruta no Simples Nacional",
  "VALOR TOTAL DA NFS-E",
  "VALOR DA OPERAÇÃO / SERVIÇO",
  "Desconto Incondicionado",
  "Desconto Condicionado",
  "Total das Retenções (ISSQN / Federais)",
  "VALOR LÍQUIDO DA NFS-e",
  "Total do IBS/CBS",
  "VALOR LÍQUIDO DA NFS-e + IBS/CBS",
  "INFORMAÇÕES COMPLEMENTARES",
  "Totais Aproximados dos Tributos cfe. Lei nº 12.741/2012:",
];

describe("leitura do XML para o DANFSe", () => {
  it("lê e formata cada campo como a NT 008 pede", () => {
    const data = readNfseForDanfse(nfseXml(campinasInput, IBSCBS_NFSE));
    expect(data).toMatchObject({
      chaveAcesso: CHAVE,
      tpAmb: 2,
      cabecalho: {
        municipio: "Município: Campinas / SP",
        ambienteGerador: "Sistema Nacional da NFS-e",
        tipoAmbiente: "Homologação",
      },
      identificacao: {
        numero: "42",
        competencia: "20/08/2026",
        emissaoNfse: "29/08/2026 10:00:05",
        numeroDps: "1",
        serieDps: "10001",
        emissaoDps: "29/08/2026 10:00:00",
        emitente: "Prestador",
        situacao: "NFS-e Gerada",
        finalidade: "NFS-e regular",
      },
      // A DPS traz só CNPJ, e-mail e regime: o resto vem do grupo emit que o fisco preenche.
      prestador: {
        documento: "11.222.333/0001-81",
        inscricaoMunicipal: "12345",
        telefone: "1930000000",
        nome: "Prestador Sintético Ltda",
        municipio: "Campinas / SP",
        ibgeCep: "3509502 / 13.010-000",
        endereco: "Rua do Prestador, 100, Sala 2, Centro",
        email: "fiscal@prestador.example",
        simplesNacional: "Optante - Microempresa ou Empresa de Pequeno Porte (ME/EPP)",
        regimeApuracao:
          "Regime de apuração dos tributos federais e municipal pelo Simples Nacional",
      },
      tomador: {
        documento: "11.444.777/0001-61",
        inscricaoMunicipal: "-",
        telefone: "-",
        nome: "Tomador Sintético Ltda",
        municipio: "Campinas / SP",
        ibgeCep: "3509502 / 13.000-000",
        endereco: "Rua Exemplo, 10, Bairro Exemplo",
        email: "fiscal@tomador.example",
      },
      destinatario: "O DESTINATÁRIO É O PRÓPRIO TOMADOR/ADQUIRENTE DA OPERAÇÃO",
      intermediario: "INTERMEDIÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e",
      servico: {
        codigoTributacao: "01.05.01 / 001",
        nbs: "1.1103.22.00",
        localPrestacao: "Campinas / SP / BR",
        descricaoTributacao:
          "Licenciamento ou cessão de direito de uso de programas de computação.",
        descricao: "Licenciamento de software (teste)",
      },
      issqn: {
        tipoTributacao: "Operação Tributável",
        localIncidencia: "Campinas / SP / BR",
        regimeEspecial: "Nenhum",
        imunidade: "-",
        suspensao: "-",
        processo: "-",
        beneficio: "-",
        baseCalculo: "R$ 397,00",
        aliquota: "2,00%",
        retencao: "Retido pelo Tomador",
        apurado: "R$ 7,94",
      },
      federal: { irrf: "-", previdenciaria: "-", contribuicoes: "-" },
      ibsCbs: {
        cstClassTrib: "000 / 000001",
        indicadorOperacao: "100501 / 3509502 / Campinas / SP",
        // Das parcelas da soma (desconto, reembolso, ISSQN, PIS e COFINS), só o vISSQN existe.
        ajustes: "R$ 7,94",
        baseCalculo: "R$ 389,06",
        reducoes: "- / - / 10,00%",
        aliquotasIbs: "0,10% / 0,00%",
        aliquotaEfetivaMun: "0,00%",
        valorMun: "R$ 0,00",
        aliquotaEfetivaUf: "0,10%",
        valorUf: "R$ 0,39",
        valorIbs: "R$ 0,39",
        aliquotaCbs: "0,90%",
        aliquotaEfetivaCbs: "0,81%",
        valorCbs: "R$ 3,42",
      },
      total: {
        valorServico: "R$ 397,00",
        descontoIncondicionado: "-",
        descontoCondicionado: "-",
        retencoes: "R$ 7,94",
        valorLiquido: "R$ 389,06",
        ibsCbs: "R$ 3,81",
        valorLiquidoIbsCbs: "R$ 392,87",
      },
      informacoes: { contribuinte: "", demais: "" },
      totaisTributos:
        "Totais Aproximados dos Tributos cfe. Lei nº 12.741/2012: " +
        "Federais: R$ 0,00; Estaduais: R$ 0,00; Municipais: R$ 7,94",
    });
  });

  it("aceita a chave com o CNPJ alfanumérico do emitente (TSIdNFSe da NT 009)", () => {
    const chave = `355030821${"12ABC34501DE35"}${"0".repeat(26)}1`;
    const xml = nfseXml(campinasInput).replace(`NFS${CHAVE}`, `NFS${chave}`);
    expect(readNfseForDanfse(xml).chaveAcesso).toBe(chave);
  });

  it("benefício, deduções e desconto incondicionado saem pela fórmula do XSD", () => {
    const base = nfseXml(campinasInput, IBSCBS_NFSE).replace(
      "</vServPrest>",
      "</vServPrest><vDescCondIncond><vDescIncond>2.00</vDescIncond><vDescCond>1.50</vDescCond></vDescCondIncond>",
    );
    // Leiaute de 02/2026: vCalcDR + vCalcReeRepRes, e o reembolso também entra nas exclusões.
    const febr = readNfseForDanfse(
      base
        .replace(
          "<vBC>397</vBC>",
          "<vCalcDR>10.00</vCalcDR><tpBM>2</tpBM><vCalcBM>3.00</vCalcBM><vBC>397</vBC>",
        )
        .replace(
          "<valores><vBC>389.06</vBC>",
          "<valores><vBC>389.06</vBC><vCalcReeRepRes>5.00</vCalcReeRepRes>",
        ),
    );
    expect(febr.issqn).toMatchObject({
      beneficio: "Redução da BC em %",
      calculoBm: "R$ 3,00",
      ajustes: "R$ 15,00",
      descontoIncondicionado: "R$ 2,00",
    });
    expect(febr.total).toMatchObject({
      descontoIncondicionado: "R$ 2,00",
      descontoCondicionado: "R$ 1,50",
    });
    // 2,00 de desconto + 5,00 de reembolso + 7,94 de ISSQN.
    expect(febr.ibsCbs.ajustes).toBe("R$ 14,94");
    // NT 009: vAjusteBCISSQN + vCalcAjusteBCISSQN, e o ajuste do IBS/CBS no lugar do reembolso.
    const nt009 = readNfseForDanfse(
      base
        .replace(
          "</vDescCondIncond>",
          "</vDescCondIncond><vAjusteBC><pAjusteBCISSQN>0</pAjusteBCISSQN><vAjusteBCISSQN>100.00</vAjusteBCISSQN></vAjusteBC>",
        )
        .replace("<vBC>397</vBC>", "<vCalcAjusteBCISSQN>50.00</vCalcAjusteBCISSQN><vBC>397</vBC>")
        .replace(
          "<valores><vBC>389.06</vBC>",
          "<valores><vBC>389.06</vBC><vCalcAjusteBCIBSCBS>500.00</vCalcAjusteBCIBSCBS>",
        ),
    );
    expect(nt009.issqn.ajustes).toBe("R$ 150,00");
    expect(nt009.ibsCbs.ajustes).toBe("R$ 509,94");
  });

  it("PIS/COFINS retidos vão para as contribuições retidas, e a linha some depois de 2026", () => {
    const xml = (dCompet: string, tpRet: string) =>
      nfseXml({ ...campinasInput, dCompet, dhEmi: `${dCompet}T10:00:00-03:00` }).replace(
        "</tribMun>",
        "</tribMun><tribFed><piscofins><CST>01</CST><vPis>1.10</vPis><vCofins>5.05</vCofins>" +
          `<tpRetPisCofins>${tpRet}</tpRetPisCofins></piscofins><vRetCSLL>3.00</vRetCSLL></tribFed>`,
      );
    expect(readNfseForDanfse(xml("2026-08-20", "1")).federal).toEqual({
      irrf: "-",
      previdenciaria: "-",
      contribuicoes: "R$ 9,15",
      pisCofins: { pis: "R$ 0,00", cofins: "R$ 0,00", descricao: "PIS/COFINS Retidos" },
    });
    expect(readNfseForDanfse(xml("2026-08-20", "2")).federal).toEqual({
      irrf: "-",
      previdenciaria: "-",
      contribuicoes: "R$ 3,00",
      pisCofins: { pis: "R$ 1,10", cofins: "R$ 5,05", descricao: "PIS/COFINS Não Retidos" },
    });
    expect(readNfseForDanfse(xml("2027-01-05", "2")).federal.pisCofins).toBeNull();
  });

  // Débito próprio: PIS 1,10 e COFINS 5,05. Retido: PIS 0,65, COFINS 3,00 e CSLL 1,00, que o
  // emissor soma em vRetCSLL conforme o código (NT 007, item 2.c); no 1, só a CSLL.
  it.each([
    [null, "1.00", "R$ 1,00", "-"],
    ["0", null, "-", "PIS/COFINS/CSLL Não Retidos"],
    // Só o código 1 soma vPis e vCofins às retidas e zera o débito próprio (NT 008, item 2.4.5).
    ["1", "1.00", "R$ 7,15", "PIS/COFINS Retidos"],
    ["2", "1.00", "R$ 1,00", "PIS/COFINS Não Retidos"],
    ["3", "4.65", "R$ 4,65", "PIS/COFINS/CSLL Retidos"],
    ["4", "3.65", "R$ 3,65", "PIS/COFINS Retidos, CSLL Não Retido"],
    ["5", "0.65", "R$ 0,65", "PIS Retido, COFINS/CSLL Não Retido"],
    ["6", "3.00", "R$ 3,00", "COFINS Retido, PIS/CSLL Não Retido"],
    ["7", "4.00", "R$ 4,00", "PIS Não Retido, COFINS/CSLL Retidos"],
    ["8", "1.00", "R$ 1,00", "PIS/COFINS Não Retidos, CSLL Retido"],
    ["9", "1.65", "R$ 1,65", "COFINS Não Retido, PIS/CSLL Retidos"],
  ])(
    "tpRetPisCofins %s: retidas e débito próprio saem como a NT 008 manda",
    (code, vRetCSLL, contribuicoes, descricao) => {
      const data = readNfseForDanfse(
        nfseXml(campinasInput).replace(
          "</tribMun>",
          "</tribMun><tribFed><piscofins><CST>01</CST><vPis>1.10</vPis><vCofins>5.05</vCofins>" +
            (code === null ? "" : `<tpRetPisCofins>${code}</tpRetPisCofins>`) +
            `</piscofins>${vRetCSLL === null ? "" : `<vRetCSLL>${vRetCSLL}</vRetCSLL>`}</tribFed>`,
        ),
      );
      expect(data.federal).toMatchObject({
        contribuicoes,
        pisCofins: {
          pis: code === "1" ? "R$ 0,00" : "R$ 1,10",
          cofins: code === "1" ? "R$ 0,00" : "R$ 5,05",
          descricao,
        },
      });
      // Total retido e líquido são os do XML, nunca recalculados.
      expect(data.total).toMatchObject({ retencoes: "R$ 7,94", valorLiquido: "R$ 389,06" });
    },
  );

  it("lê os campos do Simples Nacional da NT 009, e o não optante fica sem o bloco", () => {
    expect(readNfseForDanfse(simplesXml).prestador.regimeApuracaoIbsCbs).toBe(
      "IBS e CBS apurados pelo SN",
    );
    expect(readNfseForDanfse(simplesXml).servico.atividadeSimples).toBe(
      "Prestação de serviços - Anexo IV",
    );
    expect(readNfseForDanfse(simplesXml).simples).toEqual({
      receitaBruta: "R$ 397,00",
      aliquotaIbs: "1,25%",
      valorIbs: "R$ 4,96",
      aliquotaCbs: "0,75%",
      valorCbs: "R$ 2,98",
    });
    // XML dos leiautes publicados: o optante tem o bloco, sem dado nenhum.
    expect(readNfseForDanfse(nfseXml(campinasInput, IBSCBS_NFSE)).simples).toEqual({
      receitaBruta: "-",
      aliquotaIbs: "-",
      valorIbs: "-",
      aliquotaCbs: "-",
      valorCbs: "-",
    });
    expect(readNfseForDanfse(nfseXml(naoOptante, IBSCBS_NFSE)).simples).toBeNull();
  });

  it("ajuste de comércio exterior entra na soma e o resultado sai sem o sinal", () => {
    const ajustes = (value: string) =>
      readNfseForDanfse(
        nfseXml(campinasInput, IBSCBS_NFSE).replace(
          "</vServPrest>",
          `</vServPrest><vAjusteBC><vAjusteBCIBSCBSComExt>${value}</vAjusteBCIBSCBSComExt></vAjusteBC>`,
        ),
      ).ibsCbs.ajustes;
    // O ISSQN de 7,94 é a outra parcela.
    expect(ajustes("10.00")).toBe("R$ 17,94");
    expect(ajustes("-10.00")).toBe("R$ 2,06");
  });

  it("sem IBSCBS na DPS, o líquido com IBS/CBS repete o valor líquido", () => {
    expect(readNfseForDanfse(nfseXml(nationalInput)).total.valorLiquidoIbsCbs).toBe("R$ 389,06");
  });

  it("obra e imóvel saem com os prefixos da norma, nos dois leiautes", () => {
    const serv = (xml: string) =>
      nfseXml(campinasInput, IBSCBS_NFSE).replace("</cServ>", `</cServ>${xml}`);
    expect(
      readNfseForDanfse(
        serv(
          "<obra><inscImobFisc>IM-1</inscImobFisc><cObra>OBRA-1</cObra></obra>" +
            "<infoCompl><docRef>DOC-1</docRef><xInfComp>Contrato 10</xInfComp></infoCompl>",
        ),
      ).informacoes,
    ).toEqual({
      contribuinte: "Inf. Cont.: Contrato 10",
      demais: "Doc. Ref.: DOC-1 | Inf. Obra - Cód. Obra: OBRA-1 | Insc. Imob.: IM-1",
    });
    expect(
      readNfseForDanfse(serv("<obra><end><endExt><cEndPost>AB-9</cEndPost></endExt></end></obra>"))
        .informacoes.demais,
    ).toBe("Inf. Obra - CEP Ext.: AB-9");
    const imovel = (xml: string) =>
      readNfseForDanfse(
        nfseXml(campinasInput, IBSCBS_NFSE).replace(
          /<\/IBSCBS>(?=<\/infDPS>)/,
          `<imovel>${xml}</imovel></IBSCBS>`,
        ),
      ).informacoes.demais;
    expect(imovel("<inscImobFisc>A1</inscImobFisc><cCIB>CIB00001</cCIB>")).toBe(
      "Inf. Imóvel - CIB: CIB00001 | Insc. Imob.: A1",
    );
    expect(
      imovel(
        "<cMun>3509502</cMun><gUnidImob><inscImobFisc>A1</inscImobFisc><cCIB>CIB00001</cCIB></gUnidImob>" +
          "<gUnidImob><inscImobFisc>A2</inscImobFisc><end><CEP>13010000</CEP></end></gUnidImob>",
      ),
    ).toBe("Inf. Imóvel - CIB: CIB00001 | Inf. Imóvel - CEP: 13010000 | Insc. Imob.: A1, A2");
  });

  it("com pTotTribSN, os totais dos tributos dão lugar à alíquota do Simples", () => {
    const xml = nfseXml(nationalInput).replace(
      /<totTrib>.*<\/totTrib>/,
      "<totTrib><pTotTribSN>6.00</pTotTribSN></totTrib>",
    );
    expect(readNfseForDanfse(xml).totaisTributos).toBe("Alíquota no Simples Nacional: 6,00%");
  });

  it("recusa XML ilegível, sem DPS ou sem chave", () => {
    expect(() => readNfseForDanfse("<NFSe")).toThrow(/ilegível/);
    expect(() =>
      readNfseForDanfse(`<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe/></NFSe>`),
    ).toThrow(expect.objectContaining({ code: "DANFSE_XML_INVALID" }));
    expect(() => readNfseForDanfse(nfseXml(nationalInput).replace(`NFS${CHAVE}`, "NFS1"))).toThrow(
      /chave de acesso/,
    );
    const withoutPrest = nfseXml(nationalInput).replace(/<prest>[\s\S]*?<\/prest>/, "");
    expect(() => readNfseForDanfse(withoutPrest)).toThrow(
      expect.objectContaining({ code: "DANFSE_XML_INVALID", message: "prest ausente na DPS." }),
    );
  });
});

describe("DANFSe em PDF", () => {
  it("imprime numa página todos os campos obrigatórios da NT 008, o QR e a expressão de homologação", async () => {
    const bytes = await renderDanfse(nfseXml(campinasInput, IBSCBS_NFSE));
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const pages = await inspectPdf(bytes);
    expect(pages).toHaveLength(1);
    const [page] = pages;
    for (const label of NT008_LABELS) expect(page!.text).toContain(label);
    for (const value of [
      CHAVE,
      "Município: Campinas / SP",
      "Sistema Nacional da NFS-e",
      "Homologação",
      "29/08/2026 10:00:05",
      "Prestador Sintético Ltda",
      "11.222.333/0001-81",
      "Tomador Sintético Ltda",
      "O DESTINATÁRIO É O PRÓPRIO TOMADOR/ADQUIRENTE DA OPERAÇÃO",
      "INTERMEDIÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e",
      "01.05.01 / 001",
      "1.1103.22.00",
      "Licenciamento de software (teste)",
      "Operação Tributável",
      "Retido pelo Tomador",
      "R$ 397,00",
      "2,00%",
      "R$ 389,06",
      "R$ 392,87",
    ])
      expect(page!.text).toContain(value);
    // Expressão do item 2.4.3 para tpAmb 2, abaixo do título.
    expect(page!.text).toContain("Documento Auxiliar da NFS-e NFS-e SEM VALIDADE JURÍDICA");
    expect(page!.text).not.toContain("SIMULADA");
    expect(page!.qr).toBe(consultaPublicaUrl(CHAVE));
    expect(outside(pages)).toEqual([]);
  });

  it("todos os blocos preenchidos cabem na página, com o Simples Nacional completo", async () => {
    const pessoa = (cnpj: string) =>
      `<CNPJ>${cnpj}</CNPJ><xNome>${"Nome Empresarial Sintético ".repeat(6)}</xNome>` +
      `<end><endNac><cMun>3509502</cMun><CEP>13010000</CEP></endNac><xLgr>Rua</xLgr><nro>1</nro>` +
      `<xBairro>Centro</xBairro></end><fone>1930000000</fone><email>a@b.example</email>`;
    const pages = await readPdfText(
      await renderDanfse(
        simplesXml
          .replace(
            "</toma>",
            `</toma><interm>${pessoa("11444777000161")}</interm><dest>${pessoa("11444777000161")}</dest>`,
          )
          .replace(
            "<xDescServ>Licenciamento de software (teste)",
            `<xDescServ>${"Descrição longa do serviço prestado. ".repeat(40)}`,
          )
          .replace(
            "</cServ>",
            `</cServ><infoCompl><docRef>FIM-DOC-REF</docRef><xInfComp>${"Texto livre do contribuinte. ".repeat(70)}</xInfComp></infoCompl>`,
          ),
      ),
    );
    expect(pages).toHaveLength(1);
    const { text } = pages[0]!;
    for (const label of [
      "Código da Atividade do Simples Nacional",
      "Alíq. Total do IBS no Simples Nacional",
      "Valor Apurado do IBS no Simples Nacional",
      "Alíq. da CBS no Simples Nacional",
      "Valor Apurado da CBS no Simples Nacional",
      "DESTINATÁRIO DA OPERAÇÃO",
      "INTERMEDIÁRIO DA OPERAÇÃO",
      "Descrição longa do serviço",
      // Só a informação do contribuinte é abreviada: a que vem depois dela sai inteira.
      "... | Doc. Ref.: FIM-DOC-REF",
      "Municipais: R$ 7,94",
    ])
      expect(text).toContain(label);
    expect(outside(pages)).toEqual([]);
    const boxes = pages[0]!.boxes.filter((box) => box.str.trim());
    expect(Math.min(...boxes.map((box) => box.y))).toBeGreaterThan(0.3 * (72 / 2.54));
  });

  it("não optante sai sem o bloco do Simples; não incidência troca o bloco do ISSQN pela frase", async () => {
    const [regular] = await readPdfText(await renderDanfse(nfseXml(naoOptante, IBSCBS_NFSE)));
    expect(regular!.text).not.toMatch(/SIMPLES NACIONAL|Receita Bruta/);
    const [semIssqn] = await readPdfText(
      await renderDanfse(
        nfseXml(campinasInput, IBSCBS_NFSE).replace(
          "<tribISSQN>1</tribISSQN>",
          "<tribISSQN>4</tribISSQN>",
        ),
      ),
    );
    expect(semIssqn!.text).toContain(
      "TRIBUTAÇÃO MUNICIPAL (ISSQN) - OPERAÇÃO NÃO SUJEITA AO ISSQN",
    );
    expect(semIssqn!.text).not.toContain("BC ISSQN");
  });

  it("produção sai sem expressão de teste; o simulador sai com ela e com a marca d'água", async () => {
    const [production] = await readPdfText(
      await renderDanfse(nfseXml({ ...nationalInput, tpAmb: 1 })),
    );
    expect(production!.text).toContain("Tipo de Ambiente: Produção");
    expect(production!.text).not.toMatch(/SEM VALIDADE JURÍDICA|SIMULADA|SEM VALOR FISCAL/);
    // O simulador marca o documento mesmo que o XML diga produção.
    const [simulated] = await readPdfText(
      await renderDanfse(nfseXml({ ...nationalInput, tpAmb: 1 }), { mark: "simulated" }),
    );
    expect(simulated!.text).toContain("NFS-e SEM VALIDADE JURÍDICA");
    expect(simulated!.text).toContain("SIMULADA");
  });
});

/** XML sintético com a alíquota trocada direto no texto, sem passar pela validação da DPS. */
const withRate = (pAliqAplic: string) =>
  nfseXml(campinasInput).replace(
    /<pAliqAplic>[^<]*<\/pAliqAplic>/,
    `<pAliqAplic>${pAliqAplic}</pAliqAplic>`,
  );

describe("alíquota no DANFSe", () => {
  it("pAliqAplic com quatro casas sai sem arredondar", () => {
    expect(readNfseForDanfse(withRate("2.01250")).issqn.aliquota).toBe("2,0125%");
  });

  it("alíquota com 200 mil casas que não terminam em zero sai cortada na célula", async () => {
    // O caso que fazia a regex de antes recuar a cada casa; a célula corta o texto antes de medir.
    const [page] = await readPdfText(await renderDanfse(withRate(`2.${"0".repeat(200_000)}1`)));
    expect(page!.text).toMatch(/Alíquota Aplicada +2,0{10,}\.\.\./);
  });
});

/**
 * Mede como a quebra de linha cresce sem depender do relógio: conta os caracteres que ela pede
 * para medir. A medida de mentira dá 1 a cada caractere.
 */
function measuredBreak(text: string, width: number) {
  let measured = 0;
  const lines = breakLines(text, width, 1, (part) => {
    measured += part.length;
    return part.length;
  });
  return { lines, measured };
}

describe("desempenho da quebra de linha do DANFSe", () => {
  // Cada palavra é medida inteira uma vez e a junção com a anterior em cinco caracteres ("x y", x
  // e y); a palavra cortada mede ainda cada caractere sozinho e com o anterior. No pior caso,
  // quatro por caractere. A quebra de antes media nesses casos de 8 a 43 mil por caractere.
  const BUDGET = 4;

  it(`descrição de 5.000 caracteres sem espaço mede cada caractere no máximo ${BUDGET} vezes`, () => {
    const text = "A".repeat(5000);
    const { lines, measured } = measuredBreak(text, 100);
    expect(measured).toBeLessThanOrEqual(BUDGET * text.length);
    expect(lines.every((line) => line.length <= 100)).toBe(true);
    expect(lines.join("")).toBe(text);
  });

  it("descrição de 20.000 caracteres sem espaço sai cortada na página única", async () => {
    const xml = nfseXml(nationalInput).replace(
      /<xDescServ>[^<]*<\/xDescServ>/,
      `<xDescServ>${"A".repeat(20_000)}</xDescServ>`,
    );
    const pages = await readPdfText(await renderDanfse(xml));
    expect(pages).toHaveLength(1);
    const printed = pages[0]!.boxes.filter((b) => /^A+(\.\.\.)?$/.test(b.str));
    const count = printed.reduce((total, b) => total + b.str.replace("...", "").length, 0);
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(1297);
    expect(printed.at(-1)!.str.endsWith("...")).toBe(true);
    expect(outside(pages)).toEqual([]);
  });
});
