import type { ReactNode } from "react";

// The archived legal texts as React (#428), apart from the pages: the console build renders them
// in Node too, into the static HTML of /termos and /privacidade (site-plugin.ts, #711), where
// `import.meta.glob` and the router do not exist.

export type Block =
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; items: string[] };
/**
 * The archived texts use paragraphs, one per line, lists of "- " items and, in the longer ones
 * (terms of use, privacy policy), section titles: a block of one line "## Title". Anything else
 * (another title level, emphasis, a link, an indented line) would show here as raw marks, so it
 * throws: the tests read every archived file through this function.
 */
export function termsBlocks(text: string): Block[] {
  return text
    .trimEnd()
    .split(/\n{2,}/)
    .map((block) => {
      const heading = /^## ([^\s#*_`<>[\]][^\n#*_`<>[\]]*)$/.exec(block);
      if (heading) return { kind: "heading", text: heading[1]! };
      const lines = block.split("\n");
      const unsupported = lines.find((line) => /^\s|^#|^\d+[.)]\s|[*_`<>[\]]/.test(line));
      if (unsupported !== undefined)
        throw new Error(`Termos com marcação não suportada: ${unsupported}`);
      const items = lines.filter((line) => line.startsWith("- "));
      if (items.length === lines.length)
        return { kind: "list", items: items.map((line) => line.slice(2)) };
      if (items.length) throw new Error(`Lista misturada com parágrafo: ${block}`);
      return { kind: "paragraph", text: lines.join(" ") };
    });
}

/**
 * The text of the terms; a paragraph that opens a list stays with it, as one lead. Its headings
 * are level 2 on a page of their own; inside a section (the creation form), one level below it,
 * so the text does not join the page's own outline (#658).
 */
export function TermsText({ text, headingLevel = 2 }: { text: string; headingLevel?: 2 | 3 }) {
  const blocks = termsBlocks(text);
  const shown: ReactNode[] = [];
  const Title = `h${headingLevel}` as const;
  const render = (block: Block, key: number) =>
    block.kind === "heading" ? (
      <Title key={key} className="capture-terms__heading">
        {block.text}
      </Title>
    ) : block.kind === "paragraph" ? (
      <p key={key}>{block.text}</p>
    ) : (
      <ul key={key}>
        {block.items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    );
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!,
      next = blocks[i + 1];
    if (block.kind === "paragraph" && next?.kind === "list") {
      shown.push(
        <div className="capture-terms__lead" key={i}>
          {render(block, 0)}
          {render(next, 1)}
        </div>,
      );
      i++;
    } else shown.push(render(block, i));
  }
  return <div className="capture-terms">{shown}</div>;
}
