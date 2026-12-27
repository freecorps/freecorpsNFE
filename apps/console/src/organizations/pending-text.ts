import { formatDate, formatDateTime } from "../lib/format";
import {
  UNEXPLAINED_STOP,
  captureMessage,
  integrationTodo,
  stopMessage,
} from "../../../../platform/convex/lib/captureMessages";
import { environmentNames } from "../lib/deployment";
import type { Pending } from "./pending-items";

/** What was issued and where: a rejection in Produção is not one of the Sandbox (#1356). */
const issuance = ({ model, environment }: Pending, state: string) =>
  `Emissão de ${model ? "NF-e" : "NFS-e"} (${environmentNames[environment ?? "sandbox"]}) ${state}`;

/** O título, a explicação e a ação de cada tipo de pendência, no Início e no sino. */
export const pendingText: Record<
  Pending["kind"],
  (item: Pending) => { title: string; note: string; action: string }
> = {
  "issuance-rejected": (item) => ({
    title: issuance(item, "rejeitada"),
    note: `${item.companyName} · ${formatDateTime(item.at)}. Confira o motivo antes de emitir de novo.`,
    action: "Ver rejeição",
  }),
  "issuance-reconciling": (item) => ({
    title: issuance(item, "em reconciliação"),
    note: `${item.companyName} · a resposta do fisco não chegou. A plataforma consulta antes de reenviar; não emita de novo.`,
    action: "Acompanhar",
  }),
  "issuance-paused": (item) => ({
    title: issuance(item, "pausada"),
    note: `${item.companyName} · as tentativas foram suspensas. A emissão diz quem pode retomar.`,
    action: "Ver emissão",
  }),
  "certificate-expiring": (item) => ({
    title: "Certificado vencendo",
    note: `${item.companyName} · o certificado A1 vence em ${formatDate(item.at)}. Envie o novo antes dessa data.`,
    action: "Abrir empresa",
  }),
  "certificate-expired": (item) => ({
    title: "Certificado vencido",
    note: `${item.companyName} · venceu em ${formatDate(item.at)}. Sem certificado válido, a empresa não emite.`,
    action: "Abrir empresa",
  }),
  "import-failed": (item) => ({
    title: "Importação com falha",
    note: `${item.companyName} · ${formatDateTime(item.at)}. Há XML recusado ou processamento com falha ou pausado; confira o resultado por arquivo.`,
    action: "Ver importação",
  }),
  "capture-attention": (item) => {
    const known = stopMessage(item, true);
    // On an integration's capture the resume is the integration's (#607); the rest of what to
    // do, with the technical details, is in the capture.
    const todo = item.origin
      ? integrationTodo(
          known ?? UNEXPLAINED_STOP,
          item.origin,
          "Confira o que fazer na captura.",
          item.service,
        )
      : null;
    return {
      title:
        item.service === "nfse-distribution"
          ? "Captura de NFS-e (Produção) em atenção"
          : "Captura de NF-e (Produção) em atenção",
      // The reason, as the capture panel says it (#432); what to do is there, one click away.
      note: `${item.companyName} · ${known?.reason ?? "a captura parou e não consulta a fonte até alguém agir."} ${todo ?? "Confira o que fazer na captura."}`,
      action: "Abrir captura",
    };
  },
  "capture-terms": (item) => ({
    title: "Captura de NF-e (Produção) aguardando novos termos",
    note: `${item.companyName} · ${captureMessage("CAPTURE_TERMS_PENDING", true)?.reason} Um Proprietário ou Administrador aceita os novos termos na captura, em Produção; as consultas voltam em até uma hora.`,
    action: "Ver termos",
  }),
  "capture-quiet": (item) => ({
    title: "Captura de NF-e (Produção) sem consulta",
    note: `${item.companyName} · sem consulta respondida desde ${formatDate(item.at)}. A Receita pode suspender a distribuição de NF-e do CNPJ depois de 60 dias sem consulta.`,
    action: "Abrir captura",
  }),
};
