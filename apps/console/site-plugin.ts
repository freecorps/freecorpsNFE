import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin, ViteDevServer } from "vite";
import { acceptsHtml, isDocsPath, isPagePath } from "./page-request.mjs";
import { hashedCopies, hashedFileName, hashedPublicPath, withHashedUrls } from "./site-assets.ts";
import { decimalReais, planColumns } from "./src/site/landing/pricing.tsx";
import { repository } from "./src/site/landing/shell.tsx";
import { landing } from "./src/site/render.tsx";
import { legalPages, type LegalPage } from "./src/terms/legal-pages.ts";
import { legalPageMarkup } from "./src/terms/legal-static.tsx";

export function publication(origin: string | undefined) {
  if (!origin) return null;
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password)
    throw new Error("PUBLIC_SITE_ORIGIN exige uma origem HTTPS exata, sem caminho ou credenciais");
  return url.origin;
}

const siteName = "Freecorps Fiscal";

// The page's own <title> and description, so the link previews (Open Graph, X) repeat
// what the search result shows. The guides come escaped by React; the landing's
// index.html is written by hand, so a bare `&` and any `"` are escaped here, and
// entities already in place stay as they are.
function pageSummary(html: string, path: string) {
  // Only the head: the landing's map draws SVG <title>s in the body.
  const end = html.indexOf("</head>");
  if (end < 0) throw new Error(`Página pública sem </head>: ${path}`);
  const head = html.slice(0, end);
  const title = /<title>([^<]+)<\/title>/.exec(head)?.[1];
  // Attributes in any order and with either quote.
  const description = [...head.matchAll(/<meta\b[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => /\bname=["']description["']/.test(tag))
    .map((tag) => /\bcontent=(?:"([^"]*)"|'([^']*)')/.exec(tag))
    .map((match) => match?.[1] ?? match?.[2])[0];
  if (!title?.trim() || !description?.trim())
    throw new Error(`Página pública sem título ou descrição: ${path}`);
  const attribute = (value: string) =>
    value
      .trim()
      .replace(/&(?!#?\w+;)/g, "&amp;")
      .replaceAll('"', "&quot;");
  return { title: attribute(title), description: attribute(description) };
}

// One preview image for the landing and every guide: the name and the offer on the
// hero's field (#421). It lives under /landing/, which robots.txt lets crawlers fetch;
// a guide gets its own image only if this one stops being enough.
export const sharePreview = {
  path: "/landing/share-preview.png",
  width: 1200,
  height: 630,
  alt: "Freecorps Fiscal: emissão de NFS-e e importação de NF-e por API, com API REST, SDK TypeScript e painel.",
};

// The candidate checks the summary too, so a guide without description fails every
// build and not only the one that publishes.
function pageMetadata(html: string, origin: string | null, path: string) {
  const { title, description } = pageSummary(html, path);
  if (!origin) return html;
  const url = `${origin}${path}`;
  const image = `${origin}${sharePreview.path}`;
  const tags = [
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${siteName}">`,
    `<meta property="og:locale" content="pt_BR">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta property="og:image" content="${image}">`,
    `<meta property="og:image:type" content="image/png">`,
    `<meta property="og:image:width" content="${sharePreview.width}">`,
    `<meta property="og:image:height" content="${sharePreview.height}">`,
    `<meta property="og:image:alt" content="${sharePreview.alt}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
  ];
  return html
    .replace('content="noindex, nofollow, noarchive"', 'content="index, follow"')
    .replace("</head>", `${tags.join("")}</head>`);
}

// One Offer per plan and cycle of the landing's table (#1304). `price` is the whole charge, the
// property Google asks for; the name and `referenceQuantity` say what it covers, one month or
// one year (UN/CEFACT codes MON and ANN), so the yearly total is not taken for a monthly price.
// The Sandbox is left out by choice: schema.org has no rule for it, and Google reads an offer of
// price 0 as an app available without payment, while Production starts at the Essencial.
// Personalizado has no price to announce.
function planOffers(origin: string) {
  return planColumns.flatMap(({ name, monthlyCents, annualCents }) =>
    [
      { cycle: "mensal", cents: monthlyCents, unitCode: "MON" },
      { cycle: "anual", cents: annualCents, unitCode: "ANN" },
    ].map(({ cycle, cents, unitCode }) => {
      const price = { price: decimalReais(cents), priceCurrency: "BRL" };
      return {
        "@type": "Offer",
        name: `${name} (${cycle})`,
        url: `${origin}/#planos`,
        ...price,
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          ...price,
          referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode },
        },
      };
    }),
  );
}

// schema.org data for the landing only: who publishes the site, what the product is and
// what its plans cost.
// A data block, not a script: the CSP's script-src does not apply to it.
export function structuredData(origin: string) {
  const organization = `${origin}/#organizacao`;
  const graph = [
    {
      "@type": "Organization",
      "@id": organization,
      name: "Freecorps",
      legalName: "Freecorps Tecnologia da Informação Ltda.",
      url: `${origin}/`,
      sameAs: [repository],
    },
    {
      "@type": "WebSite",
      name: siteName,
      url: `${origin}/`,
      inLanguage: "pt-BR",
      publisher: { "@id": organization },
    },
    {
      "@type": "SoftwareApplication",
      name: siteName,
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web",
      url: `${origin}/`,
      inLanguage: "pt-BR",
      description:
        "Emissão de NFS-e no padrão nacional e importação de XML de NF-e modelo 55 pelo painel, pela API REST e pelo SDK TypeScript, com o original preservado, itens e valores normalizados e webhooks assinados.",
      publisher: { "@id": organization },
      offers: planOffers(origin),
    },
  ];
  return jsonLd(graph);
}

// `<`, `>`, `&` and the line separators escaped, as for any JSON inside HTML: no text
// closes the element early or reads as markup.
function jsonLd(graph: object[]) {
  const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(
    /[<>&\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `<script type="application/ld+json">${json}</script>`;
}

// The text of an attribute or element React escaped, back to plain text for JSON.
const unescapeHtml = (value: string) =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

// The day the guide last changed, as its page shows it (the <time> of app/lib/updated.server.ts,
// from Git); null for the API reference and for a build without history.
const guideModified = (html: string) =>
  /<p class="page-updated">[^]*?<time datetime="(\d{4}-\d{2}-\d{2})"/i.exec(html)?.[1] ?? null;

// schema.org data for a published guide or reference page (#707, with the indexing of #420):
// the article, who publishes it, when it last changed (the <time> the page shows, from Git) and
// the trail back to the docs home. Like the canonical and Open Graph tags, only in a build with
// an origin.
export function guideStructuredData(html: string, origin: string, path: string) {
  const { title, description } = pageSummary(html, path);
  const headline = unescapeHtml(title).replace(/ · Freecorps Fiscal$/, "");
  const url = `${origin}${path}`;
  const home = `${origin}/docs/`;
  const modified = guideModified(html);
  const article = {
    "@type": "TechArticle",
    headline,
    description: unescapeHtml(description),
    url,
    inLanguage: "pt-BR",
    ...(modified ? { dateModified: modified } : {}),
    isPartOf: { "@type": "WebSite", name: siteName, url: `${origin}/` },
    publisher: { "@type": "Organization", name: "Freecorps", url: `${origin}/` },
  };
  const trail = [
    { "@type": "ListItem", position: 1, name: "Documentação", item: home },
    ...(url === home ? [] : [{ "@type": "ListItem", position: 2, name: headline, item: url }]),
  ];
  return jsonLd([article, { "@type": "BreadcrumbList", itemListElement: trail }]);
}

// The public legal texts (#711) are pages of the panel (routes.tsx), served by console.html,
// whose head says "Painel", has no description and stays noindex. The build writes one static
// HTML per address, `termos.html`, `privacidade.html` and one per archived version, made from the
// built console.html: the panel's scripts, with the page's own title and description in the head
// and its text in place of the loading notice. The panel's stylesheet, which console.html only
// preloads so as not to hold the notice back (console-preload.ts), is applied here: the text is the
// page's first paint, and without it a reader on a slow network would get raw text on a white
// background, also in the dark theme; Vite's preload helper finds the link and does not add it again. The asset layer serves `/termos` from
// `termos.html` before the Worker's fallback. Which of them the search engines see is decided in
// legal-pages.ts (`indexable`); here, an indexable page gets the landing's treatment
// (pageMetadata), and the others keep the `noindex` of console.html and of `/*`.
const archiveDir = new URL("../../docs/termos/arquivo/", import.meta.url);
// The `#root` of console.html with its loading notice (session/boot-loading.css), as the formatter
// lays it out over several lines.
const consoleLoading =
  /<div id="root">\s*<div class="boot-loading"[^>]*>\s*<span class="boot-loading__spinner"[^>]*><\/span>\s*<p class="boot-loading__label">Carregando o painel…<\/p>\s*<\/div>\s*<\/div>/;
const consoleTitle = /<title>[^<]*<\/title>/;
const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

// The panel's stylesheet (the CSS of the `main` chunk, console-entry.ts) under /assets/: the only
// file of the panel that robots.txt lets crawlers fetch, or a search engine that renders a legal
// page would see raw text (#1265). The scripts stay out, and so does the loading notice's small
// sheet, which styles nothing here.
const legalStylesheet = { robots: "/assets/main-*.css$", href: /^\/assets\/main-[^/]+\.css$/ };

export const legalPageFile = (path: string) => `${path.slice(1)}.html`;

export function legalPageHtml(consoleHtml: string, page: LegalPage, origin: string | null) {
  if (!consoleLoading.test(consoleHtml) || !consoleTitle.test(consoleHtml))
    throw new Error(
      "console.html sem o título ou o aviso de carregamento que a página legal troca",
    );
  const text = readFileSync(new URL(`${page.version}.md`, archiveDir), "utf8");
  // The same title the router gives the tab (documentTitle in src/lib/screen.tsx): it does not
  // change when the panel loads.
  const head = `<title>${escapeHtml(`${page.title} · ${siteName}`)}</title><meta name="description" content="${escapeHtml(page.description)}">`;
  const sheets: string[] = [];
  const html = consoleHtml
    .replace(consoleTitle, () => head)
    .replace(consoleLoading, () => `<div id="root">${legalPageMarkup(page, text)}</div>`)
    .replace(
      /<link rel="preload" as="style"( crossorigin)? href="(\/assets\/[^"]+\.css)">/g,
      (_, crossorigin: string | undefined, href: string) => {
        sheets.push(href);
        return `<link rel="stylesheet"${crossorigin ?? ""} href="${href}">`;
      },
    );
  // Another name, or a preload written another way, would leave crawlers the raw text.
  if (sheets.length === 0 || !sheets.every((href) => legalStylesheet.href.test(href)))
    throw new Error(
      `Página legal sem a folha do painel que o robots.txt libera: ${sheets.join(", ") || "nenhuma"}`,
    );
  return page.indexable ? pageMetadata(html, origin, page.path) : html;
}

const pagePath = (file: string) =>
  file === "docs/index.html" ? "/docs/" : `/${file.replace(/\.html$/, "")}`;

// The guides' robots meta is written here, never by apps/docs: React hydrates a
// <meta> by its content, so a guide that rendered `noindex` found the published
// `index, follow`, inserted its own beside it, and Googlebot, which runs the
// JavaScript, read the page as noindex (#420). Every guide starts as noindex,
// and pageMetadata flips the indexable ones when the build has an origin.
function docsRobots(html: string, fileName: string) {
  if (/<meta\b[^>]*\bname=["']robots["']/.test(html))
    throw new Error(`Guia com meta robots própria, duplicada na hidratação: ${fileName}`);
  if (!html.includes("<head>")) throw new Error(`Guia sem <head>: ${fileName}`);
  return html.replace(
    "<head>",
    '<head><meta name="robots" content="noindex, nofollow, noarchive">',
  );
}

// The published `_headers`: the landing and the guides lose the `noindex` that
// `/*` sets, everything else keeps it. Cloudflare takes at most 100 rules and
// one rule per guide passed that (#285), so the rules follow the shape of the
// docs build instead: `/docs/*` lets every guide go, then one rule for the
// not-found page and one per extension other than .html, assets included, puts
// `noindex` back. Rules apply in file order, and `! X-Robots-Tag` only removes
// what an earlier rule added. A path never appears twice: with a second
// `/docs/assets/*` rule, `wrangler dev` applied neither, and the assets lost
// both the immutable cache and the `noindex`. `/docs/404.html` redirects to
// `/docs/404`, so the exact path is enough.
export function indexableHeaders(
  headers: string,
  docsFiles: string[],
  origin: string,
  legalPaths: string[] = [],
) {
  const noindex = /^ {2}X-Robots-Tag: (.+)$/m.exec(headers)?.[1];
  if (!noindex) throw new Error("public/_headers sem X-Robots-Tag em /*");
  const docs = docsFiles.filter((file) => file.startsWith("docs/"));
  const extensions = new Set(
    docs.map((file) => extname(file)).filter((extension) => extension !== ".html"),
  );
  if (extensions.has("")) throw new Error("Arquivo sem extensão em docs/ ficaria indexável");
  const hidden = ["/docs/404", ...[...extensions].sort().map((extension) => `/docs/*${extension}`)];
  // One splat per rule, matching any run of characters, as the asset layer reads it.
  const literal = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hiding = hidden.map((rule) => new RegExp(`^${rule.split("*").map(literal).join(".*")}$`));
  const shadowed = docs
    .filter((file) => file.endsWith(".html") && file !== "docs/404.html")
    .map(pagePath)
    .filter((path) => hiding.some((rule) => rule.test(path)));
  if (shadowed.length > 0)
    throw new Error(`Guias que ficariam com noindex: ${shadowed.join(", ")}`);
  return (
    headers +
    // The landing goes by its absolute address. With an exact "/" detach, the deployed Worker and
    // `wrangler dev` 4.172.1 kept the root's `noindex`, as if that rule ran before "/*" (4.152.0
    // dropped it); the same detach on the public origin's "/" works in both (#4).
    // The legal texts in effect (#711) go by the absolute address too, like the root: exact paths
    // that the asset layer serves from a file, and only on the console's host.
    [`${origin}/`, ...legalPaths.map((path) => `${origin}${path}`), "/docs/*"]
      .map((path) => `\n${path}\n  ! X-Robots-Tag\n`)
      .join("") +
    hidden.map((path) => `\n${path}\n  X-Robots-Tag: ${noindex}\n`).join("")
  );
}

// The landing's stylesheets, in two files (#575). landing.css blocks the first paint, so it
// holds only what the header and the hero need: the fonts shared with the panel and the
// guides (src/ui/fonts.css), the shared rules and the hero's figure. landing-below.css
// carries the rest: below.css, one file per section (src/site/landing/sections/*.css) and
// per figure (src/site/landing/figures/*.css). The page links it right after the hero
// (home.tsx), where it holds only what follows. Dev serves each at /<name>; the build at
// landingStylesheets().
const heroFigure = "figures/plant.css";
const landingDir = new URL("./src/site/landing/", import.meta.url);
const landingFile = (name: string) => {
  const css = readFileSync(new URL(name, landingDir), "utf8");
  return name.includes("/") ? `/* ${name} */\n${css}` : css;
};
const landingFolder = (name: string) =>
  readdirSync(new URL(`./${name}/`, landingDir))
    .filter((file) => file.endsWith(".css"))
    .sort()
    .map((file) => `${name}/${file}`);
export const landingSheets = {
  "landing.css": () =>
    [
      readFileSync(new URL("./src/ui/fonts.css", import.meta.url), "utf8"),
      ...["landing.css", heroFigure].map(landingFile),
    ].join("\n"),
  "landing-below.css": () =>
    [
      "below.css",
      ...landingFolder("sections"),
      ...landingFolder("figures").filter((name) => name !== heroFigure),
    ]
      .map(landingFile)
      .join("\n"),
};
type LandingSheet = keyof typeof landingSheets;
const isLandingSheet = (name: string): name is LandingSheet => Object.hasOwn(landingSheets, name);

/** Both landing stylesheets, one after the other. */
export function landingStyles() {
  return Object.values(landingSheets)
    .map((sheet) => sheet())
    .join("\n");
}

// The built landing stylesheets: fonts and poster at their hashed copies, and each file
// named by its content under /assets/, so the immutable rule covers it (#574).
export function landingStylesheets() {
  return (Object.keys(landingSheets) as LandingSheet[]).map((name) => {
    const source = withHashedUrls(landingSheets[name]());
    return { name, fileName: hashedFileName(name, source), source };
  });
}

// The fonts in public/fonts/, every one served at its hashed copy whether or not a page of
// this build cites it: the guides come from another build and cite them too.
const fontsDir = new URL("./public/fonts/", import.meta.url);
const fontUrls = () =>
  readdirSync(fontsDir)
    .filter((file) => file.endsWith(".woff2"))
    .map((file) => `url(/fonts/${file})`)
    .join("\n");

// The guides are a separate app (apps/docs, Fumadocs on React Router) built
// to static files shaped like the site root: docs/** plus docs.data. The
// `ci:docs` task of the root vite.config.ts builds them before the console;
// this plugin only composes that artifact.
export const docsOutput = fileURLToPath(new URL("../docs/dist/", import.meta.url));

// Only the files the docs build listed in files.json: a cached build restores
// its files without removing leftovers of another one.
export function docsFiles(dir = docsOutput) {
  const manifest = join(dir, "files.json");
  if (!existsSync(manifest))
    throw new Error(`Documentação não compilada em ${dir}; rode \`vp run docs:build\``);
  const listed: unknown = JSON.parse(readFileSync(manifest, "utf8"));
  // Relative paths below `dir` only: no absolute path, drive, backslash or `..`.
  const inside = (file: unknown) =>
    typeof file === "string" &&
    /^[^/\\:]+(\/[^/\\:]+)*$/.test(file) &&
    file.split("/").every((part) => part !== "." && part !== "..");
  if (!Array.isArray(listed) || !listed.every(inside))
    throw new Error(`Lista de arquivos inválida em ${manifest}`);
  const files = new Map<string, Buffer>();
  for (const file of listed)
    if (file !== "files.json") files.set(file, readFileSync(join(dir, file)));
  if (!files.has("docs/index.html")) throw new Error(`Documentação sem docs/index.html em ${dir}`);
  return files;
}

const htmlType = "text/html; charset=utf-8";
const contentTypes: Record<string, string> = {
  ".html": htmlType,
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".data": "text/x-script",
  ".svg": "image/svg+xml",
};

// Every console build, including self-hosted ones, ships the docs under /docs
// with the landing; the build stops at its start when the docs were not built.
// Dev serves the last docs build, if any; `vp run docs:dev` is the authoring
// server.
type Emitter = {
  emitFile(file: { type: "asset"; fileName: string; source: string | Uint8Array }): unknown;
};
type Bundle = Record<string, unknown>;

export function publicSitePlugin(origin = process.env.PUBLIC_SITE_ORIGIN, docs = docsOutput) {
  const publishedOrigin = publication(origin);
  let building = false;
  return {
    name: "freecorps-public-site",
    configResolved(config: { command: string }) {
      building = config.command === "build";
    },
    buildStart() {
      if (building) docsFiles(docs);
    },
    // Only the landing's page; console.html stays noindex and without canonical.
    transformIndexHtml(html: string, context: { path: string }) {
      if (context.path !== "/index.html") return html;
      // Dev serves /landing.css, /landing-below.css (linked by home.tsx), the fonts and the
      // poster at their fixed addresses; the build links the hashed copies (#574), the
      // preloads of the head included, or the page would download them twice (#575).
      let page = html.replace("<!-- public-site -->", landing());
      if (building) {
        for (const { name, fileName } of landingStylesheets()) {
          const styles = `href="/${name}"`;
          if (!page.includes(styles)) throw new Error(`Landing sem a folha /${name}`);
          page = page.replace(styles, `href="/${fileName}"`);
        }
        page = page.replace(
          /(<link\s+rel="preload"\s+href=")(\/(?:fonts|landing)\/[^"]+)"/g,
          (_, start: string, path: string) => `${start}${hashedPublicPath(path)}"`,
        );
        // A preload written another way (attributes in another order) would keep the fixed
        // address and download the file twice: the build stops.
        const fixed = [...page.matchAll(/<link\b[^>]*>/g)].filter(
          ([tag]) => /\brel="preload"/.test(tag) && /\bhref="\/(?:fonts|landing)\//.test(tag),
        );
        if (fixed.length > 0)
          throw new Error(`Preload sem a cópia com hash: ${fixed.map(([tag]) => tag).join(" ")}`);
      }
      page = pageMetadata(page, publishedOrigin, "/");
      return publishedOrigin
        ? page.replace("</head>", `${structuredData(publishedOrigin)}</head>`)
        : page;
    },
    generateBundle(this: Emitter, _options?: unknown, bundle: Bundle = {}) {
      const files = docsFiles(docs);
      // The not-found page answers missing /docs addresses (asset-fallback.ts):
      // it keeps noindex and stays out of the sitemap.
      const pages = [...files.keys()]
        .filter((file) => file.endsWith(".html") && file !== "docs/404.html")
        .sort();
      const withGuideData = (html: string, fileName: string) =>
        publishedOrigin
          ? html.replace(
              "</head>",
              `${guideStructuredData(html, publishedOrigin, pagePath(fileName))}</head>`,
            )
          : html;
      // <lastmod> of the sitemap: the same day the guide shows, so a crawler revisits what changed.
      const modified = new Map<string, string>();
      for (const [fileName, bytes] of files) {
        const html = fileName.endsWith(".html")
          ? docsRobots(new TextDecoder().decode(bytes), fileName)
          : null;
        const day = html && pages.includes(fileName) ? guideModified(html) : null;
        if (day) modified.set(pagePath(fileName), day);
        this.emitFile({
          type: "asset",
          fileName,
          source:
            html === null
              ? bytes
              : pages.includes(fileName)
                ? withGuideData(pageMetadata(html, publishedOrigin, pagePath(fileName)), fileName)
                : html,
        });
      }
      const landingSheetFiles = landingStylesheets();
      for (const { fileName, source } of landingSheetFiles)
        this.emitFile({ type: "asset", fileName, source });
      // The hashed copies of the fonts and the poster, once each: the panel's fonts.css
      // and the landing cite the same files.
      const copies = new Map(hashedCopies(`${fontUrls()}\n${landingStyles()}`));
      for (const [fileName, source] of copies)
        if (!(fileName in bundle)) this.emitFile({ type: "asset", fileName, source });
      // A stylesheet, of the guides or of the panel, that cites an /assets/ address this
      // build does not emit (a stale docs build, a font removed from public/fonts/, a public
      // file only the panel cites) would load without it, and one that still cites /fonts/
      // or /landing/ would download the font again from the fixed address: the build stops.
      const emitted = (path: string) => copies.has(path.slice(1)) || path.slice(1) in bundle;
      const stylesheets = [
        ...landingSheetFiles.map(({ fileName, source }) => [fileName, source] as const),
        ...[...files]
          .filter(([fileName]) => fileName.endsWith(".css"))
          .map(([fileName, bytes]) => [fileName, new TextDecoder().decode(bytes)] as const),
        ...Object.entries(bundle).flatMap(([fileName, output]) => {
          const source = (output as { source?: unknown }).source;
          return fileName.endsWith(".css") && typeof source === "string"
            ? [[fileName, source] as const]
            : [];
        }),
      ];
      for (const [fileName, css] of stylesheets) {
        const missing = [...css.matchAll(/url\(["']?(\/assets\/[^"')]+)/g)]
          .map(([, path]) => path!)
          .filter((path) => !emitted(path));
        if (missing.length > 0)
          throw new Error(`${fileName} cita arquivos que o build não emite: ${missing.join(", ")}`);
        if (/url\(["']?\/(fonts|landing)\//.test(css))
          throw new Error(`${fileName} cita /fonts/ ou /landing/ em vez da cópia com hash`);
      }
      if (!publishedOrigin) return;
      const legalPaths = legalPages()
        .filter((page) => page.indexable)
        .map((page) => page.path);
      const paths = ["/", ...legalPaths, ...pages.map(pagePath)];
      const headers = readFileSync(new URL("./public/_headers", import.meta.url), "utf8");
      this.emitFile({
        type: "asset",
        fileName: "_headers",
        source: indexableHeaders(headers, [...files.keys()], publishedOrigin, legalPaths),
      });
      this.emitFile({
        type: "asset",
        fileName: "robots.txt",
        // The landing's stylesheets (landing- and landing-below-), fonts and poster are hashed
        // copies under /assets/ (#574): crawlers fetch them by prefix, the rest stays out. The
        // legal texts in effect, by their exact address, and the earlier versions, which a crawler
        // must fetch to read their `noindex` (#711): blocked, a linked address can still be listed.
        // The stylesheet they are painted with is the panel's (legalStylesheet).
        source: [
          "User-agent: *",
          "Disallow: /",
          "Allow: /$",
          ...legalPaths.map((path) => `Allow: ${path}$`),
          "Allow: /termos/uso/",
          "Allow: /privacidade/",
          "Allow: /docs/",
          "Allow: /assets/landing-",
          "Allow: /assets/geist-",
          "Allow: /assets/hero-field-",
          `Allow: ${legalStylesheet.robots}`,
          "Allow: /landing/",
          "Allow: /fonts/",
          `Sitemap: ${publishedOrigin}/sitemap.xml`,
          "",
        ].join("\n"),
      });
      this.emitFile({
        type: "asset",
        fileName: "sitemap.xml",
        source: `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((path) => `<url><loc>${publishedOrigin}${path}</loc>${modified.has(path) ? `<lastmod>${modified.get(path)}</lastmod>` : ""}</url>`).join("")}</urlset>`,
      });
    },
    // The legal pages start from the built console.html, which Vite's HTML plugin adds to the
    // bundle only after this plugin's generateBundle: they are written next to it once it is on
    // disk.
    writeBundle(options: { dir?: string }) {
      if (!options.dir) throw new Error("Build sem pasta de saída para as páginas legais");
      // console.html is the `console` input of vite.config.ts, written at the output's root.
      const consoleFile = join(options.dir, "console.html");
      if (!existsSync(consoleFile))
        throw new Error(`Páginas legais sem o console.html compilado em ${consoleFile}`);
      const consoleHtml = readFileSync(consoleFile, "utf8");
      for (const page of legalPages()) {
        const file = join(options.dir, legalPageFile(page.path));
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, legalPageHtml(consoleHtml, page, publishedOrigin));
      }
    },
    configureServer(server: ViteDevServer) {
      // The guides served below come from the docs build, which cites the hashed copies.
      const copies = new Map(hashedCopies(`${fontUrls()}\n${landingStyles()}`));
      server.middlewares.use((req, res, next) => {
        const path = new URL(req.url ?? "/", "http://localhost").pathname;
        const copy = copies.get(path.slice(1));
        if (copy) {
          res.setHeader("Content-Type", path.endsWith(".png") ? "image/png" : "font/woff2");
          res.setHeader("Cache-Control", "no-store");
          res.end(copy);
          return;
        }
        const sheet = path.slice(1);
        if (isLandingSheet(sheet)) {
          res.setHeader("Content-Type", "text/css; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(landingSheets[sheet]());
          return;
        }
        // A panel navigation gets console.html, as from the Worker (asset-fallback.ts); Vite's
        // own fallback would answer it with index.html and the landing.
        if (
          (req.method === "GET" || req.method === "HEAD") &&
          (req.headers.accept ?? "").includes("text/html") &&
          path !== "/" &&
          !path.includes(".") &&
          !isDocsPath(path) &&
          !path.startsWith("/@") &&
          !path.startsWith("/__") &&
          !path.startsWith("/api/")
        ) {
          req.url = "/console.html";
          return next();
        }
        if (path !== "/docs.data" && path !== "/docs" && !path.startsWith("/docs/")) return next();
        if (path === "/docs") {
          res.writeHead(302, { Location: "/docs/" }).end();
          return;
        }
        const file = [path.endsWith("/") ? `${path}index.html` : path, `${path}.html`]
          .map((candidate) => join(docs, candidate))
          .find(
            (candidate) =>
              candidate.startsWith(docs) && existsSync(candidate) && statSync(candidate).isFile(),
          );
        // The Worker's rule (page-request.mjs) for which misses get the docs' 404 page.
        if (
          !file &&
          existsSync(join(docs, "docs/404.html")) &&
          isDocsPath(path) &&
          isPagePath(path) &&
          acceptsHtml(req.headers.accept)
        ) {
          res.statusCode = 404;
          res.setHeader("Content-Type", htmlType);
          res.setHeader("Cache-Control", "no-store");
          res.end(readFileSync(join(docs, "docs/404.html")));
          return;
        }
        if (!file) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(
            existsSync(docs)
              ? "Página inexistente na documentação."
              : "Documentação não compilada. Use `vp run docs:dev` para editar ou `vp run docs:build` para servir aqui.",
          );
          return;
        }
        res.setHeader("Content-Type", contentTypes[extname(file)] ?? "application/octet-stream");
        res.setHeader("Cache-Control", "no-store");
        res.end(readFileSync(file));
      });
    },
  } satisfies Plugin;
}
