// The panel's HTML announces, in the build, what its entry asks for as soon as it runs (#566).
// `console-entry.ts` imports `main` dynamically (so the session's token request travels first), and
// Vite only preloads the entry's static imports: `main`, `console-shared` and `main.css` were found
// after the 1 KB entry downloaded and ran. The Convex origin, which the CSP already lists, gets a
// preconnect: the name is resolved before the client opens its WebSocket after the code (a
// browser may keep the WebSocket's connection apart from the preconnected one).
import type { Plugin } from "vite";

type Chunk = {
  type: "chunk";
  fileName: string;
  facadeModuleId: string | null;
  imports: string[];
  viteMetadata?: { importedCss: Set<string> };
};
type Bundle = Record<string, Chunk | { type: "asset"; fileName: string }>;

/** The chunk of `main.tsx` and every chunk it imports statically, in load order. */
export function mainChunks(bundle: Bundle) {
  const chunks = Object.values(bundle).filter((item): item is Chunk => item.type === "chunk");
  const main = chunks.find((chunk) =>
    chunk.facadeModuleId?.replace(/\\/g, "/").endsWith("/src/main.tsx"),
  );
  if (!main) throw new Error("console-preload: o build não tem o chunk de src/main.tsx");
  const seen = new Set<string>();
  const css = new Set<string>();
  const visit = (fileName: string) => {
    if (seen.has(fileName)) return;
    const chunk = bundle[fileName];
    if (chunk?.type !== "chunk") return;
    for (const dependency of chunk.imports) visit(dependency);
    seen.add(fileName);
    for (const sheet of chunk.viteMetadata?.importedCss ?? []) css.add(sheet);
  };
  visit(main.fileName);
  return { scripts: [...seen], styles: [...css] };
}

/** `https://<deployment>.convex.cloud`, from the URL the build gives the Convex client. */
export function convexOrigin(url: string | undefined) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

export function consolePreload(): Plugin {
  let origin: string | null = null;
  return {
    name: "freecorps-console-preload",
    apply: "build",
    configResolved(config) {
      origin = convexOrigin(config.env.VITE_CONVEX_URL as string | undefined);
    },
    transformIndexHtml: {
      order: "post",
      handler(html, context) {
        if (!context.filename.replace(/\\/g, "/").endsWith("/console.html") || !context.bundle)
          return;
        const { scripts, styles } = mainChunks(context.bundle as unknown as Bundle);
        // Vite already preloads the entry's own imports (the preload helper).
        const announced = (file: string) => html.includes(`/${file}"`);
        return [
          ...(origin
            ? [
                {
                  tag: "link",
                  attrs: { rel: "preconnect", href: origin },
                  injectTo: "head" as const,
                },
              ]
            : []),
          ...scripts
            .filter((file) => !announced(file))
            .map((file) => ({
              tag: "link",
              attrs: { rel: "modulepreload", crossorigin: true, href: `/${file}` },
              injectTo: "head" as const,
            })),
          // A preload, not a stylesheet: a stylesheet would block the first paint (the notice
          // "Carregando o painel…") until it arrived. Vite's preload helper attaches the stylesheet
          // when `main` loads, with `crossorigin`; the preload carries it too, or the browser
          // would not reuse the response and would download the file twice.
          ...styles.map((file) => ({
            tag: "link",
            attrs: { rel: "preload", as: "style", crossorigin: true, href: `/${file}` },
            injectTo: "head" as const,
          })),
        ];
      },
    },
  };
}
