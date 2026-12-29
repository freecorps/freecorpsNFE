import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vite-plus/test";
import { NfeError, parseNfeModel } from "./src/index.ts";
import { guideBlock } from "../../tests/helpers/guide.ts";

/**
 * The script of /docs/ler-xml-nfe-typescript (#1427) against the parser of this repository. The
 * guide pins the version npm serves; this fails when the next one would break the script.
 */
const guide = readFileSync("apps/docs/content/docs/ler-xml-nfe-typescript.mdx", "utf8");
const demo = readFileSync("apps/console/public/examples/nfe-demonstracao.xml", "utf8");

async function run(xml: string) {
  const script = ts
    .transpile(guideBlock(guide, "ler-nfe.ts"), {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    })
    .replace(/^import .*$/gm, "");
  const lines: string[] = [];
  const print = (line: string) => void lines.push(line);
  const process = { argv: ["node", "ler-nfe.ts", "nota.xml"], exitCode: 0 };
  const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
  await new AsyncFunction("readFile", "NfeError", "parseNfeModel", "process", "console", script)(
    async () => new TextEncoder().encode(xml),
    NfeError,
    parseNfeModel,
    process,
    {
      log: print,
      error: print,
    },
  );
  return { output: `${lines.join("\n")}\n`, exitCode: process.exitCode };
}

it("o script do guia imprime a saída mostrada nele", async () => {
  expect(await run(demo)).toEqual({ output: guideBlock(guide, "Saída"), exitCode: 0 });
});

it("cada código da tabela de recusas sai com a mensagem do script", async () => {
  const refused = {
    XML_MALFORMED: demo.slice(0, 900),
    XML_NAMESPACE_UNSUPPORTED: "<nota/>",
    XML_MODEL_UNSUPPORTED: demo.replace("<mod>55", "<mod>57"),
    XML_DECIMAL_INVALID: demo.replace("<vNF>24.69", "<vNF>24,69"),
  };
  expect([...guide.matchAll(/^\| `(XML_\w+)`/gm)].map(([, code]) => code)).toEqual(
    Object.keys(refused),
  );
  for (const [code, xml] of Object.entries(refused)) {
    const { output, exitCode } = await run(xml);
    expect(output).toContain(`nota.xml não foi lido: ${code}`);
    expect(exitCode).toBe(1);
  }
});
