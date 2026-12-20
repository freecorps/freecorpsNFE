// Colours for the code of the API reference's example column: the curl and
// fetch requests the generators write and the JSON responses. The three are
// generated, regular text, so a tokenizer of a few patterns paints them in the
// classes of code-theme.ts (app.css, .tk-<hex>) where Shiki cost the page its
// core, the regex engine and the grammars, about 65 KB compressed in seven
// requests. It runs the same in the prerender and in the browser, so the
// highlighted HTML hydrates as is. Guides keep Shiki at build time.

export type Token = { text: string; className?: string };

const tk = {
  comment: "tk-6e8277",
  keyword: "tk-d4f36e",
  punctuation: "tk-7f948a",
  string: "tk-b9d8c4",
  constant: "tk-efffbe",
  fn: "tk-e6eee8",
  property: "tk-b4c7bb",
  variable: "tk-cfdcd3",
} as const;

const keywords = new Set([
  "const",
  "let",
  "var",
  "await",
  "async",
  "new",
  "return",
  "function",
  "if",
  "else",
  "throw",
]);
const constants = new Set(["true", "false", "null", "undefined"]);

// One alternation per language; the first group that matches names the token.
const patterns = {
  json: /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])/g,
  js: /(\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)(\s*:)?|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)(\s*\()?(\s*:)?|([{}[\]();,.:=+\-*/<>!?&|]+)/g,
  // No lookbehind: Safari before 16.4 rejects it, and the whole chunk with it.
  bash: /(#[^\n]*)|("(?:[^"\\]|\\.)*"|'[^']*')|(\s)(--?[A-Za-z][\w-]*)|(^|\n)(\s*)([A-Za-z_][\w.-]*)|(\\$|\\(?=\n))/g,
};

function language(lang: string): keyof typeof patterns | null {
  if (lang === "json") return "json";
  if (["js", "javascript", "ts", "typescript"].includes(lang)) return "js";
  if (["bash", "sh", "shell", "shellscript", "curl"].includes(lang)) return "bash";
  return null;
}

function classify(kind: keyof typeof patterns, match: RegExpExecArray): Token[] {
  const [whole, ...groups] = match;
  if (kind === "json") {
    const [string, colon, number, constant, punctuation] = groups;
    if (string !== undefined)
      return colon
        ? [
            { text: string, className: tk.property },
            { text: colon, className: tk.punctuation },
          ]
        : [{ text: string, className: tk.string }];
    if (number !== undefined) return [{ text: number, className: tk.constant }];
    if (constant !== undefined) return [{ text: constant, className: tk.constant }];
    return [{ text: punctuation ?? whole, className: tk.punctuation }];
  }
  if (kind === "js") {
    const [comment, string, stringColon, number, word, call, wordColon, punctuation] = groups;
    if (comment !== undefined) return [{ text: comment, className: tk.comment }];
    if (string !== undefined)
      return stringColon
        ? [
            { text: string, className: tk.property },
            { text: stringColon, className: tk.punctuation },
          ]
        : [{ text: string, className: tk.string }];
    if (number !== undefined) return [{ text: number, className: tk.constant }];
    if (word !== undefined) {
      const className = keywords.has(word)
        ? tk.keyword
        : constants.has(word)
          ? tk.constant
          : call
            ? tk.fn
            : wordColon
              ? tk.property
              : tk.variable;
      const tail = `${call ?? ""}${wordColon ?? ""}`;
      return tail
        ? [
            { text: word, className },
            { text: tail, className: tk.punctuation },
          ]
        : [{ text: word, className }];
    }
    return [{ text: punctuation ?? whole, className: tk.punctuation }];
  }
  const [comment, string, space, flag, lineStart, indent, command, continuation] = groups;
  if (comment !== undefined) return [{ text: comment, className: tk.comment }];
  if (string !== undefined) return [{ text: string, className: tk.string }];
  if (flag !== undefined) return [{ text: space ?? "" }, { text: flag, className: tk.constant }];
  if (command !== undefined)
    return [{ text: `${lineStart ?? ""}${indent ?? ""}` }, { text: command, className: tk.fn }];
  return [{ text: continuation ?? whole, className: tk.punctuation }];
}

/** The code in lines of tokens; a language it does not know comes back as plain text. */
export function highlightExample(code: string, lang: string): Token[][] {
  const kind = language(lang);
  const tokens: Token[] = [];
  if (kind) {
    const pattern = new RegExp(patterns[kind].source, "g");
    let last = 0;
    for (let match = pattern.exec(code); match; match = pattern.exec(code)) {
      if (match[0] === "") {
        pattern.lastIndex++;
        continue;
      }
      if (match.index > last) tokens.push({ text: code.slice(last, match.index) });
      tokens.push(...classify(kind, match));
      last = match.index + match[0].length;
    }
    if (last < code.length) tokens.push({ text: code.slice(last) });
  } else tokens.push({ text: code });

  // Split at line breaks, keeping each token's class on both sides.
  const lines: Token[][] = [[]];
  for (const token of tokens) {
    const parts = token.text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines.at(-1)!.push({ text: part, className: token.className });
    });
  }
  return lines;
}
