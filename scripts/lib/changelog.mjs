// Fragmentos do changelog (#443): cada PR acrescenta um arquivo novo em
// changes/ em vez de editar o topo de "Não publicado" no CHANGELOG.md, e duas
// PRs abertas ao mesmo tempo não conflitam ali. Na publicação,
// `bun run changelog:collect` traz os fragmentos para o CHANGELOG.md.

export const CHANGES_DIR = "changes";
export const UNRELEASED_HEADING = "## Não publicado";

/** Nome de um fragmento: `<slug>.md`, com letras minúsculas, dígitos e hífen. */
export const FRAGMENT_NAME = /^[a-z0-9][a-z0-9-]*\.md$/;

/**
 * Confere um fragmento e devolve o texto sem as quebras das pontas. Cada
 * fragmento é uma ou mais entradas de lista (`- `), no formato da seção.
 * @param {string} name
 * @param {string} text
 */
export function fragmentEntries(name, text) {
  if (!FRAGMENT_NAME.test(name))
    throw new Error(`${CHANGES_DIR}/${name}: o nome precisa ser <slug>.md, em minúsculas`);
  const body = text.replace(/\r\n/g, "\n").trim();
  if (!body.startsWith("- "))
    throw new Error(`${CHANGES_DIR}/${name}: o fragmento começa por uma entrada de lista ("- ")`);
  if (/^#/m.test(body))
    throw new Error(`${CHANGES_DIR}/${name}: o fragmento não tem título, só entradas de lista`);
  return body;
}

/**
 * O CHANGELOG.md com os fragmentos no topo de "Não publicado", na ordem dada
 * (o mais novo primeiro), antes da primeira entrada que já estava lá.
 * @param {string} changelog
 * @param {{ name: string, text: string }[]} fragments
 */
export function collectChangelog(changelog, fragments) {
  if (!fragments.length) return changelog;
  const lines = changelog.split("\n");
  const heading = lines.indexOf(UNRELEASED_HEADING);
  if (heading === -1) throw new Error(`O CHANGELOG.md não tem a seção "${UNRELEASED_HEADING}"`);
  let at = heading + 1;
  // Depois do título vêm a linha em branco e o parágrafo que explica a seção.
  while (at < lines.length && !lines[at].startsWith("- ") && !lines[at].startsWith("## ")) at += 1;
  const entries = fragments.map(({ name, text }) => fragmentEntries(name, text)).join("\n");
  const before = lines.slice(0, at);
  const after = lines.slice(at);
  // A seção vazia, seguida da próxima, ganha a linha em branco que a separa dela.
  const tail = after[0]?.startsWith("## ") ? ["", ...after] : after;
  return [...before, ...entries.split("\n"), ...tail].join("\n");
}
