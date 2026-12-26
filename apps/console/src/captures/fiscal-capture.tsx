import { errorCode, messageForError } from "../lib/errors";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { api } from "../../../../platform/convex/_generated/api";
import { ActionFailure, useNow } from "../lib/product-components";
import { ReleaseCut } from "../lib/release-cut";
import { TermsLink, TermsText, archivedTerms, termsDate } from "../terms/capture-terms";
import { formatBrasiliaDate, formatDateTime } from "../lib/format";
import { releaseFailureText } from "../../../../platform/convex/lib/captureMessages";
import {
  Button,
  Callout,
  Checkbox,
  ConfirmDialog,
  CopyButton,
  DescriptionList,
  DisabledReason,
  Disclosure,
  FormField,
  Select,
} from "../ui";
import { errorText, useFieldErrors } from "../ui/form";
import { useRecentLogin } from "../session/recent-login";

export type ReleaseStatus = FunctionReturnType<typeof api.captureRelease.status>;
/** Sem texto da captura para o código, sessão e plano vêm da tabela comum. */
export const releaseError = (e: unknown, service?: "nfse-distribution") => {
  const text = releaseFailureText(errorCode(e), service);
  return text !== releaseFailureText("")
    ? text
    : messageForError(
        e,
        {},
        "Não foi possível concluir a ação. Confira sua conexão e tente novamente.",
        text,
      );
};
export const intervals = [1, 2, 4, 6, 12, 24];
export const hoursLabel = (hours: number) => (hours === 1 ? "1 hora" : `${hours} horas`);
/** What the minimum interval means, in the words of the issue (#432). */
export const intervalMeaning = (hours: number) =>
  `Consulta automática no máximo a cada ${hours} h quando não há documentos pendentes.`;

/**
 * Termos que o Proprietário ou Administrador aceita para ligar a captura de NF-e (ADR 0007, emenda
 * de 22/10/2026), na versão que o servidor pede. O texto vem do arquivo da versão
 * (`capture-terms.tsx`); um console sem o texto dessa versão, como uma aba aberta antes de uma
 * versão nova, não deixa aceitar o que não mostra.
 */
export function FiscalCaptureTerms({ version }: { version: string }) {
  const text = archivedTerms[version];
  if (text === undefined)
    return (
      <Callout tone="warning">
        Esta página não tem o texto da versão {version} dos termos. Recarregue a página para ler os
        termos antes de ativar.
      </Callout>
    );
  return (
    <div className="ui-stack">
      <TermsText text={text} />
      <p className="ui-help">Termos da captura fiscal de {termsDate(version)}.</p>
    </div>
  );
}

/** Why a button that needs the terms waits, when this page does not have their text. */
export const TermsMissing = ({ id }: { id: string }) => (
  <DisabledReason id={id}>
    Recarregue a página para ler os termos: sem o texto, não dá para aceitar.
  </DisabledReason>
);

/**
 * The company's release of the fiscal capture, at the top of the Produção card (#432). Off, the
 * form that turns it on; on, one summary line ("Captura de NF-e ativa · intervalo mínimo 1 h"),
 * with the interval editable in place and "Desativar". Turning it on does not start the capture:
 * the panel below asks for that last step (`onEnabled`).
 */
export function FiscalCapture({
  organizationId,
  companyId,
  status,
  onEnabled,
  title,
  hasStream = false,
  archived = false,
  onEditingChange,
}: {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  status: ReleaseStatus;
  /** A production capture to read below: turning it on again is then a collapsed block. */
  hasStream?: boolean;
  /** Archived company (#1040): the capture is turned off here, never on. */
  archived?: boolean;
  /** The release went through: the panel below takes the focus to "Iniciar captura de NF-e". */
  onEnabled: () => void;
  /** The card's title, where the focus goes once "Desativar" left with the release. */
  title: RefObject<HTMLHeadingElement | null>;
  /** The interval editor opened or closed: while open, "Salvar intervalo" is the main button. */
  onEditingChange?: (editing: boolean) => void;
}) {
  const enable = useMutation(api.captureRelease.enable),
    disable = useMutation(api.captureRelease.disable);
  const { guard, dialog } = useRecentLogin();
  const [accepted, setAccepted] = useState(false),
    [interval, setInterval] = useState(1),
    [busy, setBusy] = useState(false),
    // A new object per refusal: the same message twice still takes the focus again.
    [failure, setFailure] = useState<{ message: string } | null>(null),
    [disabling, setDisabling] = useState(false);
  const fields = useFieldErrors(busy);
  // The release can end while the dialog is open, by this withdrawal or by someone else's: left
  // open, the dialog would come back by itself when the company turns it on again.
  if (disabling && !status.releaseRecorded) setDisabling(false);
  const released = status.state === "released";
  const ready = status.requirements.declared && status.requirements.certificate;
  const termsShown = archivedTerms[status.terms] !== undefined;
  // Terms that change while the box is ticked must be accepted again.
  const [acceptedTerms, setAcceptedTerms] = useState(status.terms);
  if (acceptedTerms !== status.terms) {
    setAcceptedTerms(status.terms);
    setAccepted(false);
  }
  async function activate() {
    setBusy(true);
    setFailure(null);
    try {
      await guard(() =>
        enable({ organizationId, companyId, minIntervalHours: interval, terms: status.terms }),
      );
      setAccepted(false);
      onEnabled();
    } catch (e) {
      const message = fields.place(
        errorCode(e) === "CAPTURE_RELEASE_TERMS_REQUIRED" ? "fiscal-capture-terms" : undefined,
        releaseError(e),
      );
      if (message) setFailure({ message });
    } finally {
      setBusy(false);
    }
  }
  /** The dialog waits for the server and keeps a refusal inside it. */
  async function deactivate() {
    try {
      await disable({ organizationId, companyId });
      return "";
    } catch (e) {
      return releaseError(e);
    }
  }
  // One notice, in one tone: what happened, what stays and what to do (#424). The capture below
  // does not repeat it.
  if (status.blocked)
    return (
      <Callout tone="warning" title="Captura de NF-e suspensa pela Freecorps">
        Nenhuma consulta nova é feita à Receita. {KEPT} Para reativar, fale com o suporte.
      </Callout>
    );
  if (!status.available && status.state === "none")
    return <ReleaseLine label="Captura de NF-e indisponível neste ambiente" />;
  const confirmation = (
    <ConfirmDialog
      open={disabling}
      onOpenChange={setDisabling}
      title="Desativar a captura de NF-e?"
      description={
        status.available
          ? `As consultas à Receita param. ${KEPT}`
          : `A captura não volta quando a interrupção terminar. ${KEPT}`
      }
      confirmLabel="Desativar captura de NF-e"
      busyLabel="Desativando…"
      settleMs={350}
      onConfirm={deactivate}
      // The button leaves with the release; the card's title keeps the place.
      returnFocusTo={() => title.current}
    />
  );
  if (!status.available)
    return (
      <ReleaseCut
        subject="captura de NF-e"
        effect={`A Freecorps interrompeu a captura de NF-e de todas as empresas: nenhuma consulta nova é feita à Receita. ${KEPT}`}
        recorded={status.releaseRecorded}
        canManage={status.canManage}
        onDisable={() => setDisabling(true)}
      >
        {status.releaseRecorded ? confirmation : null}
      </ReleaseCut>
    );
  if (released)
    return (
      <ReleasedLine
        organizationId={organizationId}
        companyId={companyId}
        hours={status.minIntervalHours}
        acceptedTerms={status.acceptedTerms}
        canManage={status.canManage}
        onDisable={() => setDisabling(true)}
        onEditingChange={onEditingChange}
      >
        {status.termsUpdate && !archived ? (
          <TermsUpdate
            organizationId={organizationId}
            companyId={companyId}
            update={status.termsUpdate}
            canManage={status.canManage}
          />
        ) : null}
        {confirmation}
      </ReleasedLine>
    );
  const off =
    status.state === "withdrawn" ? (
      <ReleaseLine label="Captura de NF-e desativada" note={KEPT} />
    ) : null;
  if (archived)
    return (
      off ?? (
        <ReleaseLine
          label="Captura de NF-e não ativada"
          note="Uma empresa arquivada não ativa a captura de NF-e."
        />
      )
    );
  if (!status.canManage)
    return (
      <div className="ui-stack">
        {off}
        <p className="ui-help">
          Somente Proprietário ou Administrador ativa ou desativa a captura de NF-e.
        </p>
      </div>
    );
  if (!ready)
    return (
      <div className="ui-stack">
        {off}
        <Callout tone="info">
          {status.requirements.declared
            ? "Envie e ative o certificado A1 da própria empresa, com o mesmo CNPJ, para ativar a captura de NF-e."
            : "Empresas de demonstração não usam a captura de NF-e."}
        </Callout>
      </div>
    );
  const form = (
    <>
      {dialog}
      <form
        className="ui-form"
        onSubmit={(e) => {
          e.preventDefault();
          // Nothing is asked of the server without the terms on screen and their acceptance.
          if (!termsShown) return;
          const missing = "Marque o aceite dos termos para ativar a captura de NF-e.";
          if (fields.refuse(accepted ? {} : { "fiscal-capture-terms": missing })) return;
          void activate();
        }}
        {...fields.props}
      >
        <FiscalCaptureTerms version={status.terms} />
        <FormField
          id="fiscal-capture-interval"
          label="Intervalo mínimo entre consultas"
          help={`${intervalMeaning(interval)} Aumente se outros sistemas consultam o mesmo CNPJ. Dá para mudar depois, sem desativar.`}
        >
          <Select
            id="fiscal-capture-interval"
            value={interval}
            onChange={(e) => setInterval(Number(e.target.value))}
            aria-describedby="fiscal-capture-interval-help"
          >
            {intervals.map((hours) => (
              <option key={hours} value={hours}>
                {hoursLabel(hours)}
              </option>
            ))}
          </Select>
        </FormField>
        <div className="ui-field">
          <Checkbox
            {...fields.control("fiscal-capture-terms")}
            checked={accepted && termsShown}
            disabled={!termsShown}
            onChange={(e) => setAccepted(e.target.checked)}
            label="Li e aceito os termos da captura fiscal"
          />
          {errorText("fiscal-capture-terms", fields.errors["fiscal-capture-terms"])}
        </div>
        <Callout tone="warning">
          Ao ativar, chaves de API de produção desta empresa criadas antes são revogadas; emita
          chaves novas depois.
        </Callout>
        <div>
          <Button
            type="submit"
            variant="primary"
            disabled={!termsShown}
            aria-describedby={termsShown ? undefined : "fiscal-capture-blocker"}
            loading={busy}
            loadingLabel="Ativando…"
          >
            Ativar captura de NF-e
          </Button>
          {termsShown ? null : <TermsMissing id="fiscal-capture-blocker" />}
        </div>
        <ActionFailure failure={failure}>
          <Callout tone="danger">{failure?.message}</Callout>
        </ActionFailure>
      </form>
    </>
  );
  // Turned off with a capture to read below: turning it on again is the rarer path, collapsed.
  return off ? (
    <div className="ui-stack">
      {off}
      {hasStream ? (
        <Disclosure summary="Ativar de novo a captura de NF-e">{form}</Disclosure>
      ) : (
        form
      )}
    </div>
  ) : (
    form
  );
}

/**
 * "Termos de 22/10/2026 aceitos por Ana em 22/10/2026 14:03 · Ler os termos". The version's slug
 * stays on the terms page; the name comes only to the roles that see the members.
 */
function AcceptedTerms({
  version,
  acceptedAt,
  acceptedBy,
}: NonNullable<ReleaseStatus["acceptedTerms"]>) {
  const date = termsDate(version);
  return (
    <p className="ui-help">
      {date ? `Termos de ${date}` : "Termos"} aceitos
      {acceptedBy ? ` por ${acceptedBy}` : ""} em {formatDateTime(acceptedAt)}.{" "}
      <TermsLink version={version}>Ler os termos</TermsLink>
    </p>
  );
}

/**
 * New terms for a release that holds (#428): until the deadline the capture goes on; past it, the
 * queries wait for the acceptance. Owners and admins read the new text and accept it here; the
 * release, its interval and its keys stay.
 */
function TermsUpdate({
  organizationId,
  companyId,
  update,
  canManage,
}: {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  update: NonNullable<ReleaseStatus["termsUpdate"]>;
  canManage: boolean;
}) {
  const accept = useMutation(api.captureRelease.acceptTerms);
  const [accepted, setAccepted] = useState(false),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState<{ message: string } | null>(null);
  const fields = useFieldErrors(busy);
  const termsShown = archivedTerms[update.version] !== undefined;
  // As in the activation: a newer version must be accepted again.
  const [acceptedTerms, setAcceptedTerms] = useState(update.version);
  if (acceptedTerms !== update.version) {
    setAcceptedTerms(update.version);
    setAccepted(false);
  }
  // The deadline is the midnight in Brasília that ends its last day, whatever the reader's zone.
  const deadline = formatBrasiliaDate(update.deadline - 1);
  // The server returns the deadline, not whether it passed: its query never reads the clock.
  const expired = useNow(update.deadline) >= update.deadline;
  async function submit() {
    setBusy(true);
    setFailure(null);
    try {
      await accept({ organizationId, companyId, terms: update.version });
    } catch (e) {
      const message = fields.place(
        errorCode(e) === "CAPTURE_RELEASE_TERMS_REQUIRED" ? "fiscal-capture-new-terms" : undefined,
        releaseError(e),
      );
      if (message) setFailure({ message });
    } finally {
      setBusy(false);
    }
  }
  const notice = expired ? (
    <Callout tone="warning" title="Consultas à Receita pausadas até o aceite dos novos termos">
      O prazo para aceitar os termos da captura fiscal de {termsDate(update.version)} terminou em{" "}
      {deadline}. A captura continua ativa e volta a consultar em até uma hora depois do aceite.{" "}
      {KEPT}
    </Callout>
  ) : (
    <Callout tone="info" title="Novos termos da captura fiscal">
      Os termos da captura fiscal mudaram. Aceite a versão de {termsDate(update.version)} até{" "}
      {deadline}; depois disso, as consultas à Receita ficam pausadas até o aceite.
    </Callout>
  );
  if (!canManage)
    return (
      <div className="ui-stack">
        {notice}
        <p className="ui-help">Somente Proprietário ou Administrador aceita os novos termos.</p>
      </div>
    );
  return (
    <div className="ui-stack">
      {notice}
      <Disclosure summary="Ler e aceitar os novos termos">
        <form
          className="ui-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!termsShown) return;
            const missing = "Marque o aceite para continuar com os novos termos.";
            if (fields.refuse(accepted ? {} : { "fiscal-capture-new-terms": missing })) return;
            void submit();
          }}
          {...fields.props}
        >
          <FiscalCaptureTerms version={update.version} />
          <div className="ui-field">
            <Checkbox
              {...fields.control("fiscal-capture-new-terms")}
              checked={accepted && termsShown}
              disabled={!termsShown}
              onChange={(e) => setAccepted(e.target.checked)}
              label="Li e aceito os novos termos da captura fiscal"
            />
            {errorText("fiscal-capture-new-terms", fields.errors["fiscal-capture-new-terms"])}
          </div>
          <div>
            <Button
              type="submit"
              variant="primary"
              disabled={!termsShown}
              aria-describedby={termsShown ? undefined : "fiscal-capture-new-terms-blocker"}
              loading={busy}
              loadingLabel="Aceitando…"
            >
              Aceitar os novos termos
            </Button>
            {termsShown ? null : <TermsMissing id="fiscal-capture-new-terms-blocker" />}
          </div>
          <ActionFailure failure={failure}>
            <Callout tone="danger">{failure?.message}</Callout>
          </ActionFailure>
        </form>
      </Disclosure>
    </div>
  );
}

/** The release in one line, when there is nothing to change here. */
/**
 * What stays once the fiscal capture is off, said only here: the capture below shows its badge
 * and data, without its own notice (#424). The screen's word is "recebidos".
 */
export const KEPT = "Os documentos já recebidos continuam em Documentos › Produção.";

export function ReleaseLine({ label, note }: { label: string; note?: string }) {
  return (
    <div className="capture-release">
      <p className="capture-release__line">
        <strong>{label}</strong>
      </p>
      {note ? <p className="ui-help">{note}</p> : null}
    </div>
  );
}

/**
 * "Captura de NF-e ativa · intervalo mínimo 1 h · Alterar intervalo · Desativar" (#432). The
 * interval changes in place, without turning the capture off: the select takes the line's place
 * and the focus; saving or cancelling brings the line back, saving with the focus on the line,
 * which then reads the new interval, and cancelling on "Alterar intervalo".
 */
function ReleasedLine({
  organizationId,
  companyId,
  hours,
  acceptedTerms,
  canManage,
  onDisable,
  onEditingChange,
  children,
}: {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  hours: number;
  /** The acceptance of the release that holds: terms version, when and, for managers, who. */
  acceptedTerms: ReleaseStatus["acceptedTerms"];
  canManage: boolean;
  onDisable: () => void;
  onEditingChange?: (editing: boolean) => void;
  /** The confirmation of "Desativar". */
  children: ReactNode;
}) {
  const id = useId();
  const update = useMutation(api.captureRelease.updateInterval);
  const [editing, setEditing] = useState(false),
    [value, setValue] = useState(hours),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState<{ message: string } | null>(null);
  const line = useRef<HTMLParagraphElement>(null),
    opener = useRef<HTMLButtonElement>(null),
    select = useRef<HTMLSelectElement>(null),
    /** Where the focus goes once the editor gives way to the line. */
    back = useRef<"line" | "opener" | null>(null);
  // The line can leave with the editor open (the release turned off elsewhere).
  useEffect(() => () => onEditingChange?.(false), [onEditingChange]);
  useEffect(() => {
    if (editing) select.current?.focus();
    else if (back.current) {
      (back.current === "line" ? line.current : opener.current)?.focus();
      back.current = null;
    }
  }, [editing]);
  function close(to: "line" | "opener") {
    back.current = to;
    setFailure(null);
    setEditing(false);
    onEditingChange?.(false);
  }
  async function save() {
    if (value === hours) return close("opener");
    setBusy(true);
    setFailure(null);
    try {
      await update({ organizationId, companyId, minIntervalHours: value });
      close("line");
    } catch (e) {
      setFailure({ message: releaseError(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="capture-release">
      <div className="capture-release__row">
        <p ref={line} tabIndex={-1} className="capture-release__line">
          <strong>Captura de NF-e ativa</strong>
          <span aria-hidden="true">·</span>
          <span>intervalo mínimo {hours} h</span>
        </p>
        {canManage && !editing ? (
          <div className="ui-actions">
            <Button
              ref={opener}
              size="sm"
              variant="ghost"
              onClick={() => {
                setValue(hours);
                setEditing(true);
                onEditingChange?.(true);
              }}
            >
              Alterar intervalo
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Desativar captura de NF-e"
              onClick={onDisable}
            >
              Desativar
            </Button>
          </div>
        ) : null}
      </div>
      {editing ? (
        <form
          className="capture-release__editor"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !busy) {
              e.preventDefault();
              close("opener");
            }
          }}
        >
          <FormField
            id={`${id}-interval`}
            label="Intervalo mínimo entre consultas"
            help="Diminuir vale a partir da próxima consulta: a que já está marcada não é antecipada. Aumentar também adia a próxima consulta automática quando a empresa já recebeu tudo."
          >
            <Select
              ref={select}
              id={`${id}-interval`}
              value={value}
              onChange={(e) => setValue(Number(e.target.value))}
              aria-describedby={`${id}-interval-help`}
            >
              {intervals.map((option) => (
                <option key={option} value={option}>
                  {hoursLabel(option)}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="ui-actions">
            {/* The editor is a focused task: saving is its main action; the panel's quiets. */}
            <Button type="submit" variant="primary" loading={busy} loadingLabel="Salvando…">
              Salvar intervalo
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => close("opener")}>
              Cancelar
            </Button>
          </div>
          <ActionFailure failure={failure}>
            <Callout tone="danger">{failure?.message}</Callout>
          </ActionFailure>
        </form>
      ) : (
        <p className="ui-help">{intervalMeaning(hours)}</p>
      )}
      {acceptedTerms ? <AcceptedTerms {...acceptedTerms} /> : null}
      {!canManage ? (
        <p className="ui-help">
          Somente Proprietário ou Administrador muda o intervalo ou desativa a captura de NF-e.
        </p>
      ) : null}
      {children}
    </div>
  );
}

/**
 * As referências que a Freecorps usa para suspender ou reativar a captura de NF-e de uma empresa
 * (`capture-release-*.yml`, #424). O CNPJ basta; a organização só desfaz um CNPJ presente em mais
 * de uma organização. Usadas raramente, ficam recolhidas, como os outros detalhes técnicos.
 */
export function SupportReferences({
  organizationId,
  companyId,
}: {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
}) {
  const reference = (value: string, label: string) => (
    <span className="gestao-reference">
      <code>{value}</code>
      <CopyButton value={value} label={label} iconOnly />
    </span>
  );
  return (
    <Disclosure summary="Referências para o suporte">
      <p className="ui-help">
        Ao falar com o suporte da Freecorps sobre a captura de NF-e, informe o CNPJ da empresa. Se o
        suporte pedir, informe também estas referências.
      </p>
      <DescriptionList
        items={[
          {
            term: "Referência da organização",
            value: reference(organizationId, "Copiar referência da organização"),
          },
          {
            term: "Referência da empresa",
            value: reference(companyId, "Copiar referência da empresa"),
          },
        ]}
      />
    </Disclosure>
  );
}
