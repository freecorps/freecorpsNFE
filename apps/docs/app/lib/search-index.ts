import type { AdvancedIndex } from "fumadocs-core/search/server";

// The engine behind createFromSource, for tests that search an index the way the browser does.
export { initAdvancedSearch } from "fumadocs-core/search/server";

// A reference page is titled in Portuguese ("Listar documentos"), but an
// integrator searches by what the SDK, the OpenAPI and the logs call it:
// `listDocuments`, or the route `GET /v1/documents`. The page shows them under
// the title and in the request box, outside the content Fumadocs indexes, so
// the search gets them as the page's first text block (#707).
export type OperationRef = { operationId: string; method: string; path: string };

export function withOperation(index: AdvancedIndex, operation: OperationRef | undefined) {
  if (!operation) return index;
  const { contents, headings } = index.structuredData;
  return {
    ...index,
    structuredData: {
      headings,
      contents: [
        {
          heading: undefined,
          content: `${operation.operationId} ${operation.method.toUpperCase()} ${operation.path}`,
        },
        ...contents,
      ],
    },
  };
}
