import { basename } from "node:path";
import { loader } from "fumadocs-core/source";
import { apiSlug } from "./openapi.ts";
import { apiMeta, apiPageDescription, openapiServer } from "./openapi.server.ts";
import { docs } from "./source.ts";

// Guides (MDX) and the API reference (generated from the OpenAPI) in one
// tree. Build time only: route loaders and the search index read it.
// One document per operation (see openapi.server.ts): the document id is the
// operationId, and the page lives at /docs/api/<operationId in lower case>.
const reference = await openapiServer.staticSource({
  baseDir: "api",
  name: (entry: { schemaId: string }) => apiSlug(entry.schemaId),
});

// The library describes each page with the operation's Markdown (the body's
// text); the page gets its plain sentence instead (openapi.server.ts).
const pages = reference.files.map((file) =>
  file.type === "page"
    ? {
        ...file,
        data: {
          ...file.data,
          description: apiPageDescription(basename(file.path).replace(/\.\w+$/, "")),
        },
      }
    : file,
);

export const source = loader(
  {
    docs: docs.toFumadocsSource(),
    api: {
      files: [...pages, { type: "meta", path: "api/meta.json", data: apiMeta() }],
    },
  },
  { baseUrl: "/docs", plugins: [openapiServer.loaderPlugin()] },
);
