import type { ReactNode } from "react";
import { SkeletonText } from "./layout";

export type Column<Row> = {
  key: string;
  header: string;
  cell: (row: Row) => ReactNode;
  align?: "start" | "end";
  /** A coluna que identifica a linha: no telefone, vira o título do cartão. */
  primary?: boolean;
  /**
   * A célula na linha de carregamento (`loading`), com as classes da célula de verdade para ter
   * a altura dela. Sem ele, uma linha de texto.
   */
  placeholder?: ReactNode;
};

/**
 * Tabela leve dentro de um cartão. No telefone, cada linha vira um cartão com rótulo e valor
 * (CSS); os `role` explícitos preservam a semântica de tabela quando o `display` muda.
 */
export function DataTable<Row>({
  label,
  caption,
  columns,
  rows,
  rowKey,
  empty,
  loading,
}: {
  /** Nome acessível quando não há legenda visível. */
  label?: string;
  caption?: ReactNode;
  columns: Array<Column<Row>>;
  rows: Row[];
  rowKey: (row: Row) => string;
  /** Mostrado no lugar da tabela quando não há linhas. */
  empty?: ReactNode;
  /**
   * Enquanto a primeira página não chega: a tabela com o cabeçalho e `rows` linhas de esqueleto,
   * na geometria das linhas de verdade, para que elas cheguem sem empurrar o que vem abaixo
   * (#645). `label` é o anúncio para o leitor de tela.
   */
  loading?: { label: string; rows?: number };
}) {
  if (!loading && !rows.length && empty) return <>{empty}</>;
  return (
    <div className="ui-table-card">
      {loading && (
        <span className="ui-visually-hidden" role="status">
          {loading.label}
        </span>
      )}
      <div className="ui-table-scroll">
        <table className="ui-table" role="table" aria-label={caption ? undefined : label}>
          {caption && <caption>{caption}</caption>}
          <thead role="rowgroup">
            <tr role="row">
              {columns.map((column) => (
                <th key={column.key} role="columnheader" scope="col" data-align={column.align}>
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {loading
              ? Array.from({ length: loading.rows ?? 1 }, (_, index) => (
                  <tr key={index} role="row" aria-hidden="true">
                    {columns.map((column) => (
                      <td
                        key={column.key}
                        data-label={column.header}
                        data-align={column.align}
                        data-primary={column.primary || undefined}
                      >
                        <div className="ui-table__value">
                          {column.placeholder ?? <SkeletonText width="6em" />}
                        </div>
                      </td>
                    ))}
                  </tr>
                ))
              : rows.map((row) => (
                  <tr key={rowKey(row)} role="row">
                    {columns.map((column) => (
                      <td
                        key={column.key}
                        role="cell"
                        data-label={column.header}
                        data-align={column.align}
                        data-primary={column.primary || undefined}
                      >
                        {/* One box per cell: on the phone the label and the whole value are the
                        two columns, even when the value has a badge and notes. */}
                        <div className="ui-table__value">{column.cell(row)}</div>
                      </td>
                    ))}
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
