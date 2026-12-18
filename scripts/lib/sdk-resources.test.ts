import { expect, it } from "vite-plus/test";
import { openApi } from "./external-contract.mjs";
import { listFormatFailures, paginatedRoutes, sdkResources } from "./sdk-resources.mjs";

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

it("accepts a new list only in data.page and keeps the four earlier lists in their format (#887)", () => {
  expect(listFormatFailures(openApi())).toEqual([]);
  const document = openApi();
  const schemas = document.components.schemas as Record<string, object>;
  // A new list answering `data` as an array, the format of listCompanies.
  schemas.listIssuancesResponse = structuredClone(schemas.listCompaniesResponse!);
  // A new list in a shape listFormat does not know, without cursor.
  schemas.listMunicipalitiesResponse = {
    type: "object",
    properties: { data: { type: "object", properties: { results: { type: "array" } } } },
  };
  // An earlier list moved to data.page without updating its record.
  schemas.listWebhookDeliveriesResponse = structuredClone(schemas.listDocumentsResponse!);
  expect(listFormatFailures(document)).toEqual([
    "listMunicipalities: lista sem formato reconhecido",
    "listIssuances: lista em top-level, esperado page",
    "listWebhookDeliveries: lista em page, esperado items",
  ]);
});
