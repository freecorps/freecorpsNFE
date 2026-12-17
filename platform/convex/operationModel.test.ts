import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vite-plus/test";

/**
 * O modelo TLA+ do ciclo da operação (.agents/skills/verify-operations-formal) descreve estas
 * funções. Cada uma tem no manifesto o SHA-256 do texto revisado contra o modelo, com os
 * espaços colapsados: mudou a função, o teste falha até alguém conferir a ação do modelo,
 * rodar o check e gravar o hash novo (roteiro em SKILL.md, "Depois de mudar o código").
 */
const root = fileURLToPath(new URL("../../", import.meta.url));
const skill = ".agents/skills/verify-operations-formal";
type Covered = { file: string; name: string; actions: string[]; sha256: string };
const manifest = JSON.parse(readFileSync(`${root}${skill}/covered.json`, "utf8")) as {
  reviewedCommit: string;
  functions: Covered[];
};
const model = readFileSync(`${root}${skill}/model/OperationLifecycle.tla`, "utf8");

/** Texto da declaração de topo `name` (função ou `const`), com os espaços colapsados. */
function declaration(file: string, name: string) {
  const text = readFileSync(`${root}${file}`, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  for (const statement of source.statements) {
    const named =
      (ts.isFunctionDeclaration(statement) && statement.name?.text === name) ||
      (ts.isVariableStatement(statement) &&
        statement.declarationList.declarations.some(
          (item) => ts.isIdentifier(item.name) && item.name.text === name,
        ));
    if (named) return statement.getText(source).replace(/\s+/g, " ");
  }
  return null;
}

describe("vínculo entre o protocolo de operações e o modelo TLA+", () => {
  it("cada função coberta continua como revisada contra o modelo", () => {
    const changed: string[] = [];
    for (const item of manifest.functions) {
      const text = declaration(item.file, item.name);
      if (text === null) {
        changed.push(`${item.file} › ${item.name}: declaração não encontrada`);
        continue;
      }
      const sha256 = createHash("sha256").update(text).digest("hex");
      if (sha256 !== item.sha256)
        changed.push(
          `${item.file} › ${item.name} mudou: revise ${item.actions.join(", ")} em ${skill}/model, rode o check e grave sha256 ${sha256} em covered.json`,
        );
    }
    expect(changed).toEqual([]);
  });

  it("cada ação citada no manifesto existe no modelo", () => {
    const missing = manifest.functions
      .flatMap((item) => item.actions)
      .filter((action) => !new RegExp(`^${action}(\\([\\w, ]+\\))? ==`, "m").test(model));
    expect(missing).toEqual([]);
  });
});
