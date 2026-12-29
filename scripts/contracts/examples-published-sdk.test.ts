import { describe, expect, it } from "vite-plus/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { apiVersion } from "../../packages/contracts/src/external";
import { guideBlock } from "../../tests/helpers/guide";

// /developer/quickstart.ts and /developer/nfse-issuance.ts are downloaded by people who then run
// `npm install @freecorps/freecorpsnfe-sdk`, so they must compile against the version npm serves,
// not the one in packages/sdk (#4). published.json names that version and its declarations.
const published = JSON.parse(readFileSync("packages/sdk/published.json", "utf8")).published as {
  version: string;
  declarations: string;
};
const examples = ["examples/quickstart.ts", "examples/nfse-issuance.ts"];

const types = resolve(published.declarations, "types/sdk/src");
const publishedSdk = {
  "@freecorps/freecorpsnfe-sdk": [resolve(types, "index.d.ts")],
  "@freecorps/freecorpsnfe-sdk/webhooks": [resolve(types, "webhooks.d.ts")],
};

function diagnostics(files: string[], sdk: Record<string, string[]>, source?: string) {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: ["node"],
    typeRoots: [resolve("node_modules/@types")],
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    // The published declarations import zod; the SDK's own copy resolves it.
    paths: { ...sdk, zod: [resolve("packages/sdk/node_modules/zod")] },
  };
  const host = ts.createCompilerHost(options);
  // `source` is the text of a file that exists only inside a guide.
  if (source !== undefined) {
    const inGuide = (name: string) => resolve(name) === resolve(files[0]!);
    const disk = ts.createCompilerHost(options);
    host.fileExists = (name) => inGuide(name) || disk.fileExists(name);
    host.getSourceFile = (name, ...rest) =>
      inGuide(name)
        ? ts.createSourceFile(name, source, rest[0])
        : disk.getSourceFile(name, ...rest);
  }
  const program = ts.createProgram(
    files.map((file) => resolve(file)),
    options,
    host,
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
    expect(diagnostics(examples, publishedSdk)).toEqual([]);
  }, 60_000);

  // The guides' blocks (#1368), with what the reader's own code provides declared before them.
  it.each([
    ["webhooks", "Verificar com o SDK", ""],
    [
      "webhooks",
      "Segredos durante a rotação",
      `import type { ResponseOf } from "@freecorps/freecorpsnfe-sdk";
       import type { WebhookSecret } from "@freecorps/freecorpsnfe-sdk/webhooks";
       declare const endpoint: ResponseOf<"rotateWebhookSecret">["data"]["endpoint"];
       declare const previousSecret: string, newSecret: string;
       export const accepted: typeof secrets extends WebhookSecret[] ? true : false = true;`,
    ],
    [
      "captura-nfe",
      "Ler o resultado da recuperação",
      `import type { FreecorpsClient } from "@freecorps/freecorpsnfe-sdk";
       declare const client: FreecorpsClient, operationId: string;`,
    ],
    ["ibs-cbs-xml-nfe", "ler-ibs-cbs.ts", ""],
  ])(
    "o bloco do guia %s, %s, compila contra a versão publicada",
    (page, title, context) => {
      const guide = readFileSync(`apps/docs/content/docs/${page}.mdx`, "utf8");
      const source = `${context}\n${guideBlock(guide, title)}`;
      expect(diagnostics(["examples/guide-block.ts"], publishedSdk, source)).toEqual([]);
    },
    60_000,
  );

  // `client.nfes` is not on npm yet, and the guide says so: its script compiles against the SDK of
  // this repository (#1366). platform/convex/nfeGuide.test.ts runs it.
  it("o script do guia de emissão de NF-e compila contra o SDK do repositório", () => {
    const guide = readFileSync("apps/docs/content/docs/emitir-nfe.mdx", "utf8");
    const script = guideBlock(guide, "emitir-nfe.ts");
    const sdk = { "@freecorps/freecorpsnfe-sdk": [resolve("packages/sdk/src/index.ts")] };
    const compile = (source: string) => diagnostics(["examples/emitir-nfe.ts"], sdk, source);
    expect(compile(script)).toEqual([]);
    expect(compile(script.replace("nota.number", "nota.numero"))).toHaveLength(1);
  }, 60_000);
});

describe("versões citadas no que o integrador recebe", () => {
  const manifest = JSON.parse(readFileSync("packages/sdk/package.json", "utf8")) as {
    version: string;
  };
  const readme = "packages/sdk/README.md";

  it("o README do pacote diz a versão do package.json e o contrato que ela embute", () => {
    const text = readFileSync(readme, "utf8").replace(/\s+/g, " ");
    expect(text).toContain(`A ${manifest.version} embute o contrato ${apiVersion}`);
    // O README sai dentro do tarball: quem o lê já tem a versão publicada.
    expect(text).not.toMatch(/ainda não publicad/);
  });

  it.each([readme, ...examples])("%s não cita versão que não existe", (file) => {
    const order = (version: string) =>
      version.split(".").reduce((total, part) => total * 1000 + Number(part), 0);
    const cited = [
      ...readFileSync(file, "utf8").matchAll(/(?<![\d.])0\.\d+\.\d+(?![\d.]*\d)/g),
    ].map(([version]) => version);
    expect(cited).not.toEqual([]);
    // Acima da publicada, só existe a do package.json.
    expect(
      cited.filter((v) => order(v) > order(published.version) && v !== manifest.version),
    ).toEqual([]);
  });
});
