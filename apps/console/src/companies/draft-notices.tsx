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
