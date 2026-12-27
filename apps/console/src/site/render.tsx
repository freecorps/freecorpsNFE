import { renderToStaticMarkup } from "react-dom/server";
import { HomePage } from "./landing/home.tsx";

// Static HTML for the landing. The console build runs this once; the dev
// server runs it per request. Nothing here touches the browser. The guides
// under /docs are a separate app (apps/docs), copied in by site-plugin.ts.
export const landing = () => keepNames(renderToStaticMarkup(<HomePage />));

// "NF-e" and its kin never break at the hyphen. The span goes in here because CSS has no rule
// for it and the names appear in most sentences. Code, drawings and attributes stay as they are.
const names = /\b(?:NFS?-e|NFC-e|SHA-256)\b/g;
const keepNames = (html: string) =>
  html.replace(/<(svg|pre|code)\b[^]*?<\/\1>|<[^>]*>|[^<]+/g, (part) =>
    part.startsWith("<") ? part : part.replace(names, '<span class="term">$&</span>'),
  );
