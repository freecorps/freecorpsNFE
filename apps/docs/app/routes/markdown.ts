import { guideFiles } from "../lib/markdown.server.ts";
import { apiMarkdownFiles } from "../lib/openapi.server.ts";

// Prerendered into /docs/markdown.json, which scripts/build.mjs splits into
// /docs/<page>.md (guides) and /docs/api/<operation>.md, then removes: React
// Router has no route for a path that ends in ".md" after a dynamic segment.
export async function loader() {
  return Response.json({ ...(await guideFiles()), ...apiMarkdownFiles() });
}
