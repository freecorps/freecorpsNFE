/**
 * O que cada código da emissão NFS-e quer dizer, na emissão, na "Situação" da operação e na
 * auditoria. Só o que o código prova: um envio sem resposta não é recusa, e um código que tanto
 * espera quanto encerra não diz qual dos dois aconteceu.
 */
const nfseCodes: Readonly<Record<string, string>> = {
  ADN_REJECTED: "Rejeitada pelo fisco",
  ADN_UNAVAILABLE: "Fisco indisponível",
  ADN_RATE_LIMITED: "Fisco limitou a frequência de chamadas",
  ADN_ACCESS_DENIED: "Fisco recusou o acesso do certificado",
  TRANSPORT_UNCERTAIN: "Resposta do fisco perdida",
  RESPONSE_UNREADABLE: "Resposta do fisco ilegível",
  HTTP_UNEXPECTED: "Resposta inesperada do fisco",
  DPS_ALREADY_EXISTS: "DPS já existente no fisco",
  CONSULT_INCONCLUSIVE: "Consulta ao fisco inconclusiva",
  TRANSPORT_FAILED: "Falha de comunicação",
  NFSE_DOWNLOAD_PENDING: "Download da NFS-e pendente",
  NFSE_DPS_MISMATCH: "A NFS-e que o fisco devolveu não confere com a DPS enviada",
  NFSE_XML_UNREADABLE: "A NFS-e que o fisco devolveu não pôde ser lida",
  NFSE_XML_LIMIT: "XML acima do tamanho que o painel guarda",
  PTAX_UNAVAILABLE: "Cotação PTAX indisponível",
  ISSUANCE_TRANSPORT_DISABLED:
    "Emissão sem transporte fiscal disponível, ou pedida antes da ativação atual da emissão real",
  ISSUANCE_RESEND_BLOCKED:
    "Reenvio não saiu: emissão real sem ativação que permita reenviar, com um envio anterior",
  ISSUANCE_TARGET_INVALID: "Destino do envio não configurado para esta emissão",
  ISSUANCE_CHANGED: "Emissão alterada durante a tentativa",
  CERTIFICATE_UNAVAILABLE: "Certificado indisponível",
  DPS_UNAVAILABLE: "DPS não foi encontrada ou não confere com a guardada",
  DPS_FIELD_INVALID: "Campo da DPS inválido",
  DPS_SCHEMA_INVALID: "DPS fora do XSD oficial, não enviada",
  DPS_COMPETENCE_FUTURE: "Competência da DPS posterior à emissão",
  DPS_EXPORT_COMEXT: "Tomador no exterior sem os dados de comércio exterior",
  DPS_ID_INVALID: "Identificador da DPS inválido",
  DPS_ID_MISMATCH: "Identificador da DPS divergente",
  EVENT_UNAVAILABLE: "Pedido de cancelamento não foi encontrado ou não confere com o guardado",
  EVENT_FIELD_INVALID: "Campo do pedido de cancelamento inválido",
  EVENT_SCHEMA_INVALID: "Pedido de cancelamento fora do XSD oficial, não enviado",
  EVENT_ID_MISMATCH: "Identificador do pedido de cancelamento divergente",
  IBSCBS_INPUT_INVALID: "Dados de IBS e CBS inválidos",
  IBSCBS_NO_RULE: "Sem regra de IBS e CBS para os dados informados",
  DECIMAL_INVALID: "Valor decimal inválido",
  DECIMAL_PRECISION: "Valor decimal com casas demais",
  ACCESS_KEY_INVALID: "Chave de acesso da NFS-e inválida",
  ENVIRONMENT_MISMATCH: "Ambiente divergente",
  TARGET_INVALID: "Destino do envio inválido",
  SIGNATURE_FAILED: "Assinatura do XML não pôde ser feita",
  SIGNATURE_NOT_VERIFIED: "Assinatura do XML não conferiu",
  SIGNATURE_POLICY_INVALID: "Regra de assinatura do XML inválida",
  SIGNATURE_TARGET_INVALID: "XML sem o trecho a assinar",
  XML_CHAR_INVALID: "Texto com caractere que o XML não aceita",
  XML_MALFORMED: "XML malformado",
  XML_DECOMPRESS_INVALID: "XML compactado do fisco não pôde ser aberto",
  NFSE_EVENT_NONE: "O fisco respondeu que a NFS-e não tem eventos",
  NFSE_EVENT_NOT_FOUND: "O fisco não listou o evento de cancelamento",
  NFSE_EVENT_UNREADABLE: "O evento de cancelamento que o fisco devolveu não pôde ser lido",
};

/** O texto do código na emissão NFS-e, ou `undefined` quando ela não o conhece. */
export const nfseCodeText = (code: string) =>
  Object.hasOwn(nfseCodes, code) ? nfseCodes[code] : undefined;
