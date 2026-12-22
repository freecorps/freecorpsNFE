import { renderToStaticMarkup } from "react-dom/server";
import type { LegalPage } from "./legal-pages";
import { TermsText } from "./terms-text";

/**
 * The text of a legal page inside the static HTML (#711), in place of "Carregando o painel…": the
 * console's scripts sit under /assets/, which robots.txt keeps from crawlers, so a search engine
 * reads only this markup. Whoever opens the page reads the text while the panel downloads; the
 * panel's first render replaces it with the full page (`public-texts.tsx`), which for a replaced
 * version reads the text again (`archived-text.tsx`).
 */
export function legalPageMarkup(page: LegalPage, text: string) {
  return renderToStaticMarkup(
    // The classes of the panel's page (AuthLayout, PublicText): with its stylesheet, the text
    // keeps its place when the panel takes over.
    <div className="auth-page">
      <header className="auth-top">
        <a href="/" className="app-brand" aria-label="Freecorps Fiscal, início">
          <span className="app-mark" aria-hidden="true">
            f
          </span>
          <span>
            freecorps <span className="app-brand__product">fiscal</span>
          </span>
        </a>
      </header>
      <main className="auth-center">
        <div>
          <article className="public-text ui-stack">
            <header className="public-text__header">
              <h1 className="auth-card__title">{page.title}</h1>
              <p className="ui-help">{page.description}</p>
              <nav className="ui-actions" aria-label="Textos legais">
                <a className="ui-link" href="/termos">
                  Termos de uso
                </a>
                <a className="ui-link" href="/privacidade">
                  Política de privacidade
                </a>
              </nav>
            </header>
            <TermsText text={text} />
            <p className="ui-help">
              Versão <code>{page.version}</code>.
            </p>
          </article>
        </div>
      </main>
    </div>,
  );
}
