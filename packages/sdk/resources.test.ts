import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { FreecorpsClient, type ResponseOf } from "./src/index";
import { resourceOperations } from "./src/resources";
import { routes } from "../contracts/src/external";

const requestId = "request-test";
const client = (send: typeof fetch = vi.fn<typeof fetch>()) =>
  new FreecorpsClient({
    baseUrl: "https://example.invalid",
    apiKey: "synthetic",
    environment: "sandbox",
    fetch: send,
  });
/** The client with `call` replaced, to read how each method splits its arguments. */
const spied = () => {
  const sdk = client();
  const call = vi.spyOn(sdk, "call").mockResolvedValue({ data: {}, requestId } as never);
  return { sdk, call };
};

describe("generated resource methods (#149)", () => {
  it("send path arguments, query and body to call, with the call options untouched", async () => {
    const { sdk, call } = spied();
    const signal = new AbortController().signal;
    await sdk.companies.list({ limit: 20 });
    await sdk.companies.list();
    await sdk.documents.get("document", { companyId: "company", versionId: "version" });
    await sdk.imports.confirm("import", "file", { signal });
    await sdk.webhooks.rotateSecret(
      "endpoint",
      { expectedVersion: 3, overlapMs: 0 },
      { idempotencyKey: "rotation-0001" },
    );
    await sdk.documents.reprocess(
      "document",
      { companyId: "company" },
      { idempotencyKey: "reprocess" },
    );
    await sdk.capabilities.get({ signal });
    expect(call.mock.calls).toEqual([
      ["listCompanies", { path: {}, query: { limit: 20 }, body: {} }, undefined],
      ["listCompanies", { path: {}, query: {}, body: {} }, undefined],
      [
        "getDocument",
        {
          path: { documentId: "document" },
          query: { companyId: "company", versionId: "version" },
          body: {},
        },
        undefined,
      ],
      [
        "confirmImport",
        { path: { importId: "import", fileId: "file" }, query: {}, body: {} },
        { signal },
      ],
      [
        "rotateWebhookSecret",
        { path: { endpointId: "endpoint" }, query: {}, body: { expectedVersion: 3, overlapMs: 0 } },
        { idempotencyKey: "rotation-0001" },
      ],
      [
        "reprocessDocument",
        { path: { documentId: "document" }, query: { companyId: "company" }, body: {} },
        { idempotencyKey: "reprocess" },
      ],
      ["getCapabilities", { path: {}, query: {}, body: {} }, { signal }],
    ]);
  });

  it("sends a binary download to the client method, with only the signal", async () => {
    const sdk = client();
    const download = vi
      .spyOn(sdk, "downloadIssuanceArtifact")
      .mockResolvedValue(new Uint8Array([1]));
    const original = vi.spyOn(sdk, "downloadOriginal").mockResolvedValue(new Uint8Array([2]));
    const signal = new AbortController().signal;
    await expect(
      sdk.issuances.downloadArtifact("issuance", "artifact", { companyId: "company" }, { signal }),
    ).resolves.toEqual(new Uint8Array([1]));
    await sdk.documents.downloadOriginal("artifact", { companyId: "company" });
    expect(download).toHaveBeenCalledWith(
      { issuanceId: "issuance", artifactId: "artifact", companyId: "company" },
      signal,
    );
    expect(original).toHaveBeenCalledWith(
      { artifactId: "artifact", companyId: "company" },
      undefined,
    );
  });

  it("covers every JSON route once and shadows no client member", () => {
    const operations = Object.values(resourceOperations).flatMap((methods) =>
      Object.values(methods),
    );
    const json = operations.filter((o) => !o.transfer).map((o) => o.operation);
    expect(json.toSorted((a, b) => a.localeCompare(b))).toEqual(
      Object.keys(routes).toSorted((a, b) => a.localeCompare(b)),
    );
    expect(operations.filter((o) => o.transfer).map((o) => o.operation)).toEqual(
      expect.arrayContaining(["downloadOriginal", "downloadDanfe", "downloadIssuanceArtifact"]),
    );
    const members = Object.getOwnPropertyNames(FreecorpsClient.prototype);
    for (const resource of Object.keys(resourceOperations)) expect(members).not.toContain(resource);
    for (const operation of operations)
      if (operation.transfer) expect(members).toContain(operation.operation);
  });

  it("keeps the retries and the idempotency key of call on the wire", async () => {
    const reserved = { data: { importId: "import", fileIds: ["file"], reused: false }, requestId };
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("Bad Gateway", { status: 502, headers: { "Retry-After": "0" } }),
      )
      .mockResolvedValueOnce(Response.json(reserved));
    const params = {
      companyId: "company",
      files: [{ name: "nota.xml", size: 1, sha256: "a".repeat(64) }],
    };
    await expect(
      client(send).imports.reserve(params, { idempotencyKey: "same-intent" }),
    ).resolves.toEqual(reserved);
    expect(send).toHaveBeenCalledTimes(2);
    const [first, second] = send.mock.calls.map(([, init]) => init!);
    expect(second!.body).toBe(first!.body);
    expect(JSON.parse(first!.body as string)).toEqual(params);
    expect(first!.headers).toMatchObject({ "Idempotency-Key": "same-intent" });
    expect(second!.headers).toEqual(first!.headers);
  });

  it("refuses, before any request, what call refuses", async () => {
    const send = vi.fn<typeof fetch>();
    const sdk = client(send);
    await expect(
      sdk.imports.reserve({
        companyId: "company",
        files: [{ name: "a.xml", size: 1, sha256: "a".repeat(64) }],
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REQUIRED" });
    await expect(sdk.documents.get("", { companyId: "company" })).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
    // A field the route does not have goes to the body, which the contract rejects.
    await expect(sdk.companies.list({ limit: 20, extra: true } as never)).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
    await expect(sdk.companies.list("20" as never)).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("builds the URL from the positional path and the query", async () => {
    const page = { data: { page: [], nextCursor: null, versionId: "version" }, requestId };
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json(page));
    await client(send).documents.items("doc/1", {
      companyId: "company",
      versionId: "version",
      limit: 25,
    });
    const url = send.mock.calls[0]![0] as URL;
    expect(url.pathname).toBe("/v1/documents/doc%2F1/items");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      companyId: "company",
      versionId: "version",
      limit: "25",
    });
  });
});

// Checked by `vp check`, never run: the generated signatures refuse what the route refuses.
function signatures(sdk: FreecorpsClient) {
  // @ts-expect-error The document id is positional and required.
  void sdk.documents.get({ companyId: "company" });
  // @ts-expect-error The params of a route with a required field are required.
  void sdk.documents.get("document");
  // @ts-expect-error The query limit is a number.
  void sdk.companies.list({ limit: "20" });
  // @ts-expect-error A field the route does not have.
  void sdk.companies.list({ limits: 20 });
  // @ts-expect-error companyId is required in the query of listDocuments.
  void sdk.documents.list({ limit: 20 });
  // @ts-expect-error The idempotency key is an option of call, not a field of the body.
  void sdk.webhooks.rotateSecret("endpoint", { idempotencyKey: "rotation-0001" });
  // @ts-expect-error Two path arguments.
  void sdk.imports.confirm("import");
  // @ts-expect-error A route without query or body takes the options right after the path.
  void sdk.exports.get("export", { companyId: "company" });
  expectTypeOf(sdk.companies.list).returns.resolves.toEqualTypeOf<ResponseOf<"listCompanies">>();
  expectTypeOf(sdk.documents.downloadOriginal).returns.resolves.toEqualTypeOf<Uint8Array>();
  expectTypeOf(sdk.documents.items).parameter(1).toEqualTypeOf<{
    companyId: string;
    cursor?: string | undefined;
    limit?: number | undefined;
    versionId: string;
  }>();
}
void signatures;
