import { REFUSED_FALLBACK, messageForError } from "../lib/errors";
import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { TERMS_OF_USE_ARCHIVE } from "../../../../platform/convex/lib/termsOfUseArchive";
import { TermsText, useReturnAddress } from "./capture-terms";
import { formatIsoDate } from "../lib/format";
import { useNow } from "../lib/product-components";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/dialog";
import { Checkbox } from "../ui/form";
import { Callout } from "../ui/layout";
import { Icon } from "../ui/icons";

/**
 * The terms in effect as archived (#586), operator clause included: `docs/termos/arquivo/<version>.md`
 * is the only copy of each text, and the console shows those bytes, like the capture terms. Only
 * the version a person accepts is in the code; the replaced ones open from `archived-text.tsx`. The
 * server keeps the SHA-256 of each version (`TERMS_OF_USE_ARCHIVE`) and records it with the
 * acceptance; `terms-of-use.test.tsx` fails if a file and its hash part ways. Until D06 no version
 * exists, and nothing here is shown.
 */
const files = import.meta.glob<string>(
  "../../../../docs/termos/arquivo/termos-de-uso-2026-12-13.md",
  {
    query: "?raw",
    import: "default",
    eager: true,
  },
);
export const archivedTermsOfUse: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(files).map(([path, text]) => [path.slice(path.lastIndexOf("/") + 1, -3), text]),
);

/** "22/10/2026": the day the version entered the console, how people name the terms. */
export const termsOfUseDate = (version: string) => {
  const since = TERMS_OF_USE_ARCHIVE[version]?.since;
  return since ? formatIsoDate(since) : null;
};
/** The day a version takes effect, from the server's `effectiveAt` (midnight in Brasília). */
export const effectiveDate = (effectiveAt: number) =>
  formatIsoDate(new Date(effectiveAt).toISOString());

/** The archived text of a version, or a warning when this page does not have it. */
export function TermsOfUseText({ version }: { version: string }) {
  const text = archivedTermsOfUse[version];
  if (text === undefined)
    return (
      <Callout tone="warning">
        Esta página não tem o texto da versão {version} dos termos de uso. Recarregue a página para
        ler os termos antes de aceitar.
      </Callout>
    );
  return (
    <div className="ui-stack">
      {/* The text scrolls inside the dialog: focusable, so the keyboard scrolls it too. */}
      <div
        className="terms-of-use__text"
        tabIndex={0}
        role="region"
        aria-label={`Texto dos termos de uso de ${termsOfUseDate(version)}`}
      >
        {/* Inside "Criar organização" or the notice's dialog, below their level-2 title. */}
        <TermsText text={text} headingLevel={3} />
      </div>
      <p className="ui-help">Termos de uso de {termsOfUseDate(version)}.</p>
    </div>
  );
}

/** Link to the archived text of a version, on its own page, returning to where it was opened. */
export function TermsOfUseLink({ version, children }: { version: string; children: ReactNode }) {
  const here = useReturnAddress();
  return (
    <Link
      className="ui-link"
      to="/termos/uso/$version"
      params={{ version }}
      search={here ? { voltar: here } : {}}
    >
      {children}
    </Link>
  );
}

const ACCEPTANCE_LABEL =
  "Li e aceito os termos de uso, com a cláusula de operadora, e declaro que posso representar a organização";

/**
 * The creation form's acceptance (#762): the text is too long for a box beside the form, so the
 * form names the version and opens the text in a wide dialog, where it scrolls with room to read.
 * Accepting there checks the same box; closing leaves it as it was. The box, its label and what
 * the server records (version and SHA-256 of the whole text) are the same as before. Without the
 * text of the version the server asks for, nothing can be checked.
 */
export function TermsOfUseFormAcceptance({
  version,
  accepted,
  onChange,
  disabled,
  id,
  error,
}: {
  version: string;
  accepted: boolean;
  onChange: (accepted: boolean) => void;
  disabled?: boolean;
  id?: string;
  error?: string;
}) {
  const [reading, setReading] = useState(false);
  const shown = archivedTermsOfUse[version] !== undefined;
  return (
    <div className="ui-stack">
      {shown ? (
        <div className="terms-of-use__summary">
          <p>
            <strong>Termos de uso de {termsOfUseDate(version)}</strong>, com a cláusula de
            operadora. Leia o texto completo antes de aceitar.
          </p>
          <div>
            <Button variant="secondary" disabled={disabled} onClick={() => setReading(true)}>
              Ler os termos de uso
            </Button>
          </div>
        </div>
      ) : (
        <TermsOfUseText version={version} />
      )}
      <TermsOfUseCheckbox
        accepted={accepted && shown}
        onChange={onChange}
        disabled={disabled || !shown}
        id={id}
        error={error}
      />
      <ConfirmDialog
        open={reading}
        onOpenChange={setReading}
        wide
        title="Termos de uso"
        tone="primary"
        cancelLabel="Fechar"
        confirmLabel="Aceitar os termos"
        busyLabel="Aceitando…"
        confirmDisabled={!shown || disabled}
        onConfirm={async () => {
          onChange(true);
          return "";
        }}
      >
        <div className="ui-stack">
          <TermsOfUseText version={version} />
          <p className="ui-help">
            Aceitar marca o aceite no formulário. A organização só é criada quando você o enviar.
          </p>
        </div>
      </ConfirmDialog>
    </div>
  );
}

/** The box an owner checks, with the error a form points at when it is left unchecked. */
function TermsOfUseCheckbox({
  accepted,
  onChange,
  disabled,
  id,
  error,
}: {
  accepted: boolean;
  onChange: (accepted: boolean) => void;
  disabled?: boolean;
  id?: string;
  error?: string;
}) {
  return (
    <>
      <Checkbox
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error && id ? `${id}-error` : undefined}
        checked={accepted}
        disabled={disabled}
        required
        onChange={(event) => onChange(event.target.checked)}
        label={ACCEPTANCE_LABEL}
      />
      {error ? (
        <p id={id ? `${id}-error` : undefined} className="ui-error-text">
          <Icon name="danger" />
          <span>{error}</span>
        </p>
      ) : null}
    </>
  );
}

/**
 * The notice dialog's acceptance: the text, scrolling inside the dialog, and the box an owner
 * checks. Without the text of the version the server asks for, nothing can be checked.
 */
export function TermsOfUseAcceptance({
  version,
  accepted,
  onChange,
  disabled,
  id,
  error,
}: {
  version: string;
  accepted: boolean;
  onChange: (accepted: boolean) => void;
  disabled?: boolean;
  /** The box's id, for a form that points at it when it is left unchecked. */
  id?: string;
  error?: string;
}) {
  const shown = archivedTermsOfUse[version] !== undefined;
  return (
    <div className="ui-stack">
      <TermsOfUseText version={version} />
      <TermsOfUseCheckbox
        accepted={accepted && shown}
        onChange={onChange}
        disabled={disabled || !shown}
        id={id}
        error={error}
      />
    </div>
  );
}

function failure(error: unknown) {
  return messageForError(
    error,
    {
      TERMS_OF_USE_OUTDATED:
        "Os termos mudaram enquanto a página estava aberta. Recarregue a página e leia a versão atual.",
      ACCESS_DENIED: "Só um proprietário da organização aceita os termos de uso.",
    },
    "Não foi possível concluir. Confira sua conexão e tente novamente.",
    REFUSED_FALLBACK,
  );
}

/**
 * Notice of a version the organization has not accepted (terms of use, section 11): before it
 * takes effect, the date; after, that new commands stop until an owner accepts. Owners read and
 * accept here; the other roles read the text and are told who accepts.
 */
export function TermsOfUseNotice({
  organizationId,
  role,
  pending,
  now: given,
}: {
  organizationId: Id<"organizations">;
  role: string;
  pending: { version: string; effectiveAt: number };
  /** The clock, for a test; by default the browser's, renewed when the version takes effect. */
  now?: number;
}) {
  const clock = useNow(given === undefined ? pending.effectiveAt : null);
  const now = given ?? clock;
  const accept = useMutation(api.termsOfUse.accept);
  const [open, setOpen] = useState(false),
    // The version whose box was checked, so a newer pending version starts unchecked.
    [acceptedVersion, setAcceptedVersion] = useState<string | null>(null);
  const accepted = acceptedVersion === pending.version;
  const owner = role === "owner";
  const expired = now >= pending.effectiveAt;
  const date = effectiveDate(pending.effectiveAt);
  const shown = archivedTermsOfUse[pending.version] !== undefined;
  return (
    <div className="gestao-closure">
      <Callout
        tone={expired ? "danger" : "warning"}
        role={expired ? "alert" : "status"}
        title={expired ? "Termos de uso pendentes" : "Novos termos de uso"}
        actions={
          owner ? (
            <Button variant="primary" onClick={() => setOpen(true)}>
              Ler e aceitar
            </Button>
          ) : (
            <TermsOfUseLink version={pending.version}>Ler os termos</TermsOfUseLink>
          )
        }
      >
        <p>
          {expired
            ? `Os termos de uso de ${termsOfUseDate(pending.version)} valem desde ${date}. Até que um proprietário os aceite, a organização não cria operações novas; a leitura, a exportação e os pedidos de titulares continuam.`
            : `Os termos de uso de ${termsOfUseDate(pending.version)} passam a valer em ${date}. Sem o aceite de um proprietário até lá, a organização deixa de criar operações novas.`}
          {owner ? "" : " Só um proprietário da organização aceita os termos."}
        </p>
      </Callout>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setAcceptedVersion(null);
        }}
        title="Termos de uso"
        tone="primary"
        confirmLabel="Aceitar os termos"
        busyLabel="Registrando…"
        confirmDisabled={!accepted || !shown}
        onConfirm={async () => {
          try {
            await accept({ organizationId, terms: pending.version });
            return "";
          } catch (error) {
            return failure(error);
          }
        }}
      >
        <TermsOfUseAcceptance
          version={pending.version}
          accepted={accepted}
          onChange={(checked) => setAcceptedVersion(checked ? pending.version : null)}
        />
      </ConfirmDialog>
    </div>
  );
}
