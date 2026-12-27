import { describe, expect, it } from "vite-plus/test";
import { parseNfeModel, processNfe } from "./src/index";
import { LIMITS, decodeXml } from "./src/xml";
import { unsignedNfe } from "./tests/danfeFixtures";

const encode = (xml: string) => new TextEncoder().encode(xml);
// O limite de bytes cheio de um trecho repetido, dentro de `<a>…</a>`.
const flood = (piece: string) =>
  `<a>${piece.repeat(Math.floor((LIMITS.bytes - 7) / encode(piece).byteLength))}</a>`;

it("ignores tags inside comments and CDATA on import", () => {
  const hidden = "<a>".repeat(LIMITS.depth + 1);
  const xml = `<r><!--${hidden}<![CDATA[--><![CDATA[${hidden}<!--]]><x/></r>`;
  expect(decodeXml(encode(xml))).toBe(xml);
});

// Informações complementares podem trazer texto assim (#1382).
it("reads an invoice that cites a DTD and an instruction in a comment and in CDATA", () => {
  const cited = `<!DOCTYPE a [<!ENTITY e "x">]> <?example?>`;
  const xml = unsignedNfe()
    .replace("<infNFe ", `<!-- ${cited} --><infNFe `)
    .replace(/<natOp>[^<]*/, `<natOp><![CDATA[${cited}]]>`);
  const { document } = parseNfeModel(encode(xml), "synthetic");
  expect(document).toMatchObject({ kind: "invoice", operation: cited });
});

describe.each([
  ["<!DOCTYPE a>", "XML_UNSAFE"],
  ['<!doctype a [<!ENTITY e "x">]>', "XML_UNSAFE"],
  ['<! ENTITY e "x">', "XML_UNSAFE"],
  ["<?example?>", "XML_PROCESSING_INSTRUCTION_UNSUPPORTED"],
  ["<?xml-stylesheet href='x'?>", "XML_PROCESSING_INSTRUCTION_UNSUPPORTED"],
])("real markup %s", (markup, code) => {
  it.each([
    ["alone", markup],
    ["between closed sections", `<!-- a -->${markup}<!-- b -->`],
    ["after a comment that quotes CDATA", `<!--<![CDATA[-->${markup}<!--]]>-->`],
    ["after an empty comment", `<!---->${markup}<!---->`],
    ["after a stray comment end", `-->${markup}<!--`],
    ["after a misspelled CDATA", `<![cdata[${markup}]]>`, "XML_UNSAFE"],
    ["after a comment closed late", `<!-->${markup}-->${markup}`],
    ["after an unclosed comment", `<!-- ${markup}`, "XML_MALFORMED"],
    ["after an unclosed CDATA", `<![CDATA[${markup}`, "XML_MALFORMED"],
  ])("is refused %s", (_label, body, expected = code) => {
    for (const xml of [`${body}<a/>`, `<a>${body}</a>`])
      expect(() => decodeXml(encode(xml))).toThrow(expect.objectContaining({ code: expected }));
  });
});

// Com o regex que recomeçava em cada `<` depois de uma falha, esses arquivos no
// limite de bytes ocupavam a importação por minutos; o custo linear foi medido
// na PR, não aqui. Aqui fica o desfecho nas duas entradas: a recusa na
// primeira abertura sem fechamento.
describe.each([
  ["comments", "<!--"],
  ["attribute values", '<b x="'],
])("a flood of unclosed %s", (_label, piece) => {
  const xml = flood(piece);
  it("is rejected as malformed on import", () => {
    expect(encode(xml).byteLength).toBeLessThanOrEqual(LIMITS.bytes);
    expect(() => decodeXml(encode(xml))).toThrow(
      expect.objectContaining({ code: "XML_MALFORMED" }),
    );
    expect(processNfe(encode(xml)).checks.parsing.code).toBe("XML_MALFORMED");
  });
});
