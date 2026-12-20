import { describe, expect, it } from "vite-plus/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

// /developer/quickstart.ts and /developer/nfse-issuance.ts are downloaded by people who then run
// `npm install @freecorps/freecorpsnfe-sdk`, so they must compile against the version npm serves,
// not the one in packages/sdk (#4). published.json names that version and its declarations.
const published = JSON.parse(readFileSync("packages/sdk/published.json", "utf8")).published as {
  version: string;
  declarations: string;
};
const examples = ["examples/quickstart.ts", "examples/nfse-issuance.ts"];

function diagnostics(declarations: string) {
  const program = ts.createProgram(
    examples.map((file) => resolve(file)),
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: ["node"],
      typeRoots: [resolve("node_modules/@types")],
      lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
      paths: {
        "@freecorps/freecorpsnfe-sdk": [resolve(declarations, "types/sdk/src/index.d.ts")],
        "@freecorps/freecorpsnfe-sdk/webhooks": [
          resolve(declarations, "types/sdk/src/webhooks.d.ts"),
        ],
        // The published declarations import zod; the SDK's own copy resolves it.
        zod: [resolve("packages/sdk/node_modules/zod")],
      },
    },
  );
  return ts
    .getPreEmitDiagnostics(program)
    .map(
      (d) =>
        `${d.file ? d.file.fileName.replace(/\\/g, "/").split("/").slice(-2).join("/") : ""}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`,
    );
}

describe("exemplos públicos do SDK", () => {
  it(`compilam contra a versão publicada no npm (${published.version})`, () => {
    expect(diagnostics(published.declarations)).toEqual([]);
  }, 60_000);
});
