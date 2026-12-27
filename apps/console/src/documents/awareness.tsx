import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import { awarenessDeadline } from "../../../../platform/convex/lib/manifestationValues";
import type { CompanyScope } from "../companies/company-context";
import { integrationRecordMessage } from "../companies/company-context";
import { usageFailure, type UsageOrg } from "../billing/usage-errors";
import { errorCode, messageForError } from "../lib/errors";
import { formatDateTime, formatIsoDate, formatShortDateTime } from "../lib/format";
import { authorityStatusText } from "../operations/operation-codes";
import { ActionFailure, useNow } from "../lib/product-components";
import { focusLost } from "../lib/screen";
import { ErrorBoundary } from "../lib/route-errors";
import {
  ManifestTermsLink,
  archivedManifestTerms,
  manifestTermsDate,
} from "../terms/manifestation-terms";
import { TermsText } from "../terms/terms-text";
import {
  Button,
  Callout,
  Card,
  Checkbox,
  ConfirmDialog,
  CopyButton,
  DescriptionList,
  SkeletonBlock,
  StatusBadge,
  type Tone,
} from "../ui";

/**
 * Ciência da Operação (event 210210) of one received NF-e, asked by an owner or admin on the
 * note's page (#590; ADR 0007, amendment of 10/12/2026). The panel says only what the server
 * derived from the sends (`manifestations.get`): "registrada" needs the tax authority's answer,
 * and an answer that never came is an uncertain result, never a failure nor a success.
 */

export type Awareness = FunctionReturnType<typeof api.manifestations.get>;
type Manifestation = NonNullable<Awareness["manifestation"]>;

const SUPPORT = "Fale com o suporte da Freecorps.";
const MANAGERS = "Somente Proprietário ou Administrador registra a Ciência da Operação.";
/** Why a request cannot leave, or why the last one stopped, by the server's code. */
const awarenessMessages: Readonly<Record<string, string>> = {
  ACCESS_DENIED: MANAGERS,
  SCOPE_DENIED: MANAGERS,
  ACCESS_REVOKED:
    "Quem pediu perdeu o papel de Proprietário ou Administrador antes do envio. Outra pessoa com um desses papéis pode pedir.",
  PLAN_INACTIVE:
    "O plano da organização não está vigente. Um proprietário ou administrador renova ou contrata o plano em Uso e plano ou, no Personalizado, com o suporte.",
  PAUSED_BY_USER: "Uma pessoa interrompeu o pedido.",
  CERTIFICATE_UNAVAILABLE:
    "A empresa não tem um certificado A1 ativo. Envie e ative o certificado na página da empresa.",
  CERTIFICATE_CHANGED: "O certificado A1 da empresa foi trocado durante o pedido.",
  CERTIFICATE_TIMEOUT: "O serviço do fisco não respondeu a tempo.",
  CERTIFICATE_NETWORK_ERROR: "Não foi possível falar com o serviço do fisco.",
  CAPTURE_FISCAL_DENIED:
    "A captura de NF-e desta empresa não está ativa, ou o certificado A1 não é do mesmo CNPJ ou venceu. Confira a captura e o certificado na página da empresa.",
  COMPANY_ARCHIVED: "A empresa está arquivada e não registra ciência nova.",
  CAPTURE_FISCAL_HALTED:
    "A Freecorps pausou a comunicação com o fisco para todas as empresas. Tente mais tarde.",
  CAPTURE_TERMS_PENDING:
    "Os termos da captura fiscal mudaram e o prazo para aceitar a nova versão terminou. Aceite os novos termos na captura da empresa.",
  SOURCE_COOLDOWN: "O serviço do fisco pediu para esperar antes de um novo envio.",
  MANIFESTATION_DISABLED: "A Ciência da Operação não está disponível no painel agora.",
  MANIFESTATION_TERMS_REQUIRED:
    "Os termos da Ciência da Operação mudaram. Recarregue a página e leia a versão atual.",
  MANIFESTATION_XML_AVAILABLE:
    "O XML completo desta nota já está nos documentos. A ciência não é mais necessária para obtê-lo.",
  MANIFESTATION_NOT_ELIGIBLE:
    "Só uma nota que a captura de NF-e desta empresa recebeu como resumo aceita a ciência pelo painel.",
  MANIFESTATION_NOT_AUTHORIZED:
    "A nota está cancelada, denegada ou com situação em conflito, e por isso não aceita a ciência.",
  MANIFESTATION_STATUS_PENDING: "A reconstrução da situação da nota ainda não terminou.",
  MANIFESTATION_ATTEMPTS_EXHAUSTED:
    "Os envios deste pedido terminaram sem o fisco registrar a ciência.",
  MANIFESTATION_XML_NOT_RELEASED: "O XML completo só pode ser buscado depois da ciência.",
  MANIFESTATION_DEADLINE_PASSED:
    "O prazo terminou: o fisco registra a ciência em até 10 dias da autorização da nota. A manifestação conclusiva, em regra em até 90 dias da autorização, se faz por outro meio.",
  MANIFESTATION_DEADLINE_UNKNOWN: `O resumo não traz a data de autorização da nota, e sem ela não dá para conferir o prazo. ${SUPPORT}`,
  MANIFESTATION_ORIGINAL_UNAVAILABLE: `O resumo original da nota não pôde ser lido. ${SUPPORT}`,
  INTEGRATION_RECORD:
    "A captura desta empresa é de uma integração. O XML completo chega por ela, numa das próximas consultas.",
  RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
};
const messageOf = (code: string | null) =>
  code && Object.hasOwn(awarenessMessages, code)
    ? awarenessMessages[code]!
    : code && authorityStatusText(code)
      ? `${authorityStatusText(code)}.`
      : `O pedido parou antes de um registro${code ? ` (código ${code})` : ""}.`;

/** Why the event was refused, for the codes a person can act on; the number always shows. */
const rejections: Readonly<Record<string, string>> = {
  "596": "o prazo de 10 dias da autorização da nota terminou",
  "650": "a nota está cancelada ou denegada",
  "655": "a empresa já registrou uma manifestação conclusiva desta nota",
};

/** The duty the event creates (Ajuste SINIEF 07/05); nothing here knows whether it was met. */
const DUTY =
  "Com a ciência, a empresa fica obrigada a registrar uma manifestação conclusiva (Confirmação, Desconhecimento ou Operação não Realizada), em regra em até 90 dias da autorização da nota. O painel não a envia nem sabe se ela já foi feita.";
export type AwarenessStatus = { tone: Tone; label: string; text: string };
/**
 * The server's outcome in the screen's words. `now` only words the times; with the sending switched
 * off (`available`), an operation in the queue will send nothing.
 */
export function awarenessStatus(
  m: Manifestation,
  now: number,
  available: boolean,
): AwarenessStatus {
  const { outcome, operation } = m;
  switch (outcome.state) {
    case "registered":
      return {
        tone: "success",
        label: "Ciência registrada",
        text: `O fisco registrou a Ciência da Operação. ${DUTY}`,
      };
    case "already-registered":
      return {
        tone: "success",
        label: "Ciência já registrada",
        text: `O fisco informou que a Ciência da Operação desta nota já estava registrada (código 573). ${DUTY}`,
      };
    case "rejected":
      return {
        tone: "danger",
        label: "Ciência rejeitada",
        text: `O fisco rejeitou a Ciência da Operação: ${Object.hasOwn(rejections, outcome.code) ? `${rejections[outcome.code]} (código ${outcome.code})` : `código ${outcome.code}`}. Esta nota não aceita novo pedido pelo painel.`,
      };
  }
  const when = (time: number) =>
    time > now ? `a partir de ${formatShortDateTime(time, now)}` : "em instantes";
  if (operation?.live) {
    if (!available)
      return outcome.state === "uncertain"
        ? {
            tone: "warning",
            label: "Resultado incerto",
            text: "O evento pode ter sido registrado, mas ainda não há resposta legível do fisco. O envio está desligado agora, e o resultado não pode ser conferido pelo painel.",
          }
        : {
            tone: "warning",
            label: "Envio desligado",
            text: "O envio foi desligado com este pedido em andamento. Nenhum envio novo começa. Se uma chamada já tinha começado, o resultado dela aparece aqui.",
          };
    if (outcome.state === "uncertain")
      return {
        tone: "warning",
        label: "Conferindo o resultado",
        text: `O evento pode ter sido registrado, mas ainda não há resposta legível do fisco. O mesmo evento é enviado de novo ${when(operation.nextAttemptAt)}. Se o anterior não chegou, o fisco pode registrar a ciência agora; nunca uma segunda.`,
      };
    return operation.nextAttemptAt > now
      ? {
          tone: "neutral",
          label: "Aguardando o fisco",
          text: `${messageOf(operation.code)} O pedido continua sozinho ${when(operation.nextAttemptAt)}.`,
        }
      : {
          tone: "neutral",
          label: "Enviando",
          text: "Pedido em andamento. O resultado aparece aqui quando o fisco responder.",
        };
  }
  if (outcome.state === "uncertain")
    return {
      tone: "warning",
      label: "Resultado incerto",
      text: `O envio pode ter chegado ao fisco, mas não há resposta que diga se a ciência foi registrada.${m.checkAt === null ? "" : " Conferir o resultado pode enviar o mesmo evento de novo. Se o anterior não chegou, o fisco pode registrar a ciência agora; nunca uma segunda."}`,
    };
  return {
    tone: "warning",
    label: "Ciência não registrada",
    text:
      outcome.state === "not-processed"
        ? `O fisco não processou o envio (código ${outcome.code}), e nada foi registrado.`
        : `${messageOf(operation?.code ?? null)} Nada foi registrado.`,
  };
}

type Props = {
  org: UsageOrg;
  scope: CompanyScope;
  documentId: string;
  issuer: string | null;
  /** `dhRecbto` of the summary on screen, the date the deadline counts from; null without one. */
  receivedAt: string | null;
  /** The note is only its summary, the case the panel usually serves: its place waits for it. */
  summary: boolean;
};
const TITLE = "Ciência da Operação";
/** The panel on the note's page. Its failure stays in its place and never takes the note down. */
export function AwarenessPanel(props: Props) {
  const [retried, setRetried] = useState(false);
  return (
    <ErrorBoundary
      resetKey={props.documentId}
      fallback={(_error, reset) => (
        <Card title={TITLE}>
          <Callout
            tone="warning"
            role="alert"
            title="Não foi possível ler a Ciência da Operação desta nota"
            actions={
              <Button
                size="sm"
                onClick={() => {
                  setRetried(true);
                  reset();
                }}
              >
                Tentar novamente
              </Button>
            }
          >
            Sem essa leitura, o painel não sabe dizer se a ciência já foi pedida ou se pode ser
            pedida agora. O resto da nota continua disponível.
          </Callout>
        </Card>
      )}
    >
      <Panel {...props} retried={retried} />
    </ErrorBoundary>
  );
}

function Panel({
  org,
  scope,
  documentId,
  issuer,
  receivedAt,
  summary,
  retried,
}: Props & { retried: boolean }) {
  const args = { ...scope, documentId };
  // Outside the organization's query cache, which would hold a failed answer for a minute and
  // give it back to "Tentar novamente" without asking the server.
  const view = useQuery(api.manifestations.get, args);
  const request = useMutation(api.manifestations.request),
    check = useMutation(api.manifestations.check),
    accept = useMutation(api.manifestations.acceptTerms),
    fetchXml = useMutation(api.manifestations.fetchXml);
  const [asking, setAsking] = useState(false),
    [agreed, setAgreed] = useState(false),
    [busy, setBusy] = useState<"check" | "xml" | null>(null),
    [failure, setFailure] = useState<{ message: ReactNode } | null>(null),
    // The guidance with a link of a plan refusal, which the dialog's own line cannot carry.
    [dialogError, setDialogError] = useState<ReactNode>(null);
  const title = useRef<HTMLHeadingElement>(null),
    intro = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // "Tentar novamente" left with the failure; the title keeps the place.
    if (retried && focusLost()) title.current?.focus();
  }, [retried]);
  const m = view?.manifestation ?? null;
  const waits = m?.checkAt ?? m?.retryAt ?? null;
  const next = m?.operation?.live ? m.operation.nextAttemptAt : null;
  const now = useNow(waits ?? next);
  const deadline = awarenessDeadline(receivedAt),
    pastDeadline = useNow(deadline) >= (deadline ?? Infinity);
  if (!view)
    return summary || retried ? (
      <Card title={TITLE} titleRef={title}>
        <SkeletonBlock label="Carregando a Ciência da Operação…" />
      </Card>
    ) : null;
  // Nothing asked, and nothing to ask for: the full XML is here, or the panel does not offer it.
  // What was asked stays visible with the switch off: the event is real and cannot be undone.
  if (!m && (!view.available || view.refusal === "MANIFESTATION_XML_AVAILABLE")) return null;

  const explain = (error: unknown): ReactNode => {
    const until =
      error instanceof ConvexError && errorCode(error) === "MANIFESTATION_WAIT"
        ? (error.data as { availableAt?: unknown }).availableAt
        : null;
    if (typeof until === "number")
      return `O fisco limita os envios repetidos. Tente de novo a partir de ${formatShortDateTime(until)}.`;
    return usageFailure(
      error,
      org,
      integrationRecordMessage(error) ??
        messageForError(
          error,
          awarenessMessages,
          "Não foi possível falar com o painel. Confira sua conexão e recarregue a página para ver se o pedido foi aceito.",
          "O servidor recusou o pedido. Recarregue a página para ver a situação atual.",
        ),
    );
  };
  async function run(kind: "check" | "xml") {
    setBusy(kind);
    setFailure(null);
    try {
      await (kind === "check" ? check : fetchXml)(args);
      // The button leaves with the new state; the title keeps the place.
      if (focusLost()) title.current?.focus();
    } catch (error) {
      setFailure({ message: explain(error) });
    }
    setBusy(null);
  }
  const accepted = view.terms.accepted;
  const text = archivedManifestTerms[view.terms.version];
  async function confirm() {
    setDialogError(null);
    // The terms may have been open past the deadline: nothing is accepted for a request that stops.
    if (deadline === null || Date.now() >= deadline)
      return messageOf("MANIFESTATION_DEADLINE_PASSED");
    try {
      if (!accepted) await accept({ ...args, terms: view!.terms.version });
      await request(args);
      return "";
    } catch (error) {
      const reason = explain(error);
      if (typeof reason === "string") return reason;
      setDialogError(reason);
      return "O pedido não foi aceito.";
    }
  }
  const status = m ? awarenessStatus(m, now, view.available) : null;
  const protocol = m?.outcome.state === "registered" ? m.outcome : null;
  // Past or unknown, the deadline does not change: asking would only stop the same way. The worker
  // decides, from the original; here the summary's date spares a request that could not leave.
  const stopped = ["MANIFESTATION_DEADLINE_PASSED", "MANIFESTATION_DEADLINE_UNKNOWN"].find(
    (code) => code === m?.operation?.code,
  );
  const due =
    stopped ??
    (deadline === null
      ? "MANIFESTATION_DEADLINE_UNKNOWN"
      : pastDeadline
        ? "MANIFESTATION_DEADLINE_PASSED"
        : null);
  const expired = due !== null;
  // Said once: the status of the last request may already give it. A refusal may pass and the
  // deadline does not, so both show; without a summary on screen, the refusal alone explains.
  const dueText =
    due &&
    (!view.refusal || due === "MANIFESTATION_DEADLINE_PASSED") &&
    !status?.text.includes(messageOf(due))
      ? messageOf(due)
      : null;
  const canAsk =
    !expired && view.canManage && view.available && !view.refusal && (!m || m.retryAt !== null);
  const early = waits !== null && waits > now;
  // The registered event, the uncertain one and a settled one do not depend on the note any more.
  const open = !m || m.retryAt !== null;
  return (
    <Card title={TITLE} titleRef={title}>
      <div className="fiscal-stack">
        {status && m ? (
          <div className="ui-stack" role="status">
            <p>
              <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
            </p>
            <p>{status.text}</p>
          </div>
        ) : (
          <p>
            Esta nota chegou só com o resumo.
            {expired
              ? null
              : " Registre a Ciência da Operação para pedir a liberação do XML completo. O evento vai para o fisco, fica visível ao emitente e não pode ser desfeito."}
          </p>
        )}
        {m ? (
          <DescriptionList
            items={[
              {
                term: "Pedida",
                value: `${formatDateTime(m.requestedAt)}${m.requestedBy ? ` por ${m.requestedBy}` : ""}`,
              },
              ...(protocol?.protocol
                ? [
                    {
                      term: "Protocolo",
                      value: (
                        <span className="gestao-reference">
                          <code>{protocol.protocol}</code>
                          <CopyButton value={protocol.protocol} label="Copiar protocolo" iconOnly />
                        </span>
                      ),
                    },
                  ]
                : []),
              ...(protocol?.registeredAt
                ? [
                    {
                      term: "Registrada pelo fisco",
                      value: `${formatIsoDate(protocol.registeredAt)} às ${protocol.registeredAt.slice(11, 16)}`,
                    },
                  ]
                : []),
            ]}
          />
        ) : null}
        {m ? <Xml state={view.xml} /> : null}
        {scope.environment === "sandbox" ? (
          <p className="ui-help">Simulação local: nada é enviado ao fisco.</p>
        ) : null}
        {m?.checkRefusal ? (
          <Callout tone="info">
            <p>
              {view.available
                ? `O resultado não pode ser conferido agora. ${messageOf(m.checkRefusal)}`
                : "O envio está desligado agora, e o resultado não pode ser conferido pelo painel."}
            </p>
          </Callout>
        ) : null}
        {open && view.refusal ? (
          <Callout tone="info">
            <p>{messageOf(view.refusal)}</p>
          </Callout>
        ) : null}
        {open && dueText ? (
          <Callout tone="info">
            <p>{dueText}</p>
          </Callout>
        ) : null}
        {!view.canManage && open && !view.refusal && !expired ? (
          <p className="ui-help">{MANAGERS}</p>
        ) : null}
        {canAsk || (view.canManage && (m?.checkAt != null || view.xml === "offered")) ? (
          <div className="ui-actions">
            {canAsk ? (
              <Button
                variant="primary"
                disabled={early}
                onClick={() => {
                  setAgreed(false);
                  setDialogError(null);
                  setAsking(true);
                }}
              >
                {m ? "Pedir de novo" : "Dar ciência"}
              </Button>
            ) : null}
            {m?.checkAt != null && view.canManage ? (
              <Button
                variant="primary"
                disabled={early || busy !== null}
                loading={busy === "check"}
                loadingLabel="Pedindo…"
                onClick={() => void run("check")}
              >
                Conferir resultado
              </Button>
            ) : null}
            {view.xml === "offered" && view.canManage ? (
              <Button
                disabled={busy !== null}
                loading={busy === "xml"}
                loadingLabel="Pedindo…"
                onClick={() => void run("xml")}
              >
                Buscar XML completo
              </Button>
            ) : null}
          </div>
        ) : null}
        {early && (m?.checkAt != null || !expired) && view.canManage && view.available ? (
          <p className="ui-help">
            O fisco limita os envios repetidos. Disponível a partir de{" "}
            {formatShortDateTime(waits, now)}.
          </p>
        ) : null}
        <ActionFailure failure={failure}>
          <Callout tone="danger">{failure?.message}</Callout>
        </ActionFailure>
      </div>
      <ConfirmDialog
        open={asking && !expired}
        onOpenChange={setAsking}
        title="Registrar a Ciência da Operação?"
        description={`O evento é assinado com o certificado da empresa e enviado ao fisco${issuer ? `, na nota de ${issuer}` : ""}.`}
        confirmLabel="Registrar ciência"
        busyLabel="Pedindo…"
        tone="primary"
        wide={!accepted}
        settleMs={350}
        confirmDisabled={!accepted && (!agreed || text === undefined)}
        onConfirm={confirm}
        // The terms are longer than the screen: the reading starts at the top, not at the buttons.
        initialFocus={accepted ? undefined : () => intro.current}
        returnFocusTo={() => title.current}
      >
        {/* The terms say all the effects; once accepted, the request repeats the ones that bind. */}
        <div className="ui-stack" ref={intro} tabIndex={-1}>
          {accepted ? (
            <>
              <div className="capture-terms">
                <ul>
                  <li>O evento não pode ser desfeito e fica visível ao emitente.</li>
                  <li>A ciência não confirma nem recusa a operação.</li>
                  <li>
                    Depois dela, a empresa fica obrigada a registrar uma manifestação conclusiva, em
                    regra em até 90 dias da autorização da nota. A Freecorps não a envia nem
                    controla o prazo.
                  </li>
                  <li>O fisco aceita a ciência em até 10 dias da autorização da nota.</li>
                </ul>
              </div>
              <p className="ui-help">
                Termos de {manifestTermsDate(view.terms.version)} aceitos
                {accepted.acceptedBy ? ` por ${accepted.acceptedBy}` : ""} em{" "}
                {formatDateTime(accepted.acceptedAt)}.{" "}
                <ManifestTermsLink version={view.terms.version}>Ler os termos</ManifestTermsLink>
              </p>
            </>
          ) : text === undefined ? (
            <Callout tone="warning">
              Esta página não tem o texto da versão atual dos termos. Recarregue a página para ler
              os termos antes de pedir.
            </Callout>
          ) : (
            <>
              <TermsText text={text} />
              <Checkbox
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
                label="Li e aceito os termos da Ciência da Operação"
              />
            </>
          )}
          {dialogError}
        </div>
      </ConfirmDialog>
    </Card>
  );
}

/** What happened to the full XML, apart from the event: the awareness holds even without it. */
function Xml({ state }: { state: Awareness["xml"] }) {
  const text = {
    available: "O XML completo já está nesta nota.",
    searching: "Buscando o XML completo pela chave. Ele substitui o resumo quando chegar.",
    offered:
      "O XML completo ainda não chegou. O fisco pode demorar para liberá-lo; a captura também o recebe se ele vier numa consulta seguinte.",
    integration: awarenessMessages.INTEGRATION_RECORD,
    withheld:
      "O XML completo não chegou e não pode ser buscado agora: a empresa está arquivada ou a captura de NF-e dela não está ativa.",
    none: null,
  }[state];
  return text ? <p className="ui-help">{text}</p> : null;
}
