import type { DocumentModel, FiscalStatus } from "@freecorps/contracts/documents";
import { formatDateTime, formatIsoDate } from "../lib/format";
import { StatusBadge, type Tone } from "../ui/layout";

/** The words of a note's fiscal situation, shared by the documents list and the Início. */
export const statusLabels: Record<FiscalStatus, string> = {
  unknown: "Desconhecida",
  authorized: "Autorizada",
  cancelled: "Cancelada",
  denied: "Denegada",
  conflict: "Conflito",
};
const statusTones: Record<FiscalStatus, Tone> = {
  unknown: "neutral",
  authorized: "success",
  cancelled: "danger",
  denied: "danger",
  conflict: "warning",
};
/**
 * `cancellationUnread` (#1056): the authority confirmed the cancellation and the situation, read
 * only from preserved XML, does not say so yet. It never shows the note as a plain "Autorizada".
 */
export function FiscalStatusLabel({
  status,
  cancellationUnread,
}: {
  status: FiscalStatus;
  cancellationUnread?: true;
}) {
  if (cancellationUnread) return <StatusBadge tone="warning">Cancelamento confirmado</StatusBadge>;
  return <StatusBadge tone={statusTones[status]}>{statusLabels[status]}</StatusBadge>;
}
/** The model's name, shared by the documents list, the detail, the Início and the exports. */
export const modelLabels: Record<DocumentModel, string> = {
  "55": "NF-e",
  "65": "NFC-e",
  "57": "CT-e",
  "67": "CT-e OS",
  nfse: "NFS-e",
};
/**
 * Name of the note in the list link and in the detail title. The server reads the number of a
 * summary or event from the access key (#462); without one, issuer and date tell the rows apart,
 * so no link stays generic.
 */
export function documentName(doc: {
  number: string | null;
  model: DocumentModel;
  issuer: string | null;
  issuedAt: string | null;
  importedAt: number;
}) {
  const model = modelLabels[doc.model];
  if (doc.number) return `${model} ${doc.number}`;
  const when = doc.issuedAt
    ? `emitida em ${formatIsoDate(doc.issuedAt)}`
    : `recebida em ${formatDateTime(doc.importedAt)}`;
  return doc.issuer ? `${model} de ${doc.issuer}, ${when}` : `${model} ${when}`;
}
