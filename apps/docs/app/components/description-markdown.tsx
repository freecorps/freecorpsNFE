import type { ReactNode } from "react";
import { descriptionParagraphs } from "../lib/description-markdown.ts";

// The Markdown of the contract's descriptions on the API reference pages, in
// place of the library's (remark, GFM and hast-to-jsx, about 40 KB compressed
// in the browser bundle; vite.config.ts leaves them out). The descriptions of
// docs/v1.0/openapi.json are paragraphs with `code` spans, and this renders
// exactly that, with the markup remark gives (description-markdown.test.ts
// compares both on every description of the contract).
// A description with a link, emphasis, a list or an entity stops the build
// (lib/description-markdown.ts) instead of reaching the page as raw text.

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
