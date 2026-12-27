import { taskEntryHref } from "../../console-task.ts";
import type { Figure } from "./figures/index.ts";

// Header, footer and shared pieces of the next landing. Static markup only:
// the page must read without JavaScript, and the CSP forbids inline styles.

export const repository = "https://github.com/freecorps/freecorpsNFE";
/** Where the test calls lead: the signup, then the Início on "Integrar meu sistema" (#510). */
export const sandboxEntry = taskEntryHref("integrar");

export function Iso({
  figure,
  label,
  className,
}: {
  figure: Figure;
  label: string;
  className?: string;
}) {
  return (
    <svg
      className={`iso fig-${figure.name}${className ? ` ${className}` : ""}`}
      data-figure={figure.name}
      viewBox={figure.viewBox}
      role="img"
      aria-label={label}
      dangerouslySetInnerHTML={{ __html: figure.svg }}
    />
  );
}

// Glow filters shared by every figure. The region is the element's own box plus
// a margin: a page-sized userSpaceOnUse region made the GPU raster a huge
// offscreen surface for every lit element, every frame it animated.
export function GlowDefs() {
  const region = { x: "-60%", y: "-60%", width: "220%", height: "220%" } as const;
  return (
    <svg className="glow-defs" aria-hidden="true" focusable="false">
      <filter id="iso-glow" {...region}>
        <feGaussianBlur stdDeviation="3.2" result="b" />
        <feMerge>
          <feMergeNode in="b" />
          <feMergeNode in="b" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
      <filter id="iso-soft" {...region}>
        <feGaussianBlur stdDeviation="1.8" result="b" />
        <feMerge>
          <feMergeNode in="b" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
      <filter id="iso-bloom" {...region}>
        <feGaussianBlur stdDeviation="7" />
      </filter>
    </svg>
  );
}

export function Arrow() {
  return (
    <svg className="arrow" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M3 8h10m0 0L9 4m4 4-4 4" />
    </svg>
  );
}

function Mark() {
  return (
    <a className="brand" href="/" aria-label="Freecorps Fiscal, início">
      <span className="brand-mark" aria-hidden="true">
        f.
      </span>
      <span>
        freecorps <span className="brand-light">fiscal</span>
      </span>
    </a>
  );
}

function PublicLinks() {
  return (
    <>
      <a href="#produto">Produto</a>
      <a href="#desenvolvedores">Desenvolvedores</a>
      <a href="#planos">Planos</a>
      <a href="#limites">Limites</a>
      <a href="/docs/">Docs</a>
    </>
  );
}

// Under 960px the links move into a menu (#705). details/summary opens it
// without JavaScript; client.ts only closes it after a link or Escape.
export function Header() {
  return (
    <>
      <a className="skip" href="#conteudo">
        Pular para o conteúdo
      </a>
      <header className="top">
        <div className="top-inner">
          <Mark />
          <nav className="top-nav" aria-label="Navegação pública">
            <PublicLinks />
          </nav>
          <div className="top-actions">
            <a className="nav-login" href="/login">
              Entrar
            </a>
            <a className="btn btn-ghost btn-sm" href={sandboxEntry}>
              Criar conta
            </a>
          </div>
          <details className="top-menu">
            <summary aria-label="Menu">
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
              </svg>
            </summary>
            <nav className="top-menu-panel" aria-label="Navegação pública">
              <PublicLinks />
            </nav>
          </details>
        </div>
      </header>
    </>
  );
}

export function Footer() {
  return (
    <footer className="foot">
      <div className="foot-inner">
        <div className="foot-brand">
          <Mark />
          <p>Captura de NF-e por empresa e emissão de NFS-e nacional por API.</p>
          <p className="foot-account">
            Já tem conta? <a href="/login">Entrar</a>
          </p>
        </div>
        <nav aria-label="Produto">
          <h2>Produto</h2>
          <a href="#produto">Captura e emissão por empresa</a>
          <a href="#ativacao">Como ativar</a>
          <a href="#planos">Planos</a>
          <a href="#limites">Limites</a>
          <a href="/docs/cobertura-nfse">Cobertura de NFS-e</a>
          <a href="/docs/reforma-tributaria">Reforma Tributária</a>
        </nav>
        <nav aria-label="Desenvolvedores">
          <h2>Desenvolvedores</h2>
          <a href="/docs/primeira-chamada">Primeira chamada</a>
          <a href="/docs/contrato">Contrato REST</a>
          <a href="/docs/agentes">Agentes de IA</a>
          <a href="/docs/instalacao">Instalação própria</a>
          <a href="/status">Status do serviço</a>
          <a href={repository}>GitHub</a>
        </nav>
        <nav aria-label="Condições">
          <h2>Condições</h2>
          <a href="/termos">Termos de uso</a>
          <a href="/privacidade">Política de privacidade</a>
          <a href="/docs/ajuda">Ajuda e condições de acesso</a>
          <a href="/docs/licencas">Licenças e distribuição</a>
          <a href="/docs/privacidade-cnpj">Privacidade da consulta CNPJ</a>
        </nav>
      </div>
      <div className="foot-base">
        <small>Freecorps Tecnologia da Informação Ltda. CNPJ 63.113.119/0001-90</small>
        <small>
          Ilustrações feitas com <a href="https://iso-glow.vercel.app">iso-glow</a>.
        </small>
      </div>
    </footer>
  );
}
