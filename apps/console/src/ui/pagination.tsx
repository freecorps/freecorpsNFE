import type { ReactNode } from "react";
import { Button } from "./button";
import { Icon } from "./icons";

export type PageCursor = { current: string | null; previous: Array<string | null> };
export const firstPage: PageCursor = { current: null, previous: [] };

/** Above this many pages, the middle ones fold into an ellipsis. */
const SHOWN_PAGES = 7;
type PageItem = number | "gap";

/**
 * The numbered pages: the current one marked (`aria-current`), each other one a button that opens
 * it, and `…` where pages are hidden (`more`: past the last one shown). The current one can take
 * the focus from the screen after a page turn (Documentos, #1033), never by Tab.
 */
function PageNumbers({
  pages,
  current,
  onGo,
  more,
  of,
}: {
  pages: PageItem[];
  current: number;
  onGo: (page: number) => void;
  more?: boolean;
  /** The page count, when known: the current one reads "Página 5 de 12". */
  of?: number;
}) {
  return (
    <ol className="ui-pagination__pages">
      {pages.map((page, index) =>
        page === "gap" ? (
          <li key={`gap-${index}`} className="ui-pagination__gap" aria-hidden="true">
            …
          </li>
        ) : (
          <li key={page}>
            {page === current ? (
              <span className="ui-pagination__page" aria-current="page" tabIndex={-1}>
                <span className="ui-visually-hidden">Página </span>
                {page}
                {of ? <span className="ui-visually-hidden"> de {of}</span> : null}
              </span>
            ) : (
              <button
                type="button"
                className="ui-pagination__page"
                aria-label={`Ir para a página ${page}`}
                onClick={() => onGo(page)}
              >
                {page}
              </button>
            )}
          </li>
        ),
      )}
      {more ? (
        <li className="ui-pagination__gap" aria-hidden="true">
          …
        </li>
      ) : null}
    </ol>
  );
}
/** Anterior/próxima, the same on both pagers. */
function StepButton({
  direction,
  disabled,
  onClick,
}: {
  direction: "previous" | "next";
  disabled: boolean;
  onClick: () => void;
}) {
  return direction === "previous" ? (
    <Button
      size="sm"
      icon="arrowLeft"
      aria-label="Página anterior"
      disabled={disabled}
      onClick={onClick}
    >
      {/* On the phone the word "página" leaves only the eye; the name stays whole. */}
      <span className="ui-pagination__long">Página anterior</span>
      <span className="ui-pagination__short">Anterior</span>
    </Button>
  ) : (
    <Button size="sm" aria-label="Próxima página" disabled={disabled} onClick={onClick}>
      <span className="ui-pagination__long">Próxima página</span>
      <span className="ui-pagination__short">Próxima</span>
      {/* Only where the words give way to the page numbers (`ui-pagination--numbered`). */}
      <Icon name="arrowRight" className="ui-pagination__next-icon" />
    </Button>
  );
}

/**
 * Anterior/próxima sobre uma consulta paginada por cursor, o padrão das listas do console; a
 * lista de documentos, que conhece o total, usa `NumberedPager`. Quem chama guarda o cursor, para que trocar o filtro volte à primeira
 * página. Sem página anterior nem próxima, não aparece.
 *
 * O cursor só conhece as páginas já percorridas: elas viram números, e qualquer uma volta num
 * clique (a primeira inclusive). As páginas adiante só existem depois de pedidas ao servidor.
 * `sticky` prende a barra ao pé da janela enquanto a lista rola; `children` fica à direita
 * (por exemplo, a escolha de quantos itens por página).
 */
export function CursorPager({
  label,
  cursor,
  nextCursor,
  onChange,
  sticky,
  children,
}: {
  label: string;
  cursor: PageCursor;
  nextCursor: string | null;
  onChange: (cursor: PageCursor) => void;
  sticky?: boolean;
  children?: ReactNode;
}) {
  if (!cursor.previous.length && !nextCursor) return null;
  const current = cursor.previous.length + 1;
  // Page n (1-based) starts at previous[n - 1]; the current one is `cursor.current`.
  const goTo = (page: number) =>
    onChange({
      current: cursor.previous[page - 1] ?? null,
      previous: cursor.previous.slice(0, page - 1),
    });
  const pages: PageItem[] =
    current <= SHOWN_PAGES
      ? Array.from({ length: current }, (_, index) => index + 1)
      : [
          1,
          "gap",
          ...Array.from(
            { length: SHOWN_PAGES - 2 },
            (_, index) => current - (SHOWN_PAGES - 3) + index,
          ),
        ];
  return (
    <nav
      aria-label={label}
      className={sticky ? "ui-pagination ui-pagination--sticky" : "ui-pagination"}
    >
      <StepButton
        direction="previous"
        disabled={!cursor.previous.length}
        onClick={() =>
          onChange({
            current: cursor.previous.at(-1) ?? null,
            previous: cursor.previous.slice(0, -1),
          })
        }
      />
      <PageNumbers pages={pages} current={current} onGo={goTo} more={!!nextCursor} />
      <StepButton
        direction="next"
        disabled={!nextCursor}
        onClick={() =>
          onChange({ current: nextCursor, previous: [...cursor.previous, cursor.current] })
        }
      />
      {children ? <div className="ui-pagination__extra">{children}</div> : null}
    </nav>
  );
}

/**
 * The pages shown out of `count`: the first, the last, the current one and its neighbours, in
 * order. `…` stands for two or more hidden pages; a single hidden page is shown instead, since
 * it takes the same room.
 */
export function pageWindow(current: number, count: number): PageItem[] {
  const shown = [1, current - 1, current, current + 1, count]
    .filter((page) => page >= 1 && page <= count)
    .sort((a, b) => a - b)
    .filter((page, index, all) => page !== all[index - 1]);
  const pages: PageItem[] = [];
  for (const page of shown) {
    const previous = pages.at(-1);
    if (typeof previous === "number" && page - previous === 2) pages.push(previous + 1);
    else if (typeof previous === "number" && page - previous > 2) pages.push("gap");
    pages.push(page);
  }
  return pages;
}

/**
 * Anterior/próxima sobre uma lista que conhece o total (#39): mostra a primeira, a última, a atual
 * em destaque e as vizinhas dela, e qualquer uma abre num clique, mesmo as que ainda não foram
 * percorridas. Com uma página só, não aparece. `page` e `onChange` contam de 1; quem chama guarda
 * a página, para que trocar o filtro volte à primeira. `sticky` e `children` como em `CursorPager`.
 */
export function NumberedPager({
  label,
  page,
  pageCount,
  onChange,
  sticky,
  children,
}: {
  label: string;
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  sticky?: boolean;
  children?: ReactNode;
}) {
  if (pageCount <= 1) return null;
  const current = Math.min(Math.max(1, page), pageCount);
  return (
    <nav
      aria-label={label}
      className={`ui-pagination ui-pagination--numbered${sticky ? " ui-pagination--sticky" : ""}`}
    >
      <StepButton
        direction="previous"
        disabled={current === 1}
        onClick={() => onChange(current - 1)}
      />
      <PageNumbers
        pages={pageWindow(current, pageCount)}
        current={current}
        onGo={onChange}
        of={pageCount}
      />
      <StepButton
        direction="next"
        disabled={current === pageCount}
        onClick={() => onChange(current + 1)}
      />
      {children ? <div className="ui-pagination__extra">{children}</div> : null}
    </nav>
  );
}
