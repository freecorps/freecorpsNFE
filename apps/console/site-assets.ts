// Fixed-name files of `public/` that the landing, the guides and the panel load from their
// stylesheets: the fonts and the hero's poster. The build serves each one again under
// `/assets/`, with the content hash in the name, so the `immutable` rule of `_headers` covers
// it and a repeat visit asks nothing (#574). The fixed address stays, with the licenses in
// `/fonts/` and the share preview in `/landing/`.
//
// The hash comes from the bytes alone, not from the build that emits the copy: the docs are a
// separate build and write the same address that the console emits (site-plugin.ts checks it).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import type { Plugin } from "vite";

const publicDir = new URL("./public/", import.meta.url);

/** Eight base64url characters, the length the budget strips from asset names (budget.mjs). */
export function contentHash(bytes: string | Uint8Array) {
  return createHash("sha256").update(bytes).digest("base64url").slice(0, 8);
}

/** `assets/<name>-<hash><ext>`, without the leading slash, as the bundle names a file. */
export function hashedFileName(name: string, bytes: string | Uint8Array) {
  const extension = extname(name);
  return `assets/${name.slice(0, -extension.length)}-${contentHash(bytes)}${extension}`;
}

const publicFile = (path: string) => readFileSync(new URL(`.${path}`, publicDir));

/** The hashed copy of a public file, e.g. `/fonts/geist-latin-400-normal.woff2`. */
export function hashedPublicPath(path: string) {
  return `/${hashedFileName(path.slice(path.lastIndexOf("/") + 1), publicFile(path))}`;
}

// `url(/fonts/…)` and `url(/landing/…)`, with or without quotes.
const publicUrl = /url\((["']?)(\/(?:fonts|landing)\/[^"')]+)\1\)/g;

/** The stylesheet with each `/fonts/` and `/landing/` address swapped for its hashed copy. */
export function withHashedUrls(css: string) {
  return css.replace(publicUrl, (_, quote: string, path: string) => {
    return `url(${quote}${hashedPublicPath(path)}${quote})`;
  });
}

/** The hashed copies a stylesheet refers to, as `[fileName, bytes]` for the bundle. */
export function hashedCopies(css: string) {
  return [...css.matchAll(publicUrl)].map(([, , path]) => {
    const bytes = publicFile(path!);
    return [hashedFileName(path!.slice(path!.lastIndexOf("/") + 1), bytes), bytes] as const;
  });
}

/**
 * The build's stylesheets cite the hashed copies: the panel's fonts.css here, the guides' app.css
 * in apps/docs. Dev keeps the fixed address, served from public/. It runs before `vite:css`,
 * which would turn a public address into a placeholder; Vite then warns that the new address
 * "didn't resolve at build time" and leaves it as written, which is the intent: the console
 * emits the file (site-plugin.ts).
 */
export function hashedPublicUrls(): Plugin {
  return {
    name: "freecorps-hashed-public-urls",
    apply: "build",
    enforce: "pre",
    transform(code, id) {
      if (!id.split("?")[0]!.endsWith(".css")) return undefined;
      const css = withHashedUrls(code);
      return css === code ? undefined : css;
    },
  };
}
