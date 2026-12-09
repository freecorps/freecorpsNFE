/**
 * Domínios do grupo `tribFed/piscofins` da DPS 1.01, copiados das enumerações do XSD
 * (`TSTipoCST` e `TSTipoRetPISCofins`), iguais nos leiautes de produção e da produção restrita.
 * `schema.test.ts` confere as chaves contra os dois XSD.
 */

/** Código de Situação Tributária do PIS/COFINS (`TSTipoCST`), com o texto do XSD. */
export const PIS_COFINS_CST: Readonly<Record<string, string>> = {
  "00": "Nenhum",
  "01": "Operação tributável com alíquota básica",
  "02": "Operação tributável com alíquota diferenciada",
  "03": "Operação tributável com alíquota por unidade de medida de produto",
  "04": "Operação tributável monofásica, revenda a alíquota zero",
  "05": "Operação tributável por substituição tributária",
  "06": "Operação tributável a alíquota zero",
  "07": "Operação isenta da contribuição",
  "08": "Operação sem incidência da contribuição",
  "09": "Operação com suspensão da contribuição",
  "49": "Outras operações de saída",
  "50": "Com direito a crédito, vinculada exclusivamente a receita tributada no mercado interno",
  "51": "Com direito a crédito, vinculada exclusivamente a receita não tributada no mercado interno",
  "52": "Com direito a crédito, vinculada exclusivamente a receita de exportação",
  "53": "Com direito a crédito, vinculada a receitas tributadas e não tributadas no mercado interno",
  "54": "Com direito a crédito, vinculada a receitas tributadas no mercado interno e de exportação",
  "55": "Com direito a crédito, vinculada a receitas não tributadas no mercado interno e de exportação",
  "56": "Com direito a crédito, vinculada a receitas tributadas e não tributadas no mercado interno e de exportação",
  "60": "Crédito presumido, aquisição vinculada exclusivamente a receita tributada no mercado interno",
  "61": "Crédito presumido, aquisição vinculada exclusivamente a receita não tributada no mercado interno",
  "62": "Crédito presumido, aquisição vinculada exclusivamente a receita de exportação",
  "63": "Crédito presumido, aquisição vinculada a receitas tributadas e não tributadas no mercado interno",
  "64": "Crédito presumido, aquisição vinculada a receitas tributadas no mercado interno e de exportação",
  "65": "Crédito presumido, aquisição vinculada a receitas não tributadas no mercado interno e de exportação",
  "66": "Crédito presumido, aquisição vinculada a receitas tributadas e não tributadas no mercado interno e de exportação",
  "67": "Crédito presumido, outras operações",
  "70": "Aquisição sem direito a crédito",
  "71": "Aquisição com isenção",
  "72": "Aquisição com suspensão",
  "73": "Aquisição a alíquota zero",
  "74": "Aquisição sem incidência da contribuição",
  "75": "Aquisição por substituição tributária",
  "98": "Outras operações de entrada",
  "99": "Outras operações",
};

/** Tipo de retenção do PIS/COFINS (`TSTipoRetPISCofins`), com o texto do XSD. */
export const PIS_COFINS_RETENTION: Readonly<Record<string, string>> = {
  "0": "PIS/COFINS/CSLL Não Retidos",
  "1": "PIS/COFINS Retidos",
  "2": "PIS/COFINS Não Retidos",
  "3": "PIS/COFINS/CSLL Retidos",
  "4": "PIS/COFINS Retidos, CSLL Não Retido",
  "5": "PIS Retido, COFINS/CSLL Não Retido",
  "6": "COFINS Retido, PIS/CSLL Não Retido",
  "7": "PIS Não Retido, COFINS/CSLL Retidos",
  "8": "PIS/COFINS Não Retidos, CSLL Retido",
  "9": "COFINS Não Retido, PIS/CSLL Retidos",
};

/**
 * Os tipos sem nenhuma retenção federal. Com retenção, a DPS precisa dos valores retidos
 * (`vPis`, `vCofins`, `vRetCSLL`), que a plataforma não declara (#370, decisão 3).
 */
export const PIS_COFINS_UNWITHHELD = ["0", "2"] as const;
