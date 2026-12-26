import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { repoRoot } from "../../../../scripts/lib/repo-root.mjs";

/** Onde nascem os textos que a pessoa lê: Painel, guias, servidor (com os e-mails) e contrato. */
const sources = [
  "apps/console/src",
  "apps/docs/content",
  "platform/convex",
  "packages/contracts/src",
];

/**
 * Com duas capturas na mesma aba, "captura fiscal" não diz qual (#1246): a da distribuição de NF-e
 * se chama "captura de NF-e". O nome antigo só fica no título dos termos que a empresa aceitou.
 */
const oldName = /(?<!termos da )(?:captura fiscal|capturas fiscais)|captura \$\{[^}]*"fiscal"/i;

it('só o título dos termos ainda diz "captura fiscal"', () => {
  const found = sources.flatMap((source) =>
    readdirSync(join(repoRoot, source), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(tsx?|mdx)$/.test(file) && !/\.test\.|_generated/.test(file))
      .filter((file) =>
        // A frase pode quebrar a linha, também dentro de um comentário.
        oldName.test(
          readFileSync(join(repoRoot, source, file), "utf8").replace(
            /\s+(?:(?:\*|\/\/)\s+)?/g,
            " ",
          ),
        ),
      )
      .map((file) => `${source}/${file.replaceAll("\\", "/")}`),
  );
  expect(found, 'escreva "captura de NF-e", ou diga as duas capturas').toEqual([]);
});
