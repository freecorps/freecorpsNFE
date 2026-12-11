import { Button } from "../ui/button";
import { Callout } from "../ui/layout";

// Notices of a recoverable draft (form-drafts.ts) that every form uses, kept apart from the
// version comparison of `companies/draft-notices.tsx`: the organization's short forms (#673) load
// with the shared code, and the comparison table stays with the company forms.

/**
 * Edits typed before the form unmounted (a reconnect, another tab of the company) came back,
 * after the server confirmed the access again.
 */
export function DraftRecovered({ onDiscard }: { onDiscard: () => void }) {
  return (
    <Callout
      tone="info"
      role="status"
      title="Recuperamos as alterações que você ainda não salvou."
      actions={
        <Button size="sm" onClick={onDiscard}>
          Descartar estas alterações
        </Button>
      }
    >
      Elas ficaram guardadas só nesta aba enquanto o formulário esteve fechado, e o acesso foi
      confirmado de novo. Confira os campos antes de salvar.
    </Callout>
  );
}

/**
 * The notices of a short form with a recoverable draft (#673): a send from before the drop still
 * without an answer, a conflict with another session's save of its one text field, or the
 * recovered edits with the reason a send from before the drop was refused.
 */
export function ShortDraftNotices({
  draft,
  subject,
  field,
  waiting,
}: {
  draft: {
    restored: boolean;
    failure?: string;
    conflict: { theirs: Record<string, string | number> } | null;
    values: Record<string, string | number>;
    keepMine: () => void;
    takeTheirs: () => void;
    discard: () => void;
  };
  /** What another session may have saved, as in "Outra sessão salvou o nome do projeto". */
  subject?: string;
  /** The single text field the conflict compares. */
  field?: { key: string; label: string };
  /** What the person waits for while a send from before the drop has no answer. */
  waiting: string | null;
}) {
  if (waiting)
    return (
      <p className="ui-help" role="status">
        {waiting}
      </p>
    );
  if (draft.conflict && subject && field)
    return (
      <Callout
        tone="warning"
        role="alert"
        title={`Outra sessão salvou ${subject} enquanto você editava.`}
        actions={
          <>
            <Button size="sm" variant="primary" onClick={draft.keepMine}>
              Manter minhas alterações
            </Button>
            <Button size="sm" onClick={draft.takeTheirs}>
              Descartar as minhas e usar a versão salva
            </Button>
          </>
        }
      >
        <p>
          Nada foi sobrescrito. {field.label} salvo: “{String(draft.conflict.theirs[field.key])}”.
          Sua alteração: “{String(draft.values[field.key])}”.
        </p>
      </Callout>
    );
  if (!draft.restored) return null;
  return (
    <>
      {draft.failure && (
        <Callout tone="danger" role="alert" title="O envio feito antes da queda foi recusado.">
          {draft.failure}
        </Callout>
      )}
      <DraftRecovered onDiscard={draft.discard} />
    </>
  );
}
