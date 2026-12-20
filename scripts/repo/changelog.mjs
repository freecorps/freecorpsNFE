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
import { CHANGES_DIR, collectFragments } from "../lib/changelog.mjs";
import { repoRoot } from "../lib/repo-root.mjs";

function collect() {
  const { added, present } = collectFragments(repoRoot);
  if (!added.length && !present.length)
    console.log(`${CHANGES_DIR}/ não tem fragmentos; nada a trazer`);
  if (added.length)
    console.log(`CHANGELOG.md: ${added.length} fragmento(s) trazido(s) de ${CHANGES_DIR}/`);
  if (present.length)
    console.log(
      `${CHANGES_DIR}/: ${present.length} fragmento(s) já estavam no CHANGELOG.md e só foram apagados: ${present.join(", ")}`,
    );
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === "collect" && !args.length) collect();
  else throw new Error("Uso: node scripts/repo/changelog.mjs collect");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
