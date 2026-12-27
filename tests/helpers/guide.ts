/** The code block of a guide (.mdx) with this title, as the reader copies it. */
export function guideBlock(source: string, title: string): string {
  const blocks = [...source.matchAll(/^```\w+ title="([^"]+)"\r?\n([\s\S]*?)^```$/gm)].filter(
    ([, name]) => name === title,
  );
  if (blocks.length !== 1) throw new Error(`O guia tem ${blocks.length} blocos "${title}"`);
  return blocks[0]![2]!;
}
