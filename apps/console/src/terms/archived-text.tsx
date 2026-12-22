import { useEffect, useRef, useState } from "react";
import { focusLost } from "../lib/screen";
import { Button } from "../ui/button";
import { Callout, SkeletonBlock } from "../ui/layout";
import { TermsText } from "./terms-text";

/**
 * The replaced versions of the public legal texts, which the console's code does not carry: each
 * is the archived file itself, emitted under /assets/ by its content hash and read only when its
 * page opens. An archived text never changes, so its address is the same in every build, and a
 * tab open since an earlier deploy still finds it.
 *
 * What stays in the code is what nobody should wait for: the terms in effect, which are the ones a
 * person accepts (`terms-of-use.tsx`), and the policies in force or announced (`public-texts.tsx`).
 * The names excluded here are the ones included there, literal because `import.meta.glob` takes
 * nothing else; `archived-text.test.tsx` says which they must be when a version is published.
 */
const urls = import.meta.glob<string>(
  [
    "../../../../docs/termos/arquivo/{termos-de-uso,politica-de-privacidade}-*.md",
    "!../../../../docs/termos/arquivo/termos-de-uso-2026-12-13.md",
    "!../../../../docs/termos/arquivo/politica-de-privacidade-2026-{11-09,12-*}.md",
  ],
  { query: "?url", import: "default", eager: true },
);
export const archivedTextUrls: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(urls).map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1, -3), url]),
);

const READ_TIMEOUT_MS = 20_000;

/**
 * The archived text, or an error: only bytes with the SHA-256 the server registers are a text.
 * Anything else that answers 200 (a proxy's page, a file cut short) is never shown. A retry goes
 * past the browser's copy, which /assets/ keeps for a year.
 */
async function readArchivedText(url: string, sha256: string, retry: boolean) {
  const response = await fetch(url, {
    cache: retry ? "reload" : "default",
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Archived text answered ${response.status}`);
  const bytes = await response.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("") !== sha256)
    throw new Error("Archived text with another hash");
  return new TextDecoder().decode(bytes);
}

/** A replaced version's text in its page: loading, the text, or why it is not here and a retry. */
export function ArchivedText({ url, sha256 }: { url: string; sha256: string }) {
  const [text, setText] = useState<string | null>(null),
    [attempt, setAttempt] = useState(0),
    // The attempts that failed; the current one is still reading while it is ahead of them.
    [failures, setFailures] = useState(0);
  const region = useRef<HTMLDivElement>(null),
    button = useRef<HTMLButtonElement>(null);
  // Synchronizes with the network: one read per attempt, forgotten if the page leaves first.
  useEffect(() => {
    let left = false;
    readArchivedText(url, sha256, attempt > 0).then(
      (read) => {
        if (!left) setText(read);
      },
      () => {
        if (!left) setFailures(attempt + 1);
      },
    );
    return () => {
      left = true;
    };
  }, [url, sha256, attempt]);
  // A retry disables its button, which drops the focus: it goes to the text, or back to the button.
  useEffect(() => {
    if (attempt > 0 && focusLost()) (text === null ? button : region).current?.focus();
  }, [text, failures, attempt]);
  const reading = attempt >= failures;
  return (
    <div ref={region} tabIndex={-1}>
      <span role="status" className="ui-visually-hidden">
        {text === null ? "" : "Texto carregado."}
      </span>
      {text !== null ? (
        <TermsText text={text} />
      ) : failures === 0 ? (
        <SkeletonBlock label="Carregando o texto desta versão…" lines={8} />
      ) : (
        <Callout
          tone="danger"
          actions={
            <Button
              ref={button}
              loading={reading}
              loadingLabel="Carregando…"
              onClick={() => setAttempt(failures)}
            >
              Tentar de novo
            </Button>
          }
        >
          {/* Another node per failure, so that a second one is announced like the first. */}
          <p role="alert" key={failures}>
            Não foi possível carregar o texto desta versão. Confira sua conexão e tente de novo. Se
            continuar assim, recarregue a página.
          </p>
        </Callout>
      )}
    </div>
  );
}
