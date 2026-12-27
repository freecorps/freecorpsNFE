export type MarkupLimits = {
  readonly depth: number;
  readonly nodes: number;
  /** Acusa a instrução de processamento que não é a declaração `<?xml …?>`. */
  readonly refuseInstructions?: boolean;
};

/**
 * Conta profundidade e elementos antes de um parser tocar o XML, numa passada
 * só. Comentários, CDATA e instruções de processamento não contam. Cada
 * caractere é lido uma vez: um regex que recomeçava em cada `<` depois de uma
 * falha ficava quadrático com milhares de aberturas sem fechamento ou de aspas
 * abertas.
 *
 * Devolve `"malformed"` para o que nenhum XML bem formado tem (seção ou tag sem
 * fechamento, `<` dentro de tag fora de aspas, tag sem nome), `"limit"` quando
 * a profundidade ou o número de elementos passa do limite e `"declaration"` em
 * qualquer outro `<!`: num XML bem formado, só a DTD o tem, e o mesmo texto num
 * comentário ou CDATA não conta. `"instruction"` só sai com `refuseInstructions`.
 */
export function scanMarkup(
  xml: string,
  limits: MarkupLimits,
): "malformed" | "limit" | "declaration" | "instruction" | null {
  let depth = 0,
    nodes = 0;
  for (let at = xml.indexOf("<"); at >= 0;) {
    let end: number;
    if (xml.startsWith("<!--", at)) {
      end = sectionEnd(xml, at + 4, "-->");
    } else if (xml.startsWith("<![CDATA[", at)) {
      end = sectionEnd(xml, at + 9, "]]>");
    } else if (xml[at + 1] === "?") {
      if (limits.refuseInstructions && !/^xml\s/i.test(xml.slice(at + 2, at + 6)))
        return "instruction";
      // A instrução de processamento termina no primeiro `?>`, como no parser:
      // um `<` ou `<!--` dentro dela não é tag nem comentário.
      end = sectionEnd(xml, at + 2, "?>");
    } else if (xml[at + 1] === "!") {
      return "declaration";
    } else {
      const closing = xml[at + 1] === "/";
      end = tagEnd(xml, closing ? at + 2 : at + 1);
      if (end < 0) return "malformed";
      if (closing) depth--;
      else {
        nodes++;
        if (xml[end - 2] !== "/") depth++;
      }
      if (depth > limits.depth || nodes > limits.nodes) return "limit";
    }
    if (end < 0) return "malformed";
    at = xml.indexOf("<", end);
  }
  return null;
}

function sectionEnd(xml: string, from: number, close: string): number {
  const at = xml.indexOf(close, from);
  return at < 0 ? -1 : at + close.length;
}

// Posição logo depois do `>` da tag cujo nome começa em `from`, ou -1.
function tagEnd(xml: string, from: number): number {
  // Só os quatro espaços do XML: o `\s` do JS inclui U+FEFF e U+1680, que podem
  // começar um nome de elemento.
  if (from >= xml.length || /[ \t\r\n<>!?/]/u.test(xml[from]!)) return -1;
  for (let at = from + 1; at < xml.length; at++) {
    const c = xml[at];
    if (c === ">") return at + 1;
    if (c === "<") return -1;
    if (c === '"' || c === "'") {
      at = xml.indexOf(c, at + 1);
      if (at < 0) return -1;
    }
  }
  return -1;
}
