import type { StructuredData } from "fumadocs-core/mdx-plugins";
import { createFromSource } from "fumadocs-core/search/server";
import { operationBySlug } from "../lib/openapi.server.ts";
import { withOperation } from "../lib/search-index.ts";
import { source } from "../lib/source.server.ts";

// Prerendered once into /docs/search.json; the browser downloads it and
// searches locally. There is no search server.
type Page = ReturnType<typeof source.getPages>[number];

// Fumadocs' own index (title, description, headings and text of each page),
// plus, on a reference page, the operation's identifier and route.
async function buildIndex(page: Page) {
  const data = page.data as {
    title?: string;
    description?: string;
    structuredData?: StructuredData | (() => Promise<StructuredData>);
    load?: () => Promise<{ structuredData: StructuredData }>;
  };
  const structuredData =
    typeof data.structuredData === "function"
      ? await data.structuredData()
      : (data.structuredData ?? (await data.load!()).structuredData);
  const index = {
    title: data.title ?? page.slugs.at(-1) ?? "",
    description: data.description,
    url: page.url,
    id: page.url,
    structuredData,
  };
  return withOperation(
    index,
    page.slugs[0] === "api" ? operationBySlug.get(page.slugs[1] ?? "") : undefined,
  );
}

const server = createFromSource(source, { buildIndex });

export async function loader() {
  return server.staticGET();
}
