import { expect, it } from "vite-plus/test";
import { openApi } from "./external-contract.mjs";
import { methodOf, resourceOf, sdkResources } from "./sdk-resources.mjs";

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
