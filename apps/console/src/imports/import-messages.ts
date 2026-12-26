import { REFUSED_FALLBACK, messageForError } from "../lib/errors";

/**
 * Result codes of the import, in the person's words. The code stays as a detail for support;
 * a code missing here is shown as an unknown failure with the code, never as success.
 */
export const importCodeMessages: Record<string, string> = {
  IMPORTED: "Importado",
  NFSE_BATCH_IMPORTED: "Lote de NFS-e importado",
  DUPLICATE: "Nota já importada antes; nada foi duplicado",
  ARTIFACT_CONFLICT:
    "Outro XML da mesma nota já existe; este foi preservado para conferência e a versão publicada não mudou",
  COMPANY_MISMATCH: "O XML não identifica esta empresa como emitente ou destinatária",
  IDENTITY_INVALID: "A chave ou a identidade fiscal do XML não confere com o conteúdo",
  XML_MALFORMED: "O arquivo não é um XML bem formado (está truncado ou corrompido)",
  XML_INVALID: "O arquivo não é um XML bem formado (está truncado ou corrompido)",
  XML_UNSAFE: "O XML traz declarações (DTD) que não aceitamos por segurança",
  XML_TOO_LARGE: "O XML passa do limite de 2 MB",
  XML_LIMIT_EXCEEDED: "O XML passa dos limites de profundidade ou de quantidade de elementos",
  XML_ENCODING_INVALID: "A codificação de caracteres do XML é inválida",
  XML_ENCODING_UNSUPPORTED: "A codificação de caracteres do XML não é suportada; use UTF-8",
  XML_INPUT_INVALID: "O conteúdo enviado não é um XML",
  XML_SOURCE_INVALID: "A origem do XML não é aceita",
  XML_UNSUPPORTED: "Formato de XML não reconhecido",
  XML_NAMESPACE_UNSUPPORTED: "O XML não segue o padrão da NF-e, NFC-e, CT-e ou CT-e OS",
  XML_SCHEMA_UNSUPPORTED: "Versão do leiaute não suportada",
  XML_MODEL_UNSUPPORTED:
    "Modelo de documento não suportado (só NF-e 55, NFC-e 65, CT-e 57 e CT-e OS 67)",
  XML_EVENT_UNSUPPORTED: "Tipo de evento não suportado",
  XML_FIELD_INVALID: "Um campo obrigatório está ausente ou inválido",
  XML_DECIMAL_INVALID: "Um valor decimal do XML é inválido",
  XML_DUPLICATE_ID: "O XML repete um identificador",
  XML_DUPLICATE_ITEM: "O XML repete o número de um item",
  XML_PROCESSING_INSTRUCTION_UNSUPPORTED: "O XML tem instruções de processamento não aceitas",
  XML_PROCESSING_FAILED: "Não foi possível ler o XML",
  NFSE_LAYOUT_UNSUPPORTED: "Leiaute de NFS-e ainda não suportado",
  NFSE_BATCH_LIMIT: "O lote deve conter de 1 a 20 NFS-e",
  NFSE_DUPLICATE_IDENTITY: "O lote repete a identidade de uma NFS-e",
  NFSE_FIELD_INVALID: "NFS-e com campo obrigatório ausente ou inválido",
  NFSE_INVALID: "NFS-e com campo obrigatório ausente, repetido ou inválido",
  NFSE_EVENT_INVALID: "Evento de NFS-e com campo obrigatório ausente, repetido ou inválido",
  RESULT_TOO_LARGE: "O resultado passa do limite de tamanho da importação",
  PROCESSOR_UNSUPPORTED: "Versão de processamento não suportada",
  ORIGINAL_UNAVAILABLE: "O original enviado não está mais disponível",
  ORIGINAL_HASH_MISMATCH: "O original armazenado não confere com o enviado",
  ACCESS_REVOKED: "O acesso à empresa mudou durante o processamento",
  PROCESSING_CHANGED: "O processamento mudou durante a retomada",
  NOTES_QUOTA_EXCEEDED:
    "As NFS-e novas do lote passam do limite de notas novas do mês em Produção; nenhuma foi gravada. Importe o lote de novo quando houver saldo.",
};

/**
 * Recusas do pedido de importação (`reserveImport` e `confirm` em `platform/convex/imports.ts`),
 * antes de qualquer resultado: o lote não foi aceito ou não pôde seguir. As recusas de cada
 * arquivo (prazo, conteúdo, acesso) têm o próprio texto em `refusalAction`.
 */
const importRequestMessages: Record<string, string> = {
  IDEMPOTENCY_CONFLICT:
    "Esta tentativa já foi registrada com outros arquivos. Use “Nova importação” e escolha os arquivos de novo.",
  INVALID_REQUEST: "Escolha de 1 a 20 arquivos XML por importação.",
  INVALID_FILE:
    "Um dos arquivos não foi aceito: o nome precisa terminar em .xml, com até 180 caracteres antes da extensão, e o arquivo, ter até 2 MB.",
  NOT_FOUND: "Empresa ou importação indisponível, ou seu acesso mudou. Recarregue a página.",
  SCOPE_DENIED:
    "Seu papel não importa XML nesta empresa. Peça a um proprietário, administrador ou operador.",
};
/**
 * Mensagem da recusa do pedido. `fallback` é a falha sem código, como a resposta perdida;
 * `refused`, a de um código que nenhuma tabela conhece.
 */
export function importRequestError(error: unknown, fallback: string, refused = REFUSED_FALLBACK) {
  return messageForError(error, importRequestMessages, fallback, refused);
}

const writers = "Peça a um proprietário, administrador ou operador.";
/**
 * Recusas de reprocessar um arquivo da importação (`reprocessArtifact` em
 * `platform/convex/importProcessing.ts`): `OPERATION_CONFLICT` diz que o arquivo não foi aceito
 * ou é de um lote NFS-e ABRASF, só para leitura.
 */
const fileReprocessMessages: Record<string, string> = {
  NOT_FOUND: "Arquivo ou empresa indisponível, ou seu acesso mudou. Recarregue a página.",
  SCOPE_DENIED: `Seu papel não permite reprocessar. ${writers}`,
  OPERATION_CONFLICT:
    "Este arquivo não pode ser reprocessado: só um XML aceito volta a ser lido, e o lote de NFS-e ABRASF fica só para leitura.",
  IDEMPOTENCY_CONFLICT: "Esta tentativa já foi usada para outro pedido. Recarregue a página.",
};
export function fileReprocessError(error: unknown, fallback: string) {
  return messageForError(error, fileReprocessMessages, fallback, REFUSED_FALLBACK);
}
/** Recusas de reprocessar as recusas técnicas da empresa (`refusalReprocess.request`). */
const refusalReprocessMessages: Record<string, string> = {
  NOT_FOUND: "Empresa indisponível ou seu acesso a ela mudou. Recarregue a página.",
  SCOPE_DENIED: `Seu papel não permite reprocessar. ${writers}`,
};
export function refusalReprocessError(error: unknown, fallback: string) {
  return messageForError(error, refusalReprocessMessages, fallback, REFUSED_FALLBACK);
}
