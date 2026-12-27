import { commonMessages, errorCode, messageForError } from "../lib/errors";
import { useRef, useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import { Link } from "@tanstack/react-router";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { api } from "../../../../platform/convex/_generated/api";
import { ISSUANCE_TERMS_ARCHIVE } from "../../../../platform/convex/lib/issuanceTerms";
import { TermsText } from "../terms/capture-terms";
import { formatDateTime, formatIsoDate, plural } from "../lib/format";
import { ActionFailure } from "../lib/product-components";
import { ReleaseCut } from "../lib/release-cut";
import { Button, Callout, Checkbox, ConfirmDialog, DisabledReason } from "../ui";
import { errorText, useFieldErrors } from "../ui/form";
import {
  RECENT_LOGIN_MESSAGE,
  RECENT_LOGIN_REQUIRED,
  useRecentLogin,
} from "../session/recent-login";

export type IssuanceReleaseStatus = FunctionReturnType<typeof api.issuanceFiscal.status>;

/**
 * The issuance terms as archived (ADR 0013): `docs/termos/arquivo/<version>.md` is the only copy
 * of each text, and the console shows those bytes. The server records the version and the
 * SHA-256 of its file (`ISSUANCE_TERMS_ARCHIVE`); `issuance-release.test.tsx` fails if a file and
 * its hash part ways.
 */
const files = import.meta.glob<string>("../../../../docs/termos/arquivo/emissao-fiscal-*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
export const issuanceTerms: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(files).map(([path, text]) => [path.slice(path.lastIndexOf("/") + 1, -3), text]),
);
const termsDay = (version: string) => {
  const since = ISSUANCE_TERMS_ARCHIVE[version]?.since;
  return since ? formatIsoDate(since) : null;
};

/** What each refusal of the release means, and what to do. */
export const issuanceReleaseMessages: Record<string, string> = {
  SCOPE_DENIED: "Somente Proprietário ou Administrador ativa ou desativa a emissão real.",
  ISSUANCE_RELEASE_UNAVAILABLE: "A emissão real não está disponível neste site agora.",
  ISSUANCE_RELEASE_TERMS_REQUIRED:
    "Os termos da emissão fiscal mudaram. Recarregue a página e leia a versão atual.",
  ISSUANCE_RELEASE_BLOCKED:
    "A Freecorps suspendeu a emissão real desta empresa. Fale com o suporte.",
  ISSUANCE_RELEASE_ALREADY_RELEASED: "A emissão real já está ativa para esta empresa.",
  ISSUANCE_RELEASE_CERTIFICATE_REQUIRED:
    "Envie e ative o certificado A1 da própria empresa, com o mesmo CNPJ, antes de ativar.",
  ISSUANCE_RELEASE_NOT_RELEASED: "A emissão real já está desativada.",
  ISSUANCE_RELEASE_KEYS_UNBOUNDED:
    "A organização tem chaves de API demais para revogar de uma vez. Fale com o suporte.",
  ISSUANCE_DEMONSTRATION_DENIED: "A empresa de demonstração não emite NFS-e.",
  NFSE_PROFILE_REQUIRED: "Configure o perfil de emissão NFS-e da empresa antes de ativar.",
  ORGANIZATION_CLOSED: "A organização está encerrada.",
  RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
  [RECENT_LOGIN_REQUIRED]: RECENT_LOGIN_MESSAGE,
};
export const issuanceReleaseText = (code: string) =>
  Object.hasOwn(issuanceReleaseMessages, code)
    ? issuanceReleaseMessages[code]!
    : Object.hasOwn(commonMessages, code)
      ? commonMessages[code]!
      : "Não foi possível concluir. Tente novamente.";
const errorMessage = (e: unknown) =>
  messageForError(
    e,
    issuanceReleaseMessages,
    "Não foi possível concluir. Confira sua conexão e tente novamente.",
    "Não foi possível concluir. Tente novamente.",
  );

/** What stays after the issuance is turned off, in every notice that says so. */
const KEPT =
  "As notas já emitidas continuam aqui para consulta, e a empresa ainda pode cancelá-las.";

/** The terms the manager accepts, in the version the server asks for. */
function Terms({ version }: { version: string }) {
  const text = issuanceTerms[version];
  if (text === undefined)
    return (
      <Callout tone="warning">
        Esta página não tem o texto da versão {version} dos termos. Recarregue a página para ler os
        termos antes de ativar.
      </Callout>
    );
  const day = termsDay(version);
  return (
    <div className="ui-stack">
      <TermsText text={text} />
      {day ? <p className="ui-help">Termos da emissão fiscal de {day}.</p> : null}
    </div>
  );
}

/** The production Stripe connections that do not issue by the release (#1355), and where to confirm. */
function StripeNote({
  organizationSlug,
  projects,
  title,
  children,
}: {
  organizationSlug: string;
  /** Named only to who confirms. */
  projects: IssuanceReleaseStatus["stripe"]["projects"];
  title?: string;
  children: ReactNode;
}) {
  return (
    <Callout tone="warning" title={title}>
      <p>{children}</p>
      {projects.length ? (
        <ul>
          {projects.map(({ id, name }) => (
            <li key={id}>
              <Link
                className="ui-link"
                to="/app/$organizationSlug/developer/$developerSection/$projectId"
                params={{ organizationSlug, developerSection: "stripe", projectId: id }}
              >
                {`Stripe em ${name}`}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </Callout>
  );
}

/**
 * The company's release of the real NFS-e issuance, at the top of Emissões in Produção (ADR
 * 0013). Off, for an owner or admin, the terms, the fiscal-validity warning and "Ativar emissão
 * real"; on, one line with since when and who accepted the terms, and "Desativar". Other roles
 * read the state only. A Freecorps block or the site's general switch shows what still works.
 */
export function IssuanceRelease({
  organizationId,
  organizationSlug,
  companyId,
  status,
  archived = false,
}: {
  organizationSlug: string;
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  status: IssuanceReleaseStatus;
  /** Archived company (#1040): the release is not turned on. */
  archived?: boolean;
}) {
  const enable = useMutation(api.issuanceFiscal.enable),
    disable = useMutation(api.issuanceFiscal.disable);
  const { guard, dialog } = useRecentLogin();
  const [accepted, setAccepted] = useState(false),
    [busy, setBusy] = useState(false),
    // A new object per refusal: the same message twice still takes the focus again.
    [failure, setFailure] = useState<{ message: string } | null>(null),
    [disabling, setDisabling] = useState(false);
  // The release can end while the dialog is open, by this withdrawal or by someone else's: left
  // open, the dialog would come back by itself when the company turns it on again.
  if (disabling && !status.releaseRecorded) setDisabling(false);
  const fields = useFieldErrors(busy);
  const cutNotice = useRef<HTMLDivElement>(null);
  const termsShown = issuanceTerms[status.terms] !== undefined;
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
      await guard(() => enable({ organizationId, companyId, terms: status.terms }));
      setAccepted(false);
    } catch (e) {
      const message = fields.place(
        errorCode(e) === "ISSUANCE_RELEASE_TERMS_REQUIRED" ? "issuance-release-terms" : undefined,
        errorMessage(e),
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
      return errorMessage(e);
    }
  }
  if (status.blocked)
    return (
      <Callout tone="warning" title="Emissão real suspensa pela Freecorps">
        Nenhuma nota nova é enviada à Sefin Nacional, nem cancelamentos. As notas já emitidas
        continuam aqui para consulta. Para reativar, fale com o suporte.
      </Callout>
    );
  const cut = status.state === "cut";
  const confirmation = (
    <ConfirmDialog
      open={disabling}
      onOpenChange={setDisabling}
      title="Desativar a emissão real?"
      description={
        cut
          ? "Quando a interrupção terminar, a emissão real não volta; o cancelamento de notas, sim. As notas já emitidas continuam aqui para consulta."
          : `Nenhuma nota nova é emitida em Produção. ${KEPT}`
      }
      confirmLabel="Desativar emissão real"
      busyLabel="Desativando…"
      settleMs={350}
      onConfirm={deactivate}
      // Under the cut the button leaves and the notice stays, with the new state.
      returnFocusTo={() => cutNotice.current}
    />
  );
  if (cut)
    return (
      <div ref={cutNotice} tabIndex={-1}>
        <ReleaseCut
          subject="emissão real"
          effect="A Freecorps interrompeu a emissão real de todas as empresas. Nenhuma nota nova ou cancelamento é enviado; as notas já emitidas continuam aqui para consulta."
          recorded={status.releaseRecorded}
          canManage={status.canManage}
          onDisable={() => setDisabling(true)}
        >
          {status.releaseRecorded ? confirmation : null}
        </ReleaseCut>
      </div>
    );
  const { stripe } = status;
  if (status.state === "released")
    return (
      <div className="ui-stack">
        <div className="capture-release">
          <p className="capture-release__line">
            <strong>Emissão real ativa</strong>
            {status.updatedAt !== null ? (
              <span> desde {formatDateTime(status.updatedAt)}</span>
            ) : null}
            {status.canManage ? (
              <>
                {" · "}
                <Button variant="link" onClick={() => setDisabling(true)}>
                  Desativar
                </Button>
              </>
            ) : null}
          </p>
          {status.acceptedTerms ? (
            <p className="ui-help">
              {termsDay(status.acceptedTerms.version)
                ? `Termos de ${termsDay(status.acceptedTerms.version)}`
                : "Termos"}{" "}
              aceitos
              {status.acceptedTerms.acceptedBy
                ? ` por ${status.acceptedTerms.acceptedBy}`
                : ""} em{" "}
              {formatDateTime(status.acceptedTerms.acceptedAt)}.
            </p>
          ) : null}
        </div>
        {confirmation}
        {stripe.awaiting ? (
          <StripeNote
            organizationSlug={organizationSlug}
            projects={stripe.projects}
            title="Conexão Stripe à espera de confirmação"
          >
            {stripe.awaiting} {plural(stripe.awaiting, "conexão não emite", "conexões não emitem")}{" "}
            até um Proprietário ou Administrador confirmar: a emissão real foi desativada e ativada
            de novo, ou a empresa foi reativada.
            {status.canManage ? " Confira e salve a configuração:" : ""}
          </StripeNote>
        ) : null}
      </div>
    );
  const off =
    status.state === "withdrawn" ? (
      <div className="capture-release">
        <p className="capture-release__line">
          <strong>Emissão real desativada</strong>
        </p>
        <p className="ui-help">{KEPT}</p>
      </div>
    ) : null;
  if (!status.available)
    return (
      off ?? (
        <Callout tone="info" title="Emissão real indisponível">
          Este site ainda não oferece a emissão de NFS-e com validade fiscal. No Sandbox, a emissão
          continua simulada.
        </Callout>
      )
    );
  if (archived)
    return (
      off ?? (
        <Callout tone="info" title="Emissão real não ativada">
          Uma empresa arquivada não ativa a emissão de NFS-e com validade fiscal.
        </Callout>
      )
    );
  if (!status.canManage)
    return (
      <div className="ui-stack">
        {off ?? (
          <Callout tone="info" title="Emissão real não ativada">
            Esta empresa ainda não emite NFS-e com validade fiscal.
          </Callout>
        )}
        <p className="ui-help">
          Somente Proprietário ou Administrador ativa ou desativa a emissão real.
        </p>
      </div>
    );
  const missing = [
    status.requirements.declared ? null : "uma empresa declarada (a de demonstração não emite)",
    status.requirements.certificate
      ? null
      : "o certificado A1 da própria empresa, ativo e com o mesmo CNPJ",
    status.requirements.profile ? null : "o perfil de emissão NFS-e da empresa",
  ].filter((item): item is string => item !== null);
  if (missing.length)
    return (
      <div className="ui-stack">
        {off}
        <Callout tone="info" title="Antes de ativar a emissão real">
          <p>Falta:</p>
          <ul>
            {missing.map((item) => (
              <li key={item}>{item}.</li>
            ))}
          </ul>
        </Callout>
      </div>
    );
  return (
    <div className="ui-stack">
      {off}
      <form
        className="ui-form"
        aria-label="Ativar emissão real"
        onSubmit={(e) => {
          e.preventDefault();
          // Nothing is asked of the server without the terms on screen and their acceptance.
          if (!termsShown) return;
          const missing = "Marque o aceite dos termos para ativar a emissão real.";
          if (fields.refuse(accepted ? {} : { "issuance-release-terms": missing })) return;
          void activate();
        }}
        {...fields.props}
      >
        <Callout tone="warning" title="Notas com validade fiscal">
          Com a emissão real ativa, cada nota pedida em Produção é assinada com o certificado A1 da
          empresa e enviada à Sefin Nacional. Uma nota autorizada vale para o fisco e para o
          tomador: um erro se corrige cancelando, nos prazos do município. Confira os dados com o
          contador antes de emitir.
        </Callout>
        <Terms version={status.terms} />
        <div className="ui-field">
          <Checkbox
            {...fields.control("issuance-release-terms")}
            checked={accepted && termsShown}
            disabled={!termsShown}
            onChange={(e) => setAccepted(e.target.checked)}
            label="Li e aceito os termos da emissão fiscal"
          />
          {errorText("issuance-release-terms", fields.errors["issuance-release-terms"])}
        </div>
        <Callout tone="warning">
          Ao ativar, as chaves de API de produção desta empresa que podem emitir ou cancelar são
          revogadas; crie chaves novas depois.
        </Callout>
        {stripe.on ? (
          <StripeNote organizationSlug={organizationSlug} projects={stripe.projects}>
            {stripe.on}{" "}
            {plural(
              stripe.on,
              "conexão Stripe de Produção está ligada e não volta a emitir sozinha",
              "conexões Stripe de Produção estão ligadas e não voltam a emitir sozinhas",
            )}
            . Depois de ativar, confira e salve a configuração:
          </StripeNote>
        ) : null}
        <div>
          <Button
            type="submit"
            variant="primary"
            disabled={!termsShown}
            aria-describedby={termsShown ? undefined : "issuance-release-blocker"}
            loading={busy}
            loadingLabel="Ativando…"
          >
            Ativar emissão real
          </Button>
          {termsShown ? null : (
            <DisabledReason id="issuance-release-blocker">
              Recarregue a página para ler os termos: sem o texto, não dá para aceitar.
            </DisabledReason>
          )}
        </div>
        <ActionFailure failure={failure}>
          <Callout tone="danger">{failure?.message}</Callout>
        </ActionFailure>
      </form>
      {dialog}
    </div>
  );
}
