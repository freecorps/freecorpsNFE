import type { ReactNode } from "react";
import { errorCode } from "../lib/errors";
import { ErrorBoundary } from "../lib/route-errors";
import { Button } from "../ui/button";
import { Callout } from "../ui/layout";

/** The server refused the read for now (`contentRead.spend`): waiting solves it, reloading not. */
export function ReadLimited({ onRetry }: { onRetry: () => void }) {
  return (
    <Callout
      tone="warning"
      role="alert"
      title="Muitas consultas em um minuto"
      actions={<Button onClick={onRetry}>Tentar novamente</Button>}
    >
      Você chegou ao limite de consultas ao conteúdo de documentos e importações. Aguarde um minuto
      e tente novamente. Nada foi alterado.
    </Callout>
  );
}
/**
 * Keeps the refusal in the place of the part that reads (`useContent`), so the document or the
 * import around it stays on screen. Any other failure goes on to the page's error.
 */
export function ReadLimit({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary
      fallback={(error, reset) => {
        if (errorCode(error) !== "RATE_LIMITED") throw error;
        return <ReadLimited onRetry={reset} />;
      }}
    >
      {children}
    </ErrorBoundary>
  );
}
