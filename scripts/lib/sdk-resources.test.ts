import { expect, it } from "vite-plus/test";
import { openApi } from "./external-contract.mjs";
import {
  methodOf,
  paginatedRoutes,
  renderSdkResources,
  resourceOf,
  sdkResources,
} from "./sdk-resources.mjs";

it("groups by the first path segment and names by the operationId without the noun", () => {
  expect(
    ["/v1/companies", "/v1/webhook-endpoints/{id}", "/v1/document-artifacts", "/v1/registry/x"].map(
      resourceOf,
    ),
  ).toEqual(["companies", "webhooks", "documents", "registry"]);
  expect(
    [
      ["listCompanies", "companies"],
      ["getCompany", "companies"],
      ["rotateWebhookSecret", "webhooks"],
      ["listWebhookDeliveries", "webhooks"],
      ["documentItems", "documents"],
      ["getCapabilities", "capabilities"],
      ["getRegistry", "registry"],
      ["controlCapture", "connections"],
    ].map(([id, resource]) => methodOf(id!, resource!)),
  ).toEqual([
    "list",
    "get",
    "rotateSecret",
    "listDeliveries",
    "items",
    "get",
    "get",
    "controlCapture",
  ]);
});

it("refuses a field in both query and body, and a repeated method", () => {
  const document = openApi();
  const reprocess = document.paths["/v1/documents/{documentId}/reprocess"]!.post as {
    requestBody: { content: { "application/json": { schema: object } } };
  };
  reprocess.requestBody.content["application/json"].schema = {
    type: "object",
    properties: { companyId: { type: "string" } },
  };
  expect(() => sdkResources(document)).toThrow("campo companyId na query e no body");

  const again = openApi();
  again.paths["/v1/companies/copy"] = {
    get: { ...again.paths["/v1/companies"]!.get, operationId: "listCompanies" },
  };
  expect(() => sdkResources(again)).toThrow("companies.list vazio ou repetido");
});

it("refuses a transfer without a rule in the generator", () => {
  const document = openApi();
  document.paths["/v1/exports/{exportId}/stream"] = {
    get: { operationId: "streamExport", parameters: [] },
  };
  expect(() => sdkResources(document)).toThrow("streamExport: transferência sem regra");
});

it("marks each paginated list with where its page and cursor are, from the contract (#661)", () => {
  const routes = new Map(paginatedRoutes(openApi()));
  expect(routes.get("listDocuments")).toBe("page");
  expect(routes.get("listCompanies")).toBe("top-level");
  expect(routes.get("listWebhookDeliveries")).toBe("items");
  // Lists that come whole, and pages without a list, are not paginated.
  expect(routes.has("importHistory")).toBe(false);
  expect(routes.has("listWebhookEndpoints")).toBe(false);
  expect(routes.has("getCompany")).toBe(false);
  expect(renderSdkResources(openApi())).toContain('listWebhookDeliveries: "items",');
});

it("refuses a paginated list without a cursor in the query", () => {
  const document = openApi();
  const parts = document.paths["/v1/exports/{exportId}/parts"]!.get as {
    parameters: { in: string; name: string }[];
  };
  parts.parameters = parts.parameters.filter((p) => p.name !== "cursor");
  expect(() => paginatedRoutes(document)).toThrow("exportParts: lista paginada sem cursor");
});

it("refuses a cursor on a route whose response has no page format, except getCompany", () => {
  const document = openApi();
  const capabilities = document.paths["/v1/capabilities"]!.get as {
    parameters?: { in: string; name: string; schema: object }[];
  };
  capabilities.parameters = [
    ...(capabilities.parameters ?? []),
    { in: "query", name: "cursor", schema: { type: "string" } },
  ];
  expect(() => paginatedRoutes(document)).toThrow(
    "getCapabilities: cursor na query, mas a resposta não tem um formato de página",
  );
  expect(() => paginatedRoutes(openApi())).not.toThrow();
});
