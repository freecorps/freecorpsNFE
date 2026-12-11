import { Button, Callout, DataTable } from "../ui";
import { Disclosure } from "../ui/disclosure";

// What a form with a recoverable draft (form-drafts.ts) tells the person: edits recovered after a
// reconnect, and a newer version saved elsewhere while they had edits. Neither saves anything.

export type DraftDifference = { field: string; theirs: string; mine: string };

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

const empty = (value: string) => value || "(vazio)";
/**
 * Another session saved `subject` while the person had edits. Nothing was overwritten: the
 * person compares, keeps theirs to save on top of the new version, or takes the saved one.
 */
export function DraftConflictNotice({
  subject,
  differences,
  onKeep,
  onDiscard,
}: {
  subject: string;
  differences: DraftDifference[];
  onKeep: () => void;
  onDiscard: () => void;
}) {
  return (
    <Callout
      tone="warning"
      role="alert"
      title={`Outra sessão salvou ${subject} enquanto você editava.`}
      actions={
        <>
          <Button size="sm" variant="primary" onClick={onKeep}>
            Manter minhas alterações
          </Button>
          <Button size="sm" onClick={onDiscard}>
            Descartar as minhas e usar a versão salva
          </Button>
        </>
      }
    >
      <p>
        Nada foi sobrescrito. Para salvar, escolha: manter suas alterações e salvá-las sobre a
        versão nova, ou descartá-las.
      </p>
      <Disclosure
        summary={
          differences.length === 1
            ? "Comparar as versões (1 campo diferente)"
            : `Comparar as versões (${differences.length} campos diferentes)`
        }
      >
        <DataTable
          label="Diferenças entre a versão salva e suas alterações"
          rowKey={(row) => row.field}
          rows={differences}
          columns={[
            { key: "field", header: "Campo", primary: true, cell: (row) => row.field },
            { key: "theirs", header: "Versão salva", cell: (row) => empty(row.theirs) },
            { key: "mine", header: "Suas alterações", cell: (row) => empty(row.mine) },
          ]}
        />
      </Disclosure>
    </Callout>
  );
}

/**
 * The notices of a short form with a recoverable draft (#673): a conflict with another session's
 * save, the recovered edits or a send from before the drop still without an answer.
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
  /** Label of the single field the conflict compares. */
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
      <DraftConflictNotice
        subject={subject}
        differences={[
          {
            field: field.label,
            theirs: String(draft.conflict.theirs[field.key] ?? ""),
            mine: String(draft.values[field.key] ?? ""),
          },
        ]}
        onKeep={draft.keepMine}
        onDiscard={draft.takeTheirs}
      />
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
