// Traz os fragmentos de changes/ para o topo de "Não publicado" no
// CHANGELOG.md e apaga os fragmentos trazidos (docs/operacao/release.md).
//
//   node scripts/repo/changelog.mjs collect   (bun run changelog:collect)
//
// Só apaga os fragmentos depois de gravar o CHANGELOG.md; se apagar falhar no
// meio, rodar de novo não duplica as entradas que já entraram.
//
// Ordem: o fragmento mais novo primeiro, pela data do commit que o criou; um
// fragmento ainda sem commit vem antes de todos. Regras em
// scripts/lib/changelog.mjs.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHANGES_DIR, collectChangelog, fragmentFiles, newestFirst } from "../lib/changelog.mjs";
import { repoRoot } from "../lib/repo-root.mjs";

/** Segundos desde a época do commit que criou o arquivo, ou infinito sem commit. */
function addedAt(path) {
  const out = execFileSync(
    "git",
    ["log", "--diff-filter=A", "--follow", "--format=%ct", "-1", "--", path],
    { cwd: repoRoot, encoding: "utf8" },
  ).trim();
  return out ? Number(out) : Number.POSITIVE_INFINITY;
}

function collect() {
  const names = fragmentFiles(readdirSync(join(repoRoot, CHANGES_DIR)));
  if (!names.length) {
    console.log(`${CHANGES_DIR}/ não tem fragmentos; nada a trazer`);
    return;
  }
  const fragments = newestFirst(
    names.map((name) => ({
      name,
      text: readFileSync(join(repoRoot, CHANGES_DIR, name), "utf8"),
      at: addedAt(`${CHANGES_DIR}/${name}`),
    })),
  );
  const file = join(repoRoot, "CHANGELOG.md");
  writeFileSync(file, collectChangelog(readFileSync(file, "utf8"), fragments));
  for (const { name } of fragments) rmSync(join(repoRoot, CHANGES_DIR, name));
  console.log(`CHANGELOG.md: ${fragments.length} fragmento(s) trazido(s) de ${CHANGES_DIR}/`);
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === "collect" && !args.length) collect();
  else throw new Error("Uso: node scripts/repo/changelog.mjs collect");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
