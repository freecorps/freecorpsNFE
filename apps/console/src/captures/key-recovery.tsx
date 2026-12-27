import { errorCode, messageForError } from "../lib/errors";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { useOperation } from "../operations/use-operation";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import {
  captureFailureText,
  captureMessage,
  knownCaptureCode,
} from "../../../../platform/convex/lib/captureMessages";
import { integrationRecordMessage } from "../companies/company-context";
import {
  UsageErrorNotice,
  UsageGuidance,
  isUsageCode,
  type UsageOrg,
} from "../billing/usage-errors";
import { usageMessages } from "../billing/usage-messages";
import { checkKeyInput } from "../lib/access-key-input";
import { ErrorBoundary } from "../lib/route-errors";
import { ActionFailure, CopyButton, useNow } from "../lib/product-components";
import { formatShortDateTime, groupKey } from "../lib/format";
import { scopeSearch } from "../lib/page-queries";
import {
  Button,
  Callout,
  FormField,
  Input,
  SkeletonBlock,
  StatusBadge,
  controlProps,
  type Tone,
} from "../ui";

/**
 * Recovery of one NF-e by its access key (#549), in the capture tab: the console's side of the
 * platform's `connections.recover` (#548, `captures.recoverKey`). The request leaves only with a
 * key that passes the same check as the server's; what the screen shows afterwards is the
 * operation as the server keeps it (`operations.get`), never a guess. The operation followed goes
 * in the address (`?recuperacao=`), with its environment, so a reload or a shared link shows the
 * same recovery, in the capture of the environment it belongs to.
 */

type Environment = "sandbox" | "production";
export type Scope = {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  environment: Environment;
};
/** The recovery followed on the page: its operation and the environment it was asked in. */
export type Followed = { environment: Environment; operationId: Id<"operations"> };
/** `?recuperacao=` as written in the address: `<environment>:<operation id>`. */
export const followedSearch = (followed: Followed) =>
  `${followed.environment}:${followed.operationId}`;
/**
 * The address's value read back, or `null` for anything else. The id is opaque: the server says
 * whether it exists and whether this person reads it.
 */
export function parseFollowed(value: unknown): Followed | null {
  if (typeof value !== "string") return null;
  const match = /^(sandbox|production):([A-Za-z0-9]{1,64})$/.exec(value);
  if (!match) return null;
  return { environment: match[1] as Environment, operationId: match[2] as Id<"operations"> };
}

type Operation = NonNullable<FunctionReturnType<typeof api.operations.get>>;
/** `operation.result` of a finished recovery (CAPTURE.md, "Desfechos"). */
type Result = {
  accessKey: string | null;
  outcome: string;
  status: string | null;
  documentId: string | null;
};
function readResult(result: string | null): Result | null {
  if (!result) return null;
  try {
    const value: unknown = JSON.parse(result);
    if (!value || typeof value !== "object") return null;
    const fields = value as Record<string, unknown>;
    if (typeof fields.outcome !== "string") return null;
    const text = (field: unknown) => (typeof field === "string" ? field : null);
    return {
      accessKey: text(fields.accessKey),
      outcome: fields.outcome,
      status: text(fields.status),
      documentId: text(fields.documentId),
    };
  } catch {
    return null;
  }
}

/** Where the outcome points: the document the server named, or the documents with the key. */
export type RecoveryLink = { document: string } | { key: string };
export type RecoveryStatus = {
  tone: Tone;
  label: string;
  text: string;
  /** A quota or plan stop: the guidance for the person's role replaces the text. */
  usage?: string;
  link?: RecoveryLink & { label: string };
  /** The key the server answered for, once it finished. */
  accessKey?: string;
  /** Whether the operation may still change by itself. */
  pending: boolean;
};

/** "a Receita" in Produção, "a fonte de teste" in the Sandbox (the capture's own words). */
const source = (production: boolean) =>
  production
    ? { of: "a Receita", Of: "A Receita", from: "da Receita" }
    : { of: "a fonte de teste", Of: "A fonte de teste", from: "da fonte de teste" };
const AGAIN = "Quando a causa for resolvida, peça a recuperação de novo.";
const SUPPORT = "Fale com o suporte da Freecorps e informe o id da operação.";

/**
 * The operation in the screen's words (#549): sending, waiting for the source's window or the
 * plan, the outcome the source gave, or why it stopped. `now` only words the times.
 */
export function recoveryStatus(op: Operation, production: boolean, now: number): RecoveryStatus {
  const s = source(production);
  const at = (time: number | null) =>
    time && time > now ? `a partir de ${formatShortDateTime(time, now)}` : "em instantes";
  if (op.state === "queued" || op.state === "running")
    return {
      tone: "neutral",
      label: "Enviando",
      text: production
        ? "Consulta à Receita pela chave em andamento. O resultado aparece aqui quando a Receita responder."
        : "Recuperação em andamento. O resultado aparece aqui.",
      pending: true,
    };
  if (op.state === "retry_wait" || op.state === "reconciling") {
    // A query may have reached the source: it is checked before another one leaves.
    if (op.uncertain)
      return {
        tone: "warning",
        label: "Conferindo a resposta",
        text: `A consulta pode ter saído, e a resposta ${s.from} não chegou. A plataforma repete a mesma consulta ${at(op.nextAttemptAt)}, sem cobrar de novo. Nada a fazer.`,
        pending: true,
      };
    return {
      tone: "neutral",
      label: "Aguardando janela ou cota",
      text:
        op.code === "SOURCE_COOLDOWN" || !op.code
          ? `A consulta espera a vez: ${s.of} aceita poucas consultas por hora deste CNPJ, somando a captura e as recuperações pela chave, e a captura respeita também os próprios limites. Ela sai sozinha ${at(op.nextAttemptAt)}.`
          : `${knownCaptureCode(op.code, production) ? `${captureMessage(op.code, production)!.reason} ` : ""}A consulta sai sozinha ${at(op.nextAttemptAt)}.`,
      pending: true,
    };
  }
  if (op.state === "paused" || op.state === "failed") return stopped(op, production);
  const result = readResult(op.result);
  const accessKey = result?.accessKey ?? undefined;
  const byKey = (label: string) =>
    accessKey ? { link: { key: accessKey, label }, accessKey } : { accessKey };
  switch (result?.outcome) {
    case "document":
      return {
        tone: "success",
        label: "Documento recebido",
        text: `${s.Of} entregou a NF-e completa. Ela aparece em Documentos assim que o processamento terminar.`,
        ...byKey("Ver a NF-e em Documentos"),
        pending: false,
      };
    case "summary":
      return {
        tone: "info",
        label: "Só o resumo",
        text: `${s.Of} entregou só o resumo da nota, sem os itens. O XML completo depende da Ciência da Operação da empresa; a página da nota em Documentos mostra se dá para registrá-la pelo painel.`,
        ...byKey("Ver o resumo em Documentos"),
        pending: false,
      };
    case "events":
      return {
        tone: "info",
        label: "Só eventos",
        text: `${s.Of} devolveu só eventos desta nota, sem a NF-e nem o resumo.`,
        // The note itself may not be in Documentos: no link to a list that can be empty.
        accessKey,
        pending: false,
      };
    case "already_captured":
      return {
        tone: "success",
        label: "Já estava guardada",
        text: "A NF-e completa desta chave já estava nos documentos da empresa. Nenhuma consulta saiu e nada foi cobrado.",
        ...(result.documentId
          ? { link: { document: result.documentId, label: "Abrir a NF-e" }, accessKey }
          : byKey("Ver a NF-e em Documentos")),
        pending: false,
      };
    case "not_found":
      return {
        tone: "warning",
        label: "Sem vínculo ou indisponível",
        text: `${s.Of} não tem documento desta chave para o CNPJ da empresa (código 137). Confira se a nota foi emitida para esta empresa.`,
        accessKey,
        pending: false,
      };
    case "blocked":
      return {
        tone: "danger",
        label: production ? "Bloqueada pela Receita (656)" : "Bloqueada pela fonte (656)",
        text: `${s.Of} bloqueou por cerca de uma hora as consultas deste CNPJ, por excesso de consultas de todos os sistemas que consultam a empresa. A captura e novas recuperações esperam essa hora.`,
        accessKey,
        pending: false,
      };
    case "unavailable":
      return {
        tone: "warning",
        label: "Indisponível",
        text: `${s.Of} recusou a consulta${result.status ? ` (código ${result.status})` : ""}. Tente novamente mais tarde; se a recusa se repetir, fale com o suporte da Freecorps e informe o id da operação.`,
        accessKey,
        pending: false,
      };
    default:
      return {
        tone: "neutral",
        label: "Concluída",
        text: "A recuperação terminou.",
        accessKey,
        pending: false,
      };
  }
}
/** A recovery that stopped before an answer: paused (it waits for a person) or failed. */
function stopped(op: Operation, production: boolean): RecoveryStatus {
  const code = op.code ?? "";
  const base = {
    tone: (op.state === "failed" ? "danger" : "warning") as Tone,
    label: op.state === "failed" ? "Não concluída" : "Parada",
    pending: false,
  };
  if (isUsageCode(code))
    return { ...base, text: `${usageMessages[code] ?? ""} ${AGAIN}`.trim(), usage: code };
  if (code === "FISCAL_TRANSPORT_DISABLED" && !production)
    return {
      ...base,
      tone: "info",
      label: "Sem consulta no Sandbox",
      text: "O Sandbox não consulta a Receita: a recuperação pela chave consulta a Receita só em Produção, na empresa com a captura de NF-e ativada. Para testar com uma nota, use Importar XML.",
    };
  if (code === "SOURCE_KEY_MISMATCH")
    return {
      ...base,
      text: `${source(production).Of} devolveu um documento de outra chave, e nada virou documento. ${SUPPORT}`,
    };
  if (code && knownCaptureCode(code, production)) {
    const message = captureMessage(code, production)!;
    return {
      ...base,
      text: `${message.reason} ${message.action === "support" ? SUPPORT : AGAIN}`,
    };
  }
  return {
    ...base,
    text: `A recuperação parou antes de uma resposta${op.code ? ` (código ${op.code})` : ""}. ${SUPPORT}`,
  };
}

/** Refusal of the request itself, before any operation. */
function requestFailure(error: unknown, production: boolean): string {
  const code = errorCode(error);
  if (code === "ACCESS_DENIED" || code === "SCOPE_DENIED")
    return "Somente Operador, Administrador ou Proprietário recupera uma NF-e pela chave. Nada foi enviado.";
  if (code === "INVALID_REQUEST")
    return "Confira a chave de acesso: 44 dígitos, com dígito verificador válido. Nada foi enviado.";
  if (code === "NOT_FOUND")
    return "A captura desta empresa não foi encontrada neste ambiente. Recarregue a página; nada foi enviado.";
  if (code === "CAPTURE_PLAN_REQUIRED" || code === "PLAN_REQUIRED")
    return "O plano da organização não inclui a captura neste ambiente. Nada foi enviado.";
  return (
    integrationRecordMessage(error) ??
    captureFailureText(code, production) ??
    messageForError(
      error,
      {},
      "Não foi possível pedir a recuperação. Confira sua conexão e tente novamente: a mesma chave reaproveita o pedido, sem duplicar.",
      "O servidor recusou a recuperação. Recarregue a página e tente novamente; nada foi enviado.",
    )
  );
}

/**
 * The form and the followed recovery. `writable` people (Operador, Administrador, Proprietário)
 * get the form; anyone who opens an address with a recovery reads its state, since the server
 * decides who reads it.
 */
export function KeyRecovery({
  scope,
  org,
  writable,
  notes = false,
  followed,
  onFollow,
}: {
  scope: Scope;
  org: UsageOrg;
  writable: boolean;
  /** The plan counts new notes, not queries (`countsNotes`), as in the capture's history. */
  notes?: boolean;
  /** The operation followed in this environment, from the address. */
  followed: Id<"operations"> | null;
  onFollow: (operationId: Id<"operations"> | null) => void;
}) {
  const production = scope.environment === "production";
  const id = useId();
  const recover = useMutation(api.captures.recoverKey);
  const [value, setValue] = useState(""),
    [fieldError, setFieldError] = useState<string | undefined>(),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState<unknown>(null);
  /**
   * The idempotency key of each access key whose request was not accepted yet: sending it again
   * reuses the key, even after asking another note, so a lost answer never becomes a second query.
   */
  const pending = useRef(new Map<string, string>());
  async function submit() {
    setFailure(null);
    const checked = checkKeyInput(value);
    if (!checked.ok) {
      setFieldError(checked.message);
      document.getElementById(id)?.focus();
      return;
    }
    setFieldError(undefined);
    const key = pending.current.get(checked.key) ?? globalThis.crypto.randomUUID();
    pending.current.set(checked.key, key);
    setBusy(true);
    try {
      const { operationId } = await recover({ ...scope, accessKey: checked.key, key });
      if (!mounted.current) return;
      pending.current.delete(checked.key);
      setValue("");
      onFollow(operationId);
      // The button waited disabled and lost the focus; the state is said by the live region.
      document.getElementById(id)?.focus();
    } catch (error) {
      if (!mounted.current) return;
      const code = error instanceof ConvexError ? String(error.data?.code) : "";
      if (code === "INVALID_REQUEST") {
        pending.current.delete(checked.key);
        setFieldError("A chave não passou na conferência do servidor. Confira-a no DANFE.");
        document.getElementById(id)?.focus();
      } else setFailure(error);
    } finally {
      setBusy(false);
    }
  }
  // A request answered after the person left the tab does not bring them back to it.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** "Fechar" leaves with the notice: the focus goes to the key field, when there is one. */
  const root = useRef<HTMLDivElement>(null);
  const close = () => {
    // Without the field (Leitura, an integration's capture) the group leaves too: the focus goes
    // to the capture's situation, which stays.
    const target =
      document.getElementById(id) ??
      root.current
        ?.closest(".capture-groups")
        ?.parentElement?.querySelector<HTMLElement>(".capture-situation__line") ??
      null;
    onFollow(null);
    target?.focus();
  };
  if (!writable && !followed) return null;
  return (
    <div ref={root} className="ui-stack">
      {writable ? (
        <>
          <p className="ui-help">
            {production
              ? "Pede à Receita uma NF-e destinada à empresa que a captura ainda não trouxe, ou que chegou só como resumo. Cada consulta conta no limite da Receita para o CNPJ, junto com a captura"
              : "Pede uma NF-e destinada à empresa pela chave. O Sandbox não consulta a Receita: aqui, a recuperação termina sem consulta e sem cobrança. A recuperação de verdade fica em Produção."}
            {!production
              ? null
              : notes
                ? ", e cada nota nova recebida conta no limite de notas do plano."
                : " e no limite de consultas do plano."}
          </p>
          <form
            className="ui-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <FormField
              id={id}
              label="Chave de acesso da NF-e"
              help="As 44 posições impressas no DANFE. Espaços e pontos podem ficar: são retirados antes do envio."
              error={fieldError}
            >
              <Input
                {...controlProps(id, fieldError, true)}
                value={value}
                // The answer clears the field or explains the key in it: it stays the one sent.
                readOnly={busy}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setValue(event.target.value);
                  setFieldError(undefined);
                  setFailure(null);
                }}
              />
            </FormField>
            <div className="ui-actions">
              <Button type="submit" loading={busy} loadingLabel="Enviando…">
                Recuperar NF-e
              </Button>
            </div>
          </form>
          <ActionFailure failure={failure}>
            {failure ? (
              <UsageErrorNotice
                error={failure}
                org={org}
                fallback={requestFailure(failure, production)}
                announce={false}
              />
            ) : null}
          </ActionFailure>
        </>
      ) : null}
      {followed ? (
        <ErrorBoundary
          resetKey={followed}
          fallback={
            <Callout
              tone="warning"
              title="Não foi possível ler esta recuperação"
              actions={
                <Button size="sm" variant="ghost" onClick={close}>
                  Fechar
                </Button>
              }
            >
              O endereço aponta para uma recuperação que não existe ou que você não acessa.
            </Callout>
          }
        >
          <Followed operationId={followed} scope={scope} org={org} onClose={close} />
        </ErrorBoundary>
      ) : writable ? (
        <p className="ui-help">Nenhuma recuperação em acompanhamento.</p>
      ) : null}
    </div>
  );
}

/** The followed operation, live from the server. */
function Followed({
  operationId,
  scope,
  org,
  onClose,
}: {
  operationId: Id<"operations">;
  scope: Scope;
  org: UsageOrg;
  onClose: () => void;
}) {
  const operation = useOperation(operationId);
  const now = useNow(operation?.nextAttemptAt ?? null);
  const production = scope.environment === "production";
  const status = operation === undefined ? null : recoveryStatus(operation, production, now);
  // Mounted before the first answer, so screen readers say the first state and each change.
  const said = (
    <p role="status" className="ui-visually-hidden">
      {status ? `Recuperação pela chave: ${status.label}. ${status.text}` : ""}
    </p>
  );
  if (operation === undefined || !status)
    return (
      <div className="ui-stack">
        {said}
        <SkeletonBlock label="Carregando a recuperação…" />
      </div>
    );
  const search = scopeSearch(scope);
  const link: ReactNode = status.link ? (
    <Link
      className="ui-link ui-link--action"
      to="/app/$organizationSlug/documents"
      params={{ organizationSlug: org.slug }}
      search={
        "document" in status.link
          ? { ...search, document: status.link.document }
          : { ...search, key: status.link.key }
      }
    >
      {status.link.label}
    </Link>
  ) : null;
  return (
    <div className="ui-stack">
      {said}
      <Callout
        tone={status.tone === "neutral" ? "info" : status.tone}
        actions={
          status.pending ? null : (
            <Button size="sm" variant="ghost" onClick={onClose}>
              Fechar
            </Button>
          )
        }
      >
        <p className="capture-situation__line">
          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
          {status.accessKey ? <span className="ui-mono">{groupKey(status.accessKey)}</span> : null}
        </p>
        {status.usage ? (
          <>
            <p>
              <UsageGuidance code={status.usage} org={org} />
            </p>
            <p>{AGAIN}</p>
          </>
        ) : (
          <p>{status.text}</p>
        )}
        {link ? <p>{link}</p> : null}
        <p className="ui-help">
          Operação <code>{operation.id}</code>{" "}
          <CopyButton value={operation.id} label="Copiar id da operação" iconOnly />
        </p>
      </Callout>
    </div>
  );
}
