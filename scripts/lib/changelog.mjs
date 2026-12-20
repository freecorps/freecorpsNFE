// Fragmentos do changelog (#443): cada PR acrescenta um arquivo novo em
// changes/ em vez de editar o topo de "Não publicado" no CHANGELOG.md, e duas
// PRs abertas ao mesmo tempo não conflitam ali. Na publicação,
// `bun run changelog:collect` traz os fragmentos para o CHANGELOG.md.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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
 * Os arquivos de changes/ que a coleta lê: todos, menos o README.md e os
 * arquivos ocultos (`.DS_Store`, `.gitkeep`). Um nome fora do padrão continua
 * na lista para a coleta recusá-lo, em vez de deixar a entrada para trás calada.
 * @param {string[]} names
 */
export function fragmentFiles(names) {
  return names.filter((name) => name !== "README.md" && !name.startsWith("."));
}

/**
 * Fragmentos do mais novo para o mais antigo, pela data (segundos) do commit
 * que criou cada um; um fragmento sem commit (`at` infinito) vem antes de
 * todos, e o empate segue o nome.
 * @template {{ name: string, at: number }} T
 * @param {T[]} fragments
 * @returns {T[]}
 */
export function newestFirst(fragments) {
  return [...fragments].sort((a, b) =>
    a.at === b.at ? a.name.localeCompare(b.name) : b.at - a.at,
  );
}

/**
 * As linhas do CHANGELOG.md e onde fica "Não publicado": o título e o fim da
 * seção (o próximo título `## ` ou o fim do arquivo).
 * @param {string} changelog
 */
function unreleased(changelog) {
  const lines = changelog.split("\n");
  const heading = lines.indexOf(UNRELEASED_HEADING);
  if (heading === -1) throw new Error(`O CHANGELOG.md não tem a seção "${UNRELEASED_HEADING}"`);
  let end = heading + 1;
  while (end < lines.length && !lines[end].startsWith("## ")) end += 1;
  return { lines, heading, entries: listEntries(lines.slice(heading + 1, end).join("\n")) };
}

/**
 * O CHANGELOG.md com as entradas dos fragmentos no topo de "Não publicado", na
 * ordem dada (o mais novo primeiro), antes da primeira entrada que já estava
 * lá. Entra cada entrada que a seção ainda não tem inteira, uma vez: repetir a
 * coleta depois de uma falha ao apagar os fragmentos não duplica nada, e uma
 * entrada igual à de uma versão já publicada entra de novo.
 * @param {string} changelog
 * @param {{ name: string, text: string }[]} fragments
 */
export function collectChangelog(changelog, fragments) {
  if (!fragments.length) return changelog;
  const { lines, heading, entries } = unreleased(changelog);
  const seen = new Set(entries);
  /** @type {string[]} */
  const pending = [];
  for (const { name, text } of fragments)
    for (const entry of listEntries(fragmentEntries(name, text)))
      if (!seen.has(entry)) {
        seen.add(entry);
        pending.push(entry);
      }
  if (!pending.length) return changelog;
  let at = heading + 1;
  // Depois do título vêm a linha em branco e o parágrafo que explica a seção.
  while (at < lines.length && !lines[at].startsWith("- ") && !lines[at].startsWith("## ")) at += 1;
  const before = lines.slice(0, at);
  const after = lines.slice(at);
  // A seção vazia, seguida da próxima, ganha a linha em branco que a separa dela.
  const tail = after[0]?.startsWith("## ") ? ["", ...after] : after;
  return [...before, ...pending.join("\n").split("\n"), ...tail].join("\n");
}

/**
 * O fragmento já está em "Não publicado": cada entrada dele aparece inteira lá.
 * @param {string} changelog
 * @param {{ name: string, text: string }} fragment
 */
export function alreadyCollected(changelog, { name, text }) {
  const present = new Set(unreleased(changelog).entries);
  return listEntries(fragmentEntries(name, text)).every((entry) => present.has(entry));
}

/**
 * Cada entrada de lista do texto, inteira: a linha que começa por `- ` e as
 * linhas recuadas que a continuam. Comparar entradas inteiras, e não trechos,
 * evita tomar `- Ajusta o login.` por já presente quando o arquivo tem
 * `- Ajusta o login. (#12)`.
 * @param {string} text
 */
export function listEntries(text) {
  /** @type {string[]} */
  const entries = [];
  let open = false;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("- ")) {
      entries.push(line);
      open = true;
    } else if (open && /^\s+\S/.test(line)) entries[entries.length - 1] += `\n${line}`;
    // Linha em branco não fecha a entrada; texto sem recuo (título, parágrafo) fecha.
    else if (line.trim()) open = false;
  }
  return entries;
}

/** Segundos desde a época do commit que criou o arquivo, ou infinito sem commit. */
export function addedAt(root, path) {
  const out = execFileSync(
    "git",
    ["log", "--diff-filter=A", "--follow", "--format=%ct", "-1", "--", path],
    { cwd: root, encoding: "utf8" },
  ).trim();
  return out ? Number(out) : Number.POSITIVE_INFINITY;
}

/**
 * Traz os fragmentos de `<root>/changes/` para o CHANGELOG.md e os apaga só
 * depois de gravá-lo. Devolve, do mais novo ao mais antigo, os nomes que
 * entraram (`added`) e os que já estavam no arquivo e só foram apagados
 * (`present`), como depois de uma coleta que falhou ao apagar.
 * @param {string} root
 */
export function collectFragments(root) {
  const names = fragmentFiles(readdirSync(join(root, CHANGES_DIR)));
  // Confere todos antes de consultar o Git: um fragmento inválido para tudo, sem gravar nada.
  const read = names.map((name) => {
    const text = readFileSync(join(root, CHANGES_DIR, name), "utf8");
    fragmentEntries(name, text);
    return { name, text };
  });
  const fragments = newestFirst(
    read.map((fragment) => ({ ...fragment, at: addedAt(root, `${CHANGES_DIR}/${fragment.name}`) })),
  );
  const file = join(root, "CHANGELOG.md");
  const changelog = readFileSync(file, "utf8");
  const present = fragments.filter((fragment) => alreadyCollected(changelog, fragment));
  if (fragments.length > present.length)
    writeFileSync(file, collectChangelog(changelog, fragments));
  for (const { name } of fragments) rmSync(join(root, CHANGES_DIR, name));
  return {
    added: fragments.filter((fragment) => !present.includes(fragment)).map(({ name }) => name),
    present: present.map(({ name }) => name),
  };
}
