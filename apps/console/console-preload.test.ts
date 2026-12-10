import { describe, expect, it } from "vite-plus/test";
import { consolePreload, convexOrigin, mainChunks } from "./console-preload.ts";

const chunk = (fileName: string, imports: string[], facade: string | null = null, css = []) => ({
  type: "chunk" as const,
  fileName,
  facadeModuleId: facade,
  imports,
  viteMetadata: { importedCss: new Set<string>(css) },
});
const bundle = {
  "assets/console-a.js": chunk(
    "assets/console-a.js",
    ["assets/preload-helper-b.js"],
    "/x/console.html",
  ),
  "assets/preload-helper-b.js": chunk("assets/preload-helper-b.js", []),
  "assets/runtime-c.js": chunk("assets/runtime-c.js", []),
  "assets/shared-d.js": chunk("assets/shared-d.js", ["assets/runtime-c.js"]),
  "assets/main-e.js": chunk(
    "assets/main-e.js",
    ["assets/shared-d.js", "assets/runtime-c.js", "assets/preload-helper-b.js"],
    "C:\\repo\\apps\\console\\src\\main.tsx",
    ["assets/main-f.css"] as never,
  ),
  "assets/documents-g.js": chunk(
    "assets/documents-g.js",
    ["assets/main-e.js"],
    "/src/documents.tsx",
  ),
  "assets/main-f.css": { type: "asset" as const, fileName: "assets/main-f.css" },
};

type Tag = { tag: string; attrs: Record<string, string | boolean> };
function tagsFor(filename: string, html = "") {
  const plugin = consolePreload();
  (plugin.configResolved as (config: unknown) => void)({
    env: { VITE_CONVEX_URL: "https://modest-seal-118.convex.cloud" },
  });
  const hook = plugin.transformIndexHtml as {
    handler: (html: string, context: unknown) => Tag[] | undefined;
  };
  return hook.handler(html, { filename, bundle });
}

describe("console.html anuncia o que a entrada pede (#566)", () => {
  it("lista o main e os chunks que ele importa, dependências antes, e o CSS dele", () => {
    expect(mainChunks(bundle)).toEqual({
      scripts: [
        "assets/runtime-c.js",
        "assets/shared-d.js",
        "assets/preload-helper-b.js",
        "assets/main-e.js",
      ],
      styles: ["assets/main-f.css"],
    });
  });

  it("declara preconnect ao Convex, modulepreload sem repetir o da entrada e preload do CSS", () => {
    const tags = tagsFor(
      "/repo/apps/console/console.html",
      '<link rel="modulepreload" crossorigin href="/assets/preload-helper-b.js">',
    );
    expect(tags?.map(({ attrs }) => attrs)).toEqual([
      { rel: "preconnect", href: "https://modest-seal-118.convex.cloud" },
      { rel: "modulepreload", crossorigin: true, href: "/assets/runtime-c.js" },
      { rel: "modulepreload", crossorigin: true, href: "/assets/shared-d.js" },
      { rel: "modulepreload", crossorigin: true, href: "/assets/main-e.js" },
      // `crossorigin` como a folha que o helper do Vite insere, ou o navegador baixaria duas vezes.
      { rel: "preload", as: "style", crossorigin: true, href: "/assets/main-f.css" },
    ]);
  });

  it("a landing não recebe o código do painel", () => {
    expect(tagsFor("/repo/apps/console/index.html")).toBeUndefined();
  });

  it("só aceita uma origem http(s) para o preconnect", () => {
    expect(convexOrigin("https://a.convex.cloud/")).toBe("https://a.convex.cloud");
    expect(convexOrigin("http://127.0.0.1:3210")).toBe("http://127.0.0.1:3210");
    expect(convexOrigin("javascript:alert(1)")).toBeNull();
    expect(convexOrigin("")).toBeNull();
    expect(convexOrigin(undefined)).toBeNull();
  });

  it("falha o build quando não acha o chunk do main", () => {
    expect(() => mainChunks({})).toThrow("src/main.tsx");
  });
});
