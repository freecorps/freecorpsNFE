import { useState, type RefObject } from "react";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { api } from "../../../../platform/convex/_generated/api";
import { errorCode } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import { ActionFailure } from "../lib/product-components";
import { ReleaseCut } from "../lib/release-cut";
import { useRecentLogin } from "../session/recent-login";
import {
  NfseCaptureTermsLink,
  archivedNfseCaptureTerms,
  nfseCaptureTermsDate,
} from "../terms/nfse-capture-terms";
import { TermsText } from "../terms/terms-text";
import { Button, Callout, Checkbox, ConfirmDialog, Disclosure, FormField, Select } from "../ui";
import { errorText, useFieldErrors } from "../ui/form";
import {
  KEPT,
  ReleaseLine,
  TermsMissing,
  hoursLabel,
  intervalMeaning,
  intervals,
  releaseError,
} from "./fiscal-capture";

export type NfseReleaseStatus = FunctionReturnType<typeof api.nfseCaptureRelease.status>;

/**
 * The company's release of the NFS-e capture (ADR 0018, §2), at the top of its Produção card:
 * off, the form that turns it on; on, one line with "Desativar". It is apart from the NF-e one
 * (`FiscalCapture`): turning it on revokes no API key, and the interval changes by turning it off
 * and on, which keeps the point where the capture is. Turning it on does not start the capture.
 */
export function NfseRelease({
  organizationId,
  companyId,
  status,
  onEnabled,
  title,
  hasStream,
  archived,
}: {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  status: NfseReleaseStatus;
  /** The release went through: the panel below takes the focus to "Iniciar captura de NFS-e". */
  onEnabled: () => void;
  /** The card's title, where the focus goes once "Desativar" left with the release. */
  title: RefObject<HTMLHeadingElement | null>;
  /** A capture to read below: turning it on again is then a collapsed block. */
  hasStream: boolean;
  /** Archived company (#1040): the capture is turned off here, never on. */
  archived: boolean;
}) {
  const disable = useMutation(api.nfseCaptureRelease.disable);
  const [disabling, setDisabling] = useState(false);
  // The release can end while the dialog is open, by this withdrawal or by someone else's: left
  // open, the dialog would come back by itself when the company turns it on again.
  if (disabling && !status.releaseRecorded) setDisabling(false);
  /** The dialog waits for the server and keeps a refusal inside it. */
  async function deactivate() {
    try {
      await disable({ organizationId, companyId });
      return "";
    } catch (e) {
      return releaseError(e, "nfse-distribution");
    }
  }
  if (status.blocked)
    return (
      <Callout tone="warning" title="Captura de NFS-e suspensa pela Freecorps">
        Nenhuma consulta nova é feita ao Ambiente Nacional. {KEPT} Para reativar, fale com o
        suporte.
      </Callout>
    );
  if (!status.available && status.state === "none")
    return <Callout tone="info">A captura de NFS-e ainda não está disponível em Produção.</Callout>;
  const confirmation = (
    <ConfirmDialog
      open={disabling}
      onOpenChange={setDisabling}
      title="Desativar a captura de NFS-e?"
      description={`${status.available ? "As consultas ao Ambiente Nacional param." : "A captura não volta quando a interrupção terminar."} ${KEPT} Os destinos de webhook continuam recebendo os eventos dessas notas até você os desativar. A captura de NF-e e a emissão não mudam.`}
      confirmLabel="Desativar captura de NFS-e"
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
        subject="captura de NFS-e"
        effect={`A Freecorps interrompeu a captura de NFS-e de todas as empresas: nenhuma consulta nova é feita ao Ambiente Nacional. ${KEPT}`}
        recorded={status.releaseRecorded}
        canManage={status.canManage}
        onDisable={() => setDisabling(true)}
      >
        {status.releaseRecorded ? confirmation : null}
      </ReleaseCut>
    );
  if (status.state === "released") {
    const accepted = status.acceptedTerms;
    return (
      <div className="capture-release">
        <div className="capture-release__row">
          <p className="capture-release__line">
            <strong>Captura de NFS-e ativa</strong>
            <span aria-hidden="true">·</span>
            <span>intervalo mínimo {status.minIntervalHours} h</span>
          </p>
          {status.canManage ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label="Desativar captura de NFS-e"
              onClick={() => setDisabling(true)}
            >
              Desativar
            </Button>
          ) : null}
        </div>
        <p className="ui-help">
          {intervalMeaning(status.minIntervalHours)}
          {status.canManage && !archived
            ? " Para mudar o intervalo, desative e ative de novo: a captura continua do ponto em que parou."
            : null}
        </p>
        {accepted ? (
          <p className="ui-help">
            Termos de {nfseCaptureTermsDate(accepted.version)} aceitos
            {accepted.acceptedBy ? ` por ${accepted.acceptedBy}` : ""} em{" "}
            {formatDateTime(accepted.acceptedAt)}.{" "}
            <NfseCaptureTermsLink version={accepted.version}>Ler os termos</NfseCaptureTermsLink>
          </p>
        ) : null}
        {!status.canManage ? (
          <p className="ui-help">
            Somente Proprietário ou Administrador desativa a captura de NFS-e.
          </p>
        ) : null}
        {confirmation}
      </div>
    );
  }
  const off =
    status.state === "withdrawn" ? (
      <ReleaseLine label="Captura de NFS-e desativada" note={KEPT} />
    ) : null;
  if (archived)
    return (
      off ?? (
        <ReleaseLine
          label="Captura de NFS-e não ativada"
          note="Uma empresa arquivada não ativa a captura de NFS-e."
        />
      )
    );
  if (!status.canManage)
    return (
      <div className="ui-stack">
        {off}
        <p className="ui-help">
          Somente Proprietário ou Administrador ativa ou desativa a captura de NFS-e.
        </p>
      </div>
    );
  if (!status.requirements.declared || !status.requirements.certificate)
    return (
      <div className="ui-stack">
        {off}
        <Callout tone="info">
          {status.requirements.declared
            ? "Envie e ative o certificado A1 da própria empresa, com o mesmo CNPJ, para ativar a captura de NFS-e."
            : "Empresas de demonstração não usam a captura de NFS-e em Produção."}
        </Callout>
      </div>
    );
  if (status.terms === null)
    return (
      <div className="ui-stack">
        {off}
        <Callout tone="info">A captura de NFS-e ainda não pode ser ativada.</Callout>
      </div>
    );
  // A newer version of the terms remounts the form: the box ticked for the old text is not kept.
  const form = (
    <ReleaseForm
      key={status.terms}
      organizationId={organizationId}
      companyId={companyId}
      terms={status.terms}
      onEnabled={onEnabled}
    />
  );
  return off ? (
    <div className="ui-stack">
      {off}
      {hasStream ? (
        <Disclosure summary="Ativar de novo a captura de NFS-e">{form}</Disclosure>
      ) : (
        form
      )}
    </div>
  ) : (
    form
  );
}

/** The terms, the interval and the acceptance that turn the capture on. */
function ReleaseForm({
  organizationId,
  companyId,
  terms,
  onEnabled,
}: {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  terms: string;
  onEnabled: () => void;
}) {
  const enable = useMutation(api.nfseCaptureRelease.enable);
  const { guard, dialog } = useRecentLogin();
  const [accepted, setAccepted] = useState(false),
    [interval, setInterval] = useState(1),
    [busy, setBusy] = useState(false),
    // A new object per refusal: the same message twice still takes the focus again.
    [failure, setFailure] = useState<{ message: string } | null>(null);
  const fields = useFieldErrors(busy);
  // A page opened before a new version does not have its text, and does not let it be accepted.
  const text = archivedNfseCaptureTerms[terms];
  const shown = text !== undefined;
  async function activate() {
    setBusy(true);
    setFailure(null);
    try {
      await guard(() => enable({ organizationId, companyId, minIntervalHours: interval, terms }));
      onEnabled();
    } catch (e) {
      const message = fields.place(
        errorCode(e) === "NFSE_CAPTURE_RELEASE_TERMS_REQUIRED" ? "nfse-capture-terms" : undefined,
        releaseError(e, "nfse-distribution"),
      );
      if (message) setFailure({ message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {dialog}
      <form
        className="ui-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!shown) return;
          const missing = "Marque o aceite dos termos para ativar a captura de NFS-e.";
          if (fields.refuse(accepted ? {} : { "nfse-capture-terms": missing })) return;
          void activate();
        }}
        {...fields.props}
      >
        {shown ? (
          <div className="ui-stack">
            <TermsText text={text} />
            <p className="ui-help">Termos da captura de NFS-e de {nfseCaptureTermsDate(terms)}.</p>
          </div>
        ) : (
          <Callout tone="warning">
            Esta página não tem o texto da versão {terms} dos termos. Recarregue a página para ler
            os termos antes de ativar.
          </Callout>
        )}
        <FormField
          id="nfse-capture-interval"
          label="Intervalo mínimo entre consultas"
          help={intervalMeaning(interval)}
        >
          <Select
            id="nfse-capture-interval"
            value={interval}
            onChange={(e) => setInterval(Number(e.target.value))}
            aria-describedby="nfse-capture-interval-help"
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
            {...fields.control("nfse-capture-terms")}
            checked={accepted && shown}
            disabled={!shown}
            onChange={(e) => setAccepted(e.target.checked)}
            label="Li e aceito os termos da captura de NFS-e"
          />
          {errorText("nfse-capture-terms", fields.errors["nfse-capture-terms"])}
        </div>
        <div>
          <Button
            type="submit"
            disabled={!shown}
            aria-describedby={shown ? undefined : "nfse-capture-blocker"}
            loading={busy}
            loadingLabel="Ativando…"
          >
            Ativar captura de NFS-e
          </Button>
          {shown ? null : <TermsMissing id="nfse-capture-blocker" />}
        </div>
        <ActionFailure failure={failure}>
          <Callout tone="danger">{failure?.message}</Callout>
        </ActionFailure>
      </form>
    </>
  );
}
