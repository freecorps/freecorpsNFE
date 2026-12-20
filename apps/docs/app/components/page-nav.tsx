import Link from "fumadocs-core/link";
import { formatIsoDate } from "../../../../packages/fiscal-core/src/display.ts";

export type Neighbour = { name: string; url: string } | null;

// End of every page: when the guide last changed and the previous and next pages of
// the menu. Fumadocs' own footer drew the two links as unlabelled cards, with the
// page description where "Anterior" and "Próxima" should be; here they are a named
// navigation landmark with rel="prev" and rel="next" (#707).
export function PageNav({
  previous,
  next,
  updated,
}: {
  previous: Neighbour;
  next: Neighbour;
  updated: string | null;
}) {
  return (
    <footer className="page-end">
      {updated ? (
        <p className="page-updated">
          Atualizado em <time dateTime={updated}>{formatIsoDate(updated)}</time>
        </p>
      ) : null}
      {previous || next ? (
        <nav className="page-nav" aria-label="Páginas anterior e próxima">
          {previous ? (
            <Link href={previous.url} rel="prev" className="page-nav__link">
              <span className="page-nav__label">Anterior</span>
              <span className="page-nav__title">{previous.name}</span>
            </Link>
          ) : null}
          {next ? (
            <Link href={next.url} rel="next" className="page-nav__link page-nav__link--next">
              <span className="page-nav__label">Próxima</span>
              <span className="page-nav__title">{next.name}</span>
            </Link>
          ) : null}
        </nav>
      ) : null}
    </footer>
  );
}
