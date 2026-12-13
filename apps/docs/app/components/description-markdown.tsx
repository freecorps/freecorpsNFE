import type { ReactNode } from "react";

// The Markdown of the contract's descriptions on the API reference pages, in
// place of the library's (remark, GFM and hast-to-jsx, about 40 KB compressed
// in the browser bundle; vite.config.ts leaves them out). The descriptions of
// docs/v1.0/openapi.json are paragraphs with `code` spans, and this renders
// exactly that, with the markup remark gives (description-markdown.test.ts
// compares both on every description of the contract).
//
// Most descriptions render only in the browser, when a reader opens a nested
// type, so the check runs at build time over the whole contract
// (openapi.server.ts, `markdownProblem`), not here: a description with a link,
// emphasis, a list or an entity stops the build instead of reaching the page
// as raw text.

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
    if (inline.some((pattern) => pattern.test(text))) return "marcação em linha";
  }
  return null;
}

export function DescriptionMarkdown({ md }: { md: string }): ReactNode {
  // A line break between paragraphs, as remark-rehype leaves it.
  return descriptionParagraphs(md).flatMap((parts, index) => [
    index > 0 ? "\n" : null,
    <p key={index}>
      {parts.map((part, at) =>
        typeof part === "string" ? part : <code key={at}>{part.code}</code>,
      )}
    </p>,
  ]);
}
