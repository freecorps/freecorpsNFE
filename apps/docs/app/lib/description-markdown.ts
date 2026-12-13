// The contract's descriptions as paragraphs of text and `code` spans, the only
// Markdown they use, for components/description-markdown.tsx; and the check
// that keeps it so, run by scripts/build.mjs (contractProblem) over every description of
// docs/v1.0/openapi.json before the build (plain Node: no JSX here). Most
// descriptions render only in the browser, when a reader opens a nested type,
// so the check covers the whole contract, not the pages the prerender visits.

export type Inline = string | { code: string };

const codeSpan = /`([^`]+)`/;

/** The paragraphs of a description, each a run of text and code spans. */
export function descriptionParagraphs(md: string): Inline[][] {
  return md
    .trim()
    .split(/\n{2,}/)
    .map((paragraph) => {
      const parts: Inline[] = [];
      let rest = paragraph;
      for (let match = codeSpan.exec(rest); match; match = codeSpan.exec(rest)) {
        parts.push(rest.slice(0, match.index));
        let code = match[1]!.replaceAll("\n", " ");
        // CommonMark strips one space from each side of a span padded on both.
        if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1);
        parts.push({ code });
        rest = rest.slice(match.index + match[0].length);
      }
      parts.push(rest);
      return parts.filter((part) => part !== "");
    });
}

// What remark would read as more than text, outside code spans. Literal for
// GFM, and so allowed: `#` inside a line, `_` inside a word (DANFE_UNAVAILABLE)
// and `@` without an e-mail around it (gPgto/@nPag).
const block = /^[ \t]*(?:[-+=>]+|\d+[.)]|#{1,6})(?:[ \t]|$)/m;
const inline = [
  /[*[\]<>|\\~&]/,
  /https?:|www\./,
  /(?:^|[^\p{L}\p{N}])_|_(?:$|[^\p{L}\p{N}])/u,
  /[\w.+-]@[\w-]+\.[\w-]/,
];

/** Why a description needs more than this renderer, or null when it does not. */
export function markdownProblem(md: string): string | null {
  if (/[ \t]\n|\n[ \t]/.test(md)) return "espaço em volta de quebra de linha";
  for (const paragraph of descriptionParagraphs(md)) {
    const text = paragraph.filter((part) => typeof part === "string").join("\u0000");
    if (block.test(text)) return "bloco";
    // Double backticks and fences make spans this renderer does not split.
    if (text.includes("`")) return "crase fora de código";
    if (inline.some((pattern) => pattern.test(text))) return "marcação em linha";
  }
  return null;
}

type Operation = { callbacks?: unknown; security?: unknown[]; [key: string]: unknown };
type Contract = { paths?: Record<string, Record<string, Operation>>; security?: unknown[] };

/**
 * Why the contract needs more than the reference renders, or null when it
 * does not. Besides the descriptions, what the reference leaves out of its
 * bundle (vite.config.ts, `openapiSubstitutes`) must stay out of the contract:
 * callbacks open a dialog, and alternative ways to authenticate get a select
 * named for a union's variant (components/native-controls.tsx).
 */
export function contractProblem(contract: Contract): string | null {
  for (const [path, methods] of Object.entries(contract.paths ?? {}))
    for (const [method, operation] of Object.entries(methods)) {
      if (operation.callbacks)
        return `Callbacks sem interface na referência da API: ${method} ${path}`;
      if ((operation.security ?? contract.security ?? []).length > 1)
        return `Mais de uma forma de autenticação na referência da API: ${method} ${path}`;
    }
  const descriptions = new Set<string>();
  (function collect(value: unknown) {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object")
      for (const [key, item] of Object.entries(value))
        if (key === "description" && typeof item === "string") descriptions.add(item);
        else collect(item);
  })(contract);
  for (const md of descriptions) {
    const problem = markdownProblem(md);
    if (problem)
      return `Descrição de docs/v1.0/openapi.json com Markdown além de parágrafo e código (${problem}): ${JSON.stringify(md)}. Amplie apps/docs/app/lib/description-markdown.ts.`;
  }
  return null;
}
