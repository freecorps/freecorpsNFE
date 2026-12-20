import { createHash } from "node:crypto";
import { ConvexError } from "convex/values";
import { it, expect, vi } from "vite-plus/test";
import { api } from "./_generated/api";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { publicError } from "./lib/publicErrors";
import { fixture } from "../../tests/helpers/imports";

/**
 * #314: a batch whose canonical identity passes the 32 KiB of `canonicalRequest` is the caller's
 * request, not an unavailable service. Today's limits (16 KiB of REST body, 20 files with names
 * of up to 180 characters) keep a real batch below it, so the limit is simulated: the identity
 * of a batch with `limite.xml` exceeds it.
 */
const overLimit = vi.hoisted(() => "limite.xml");
vi.mock("./lib/operationValues", async (actual) => {
  const values = await actual<typeof import("./lib/operationValues")>();
  return {
    ...values,
    canonicalRequest: (json: string) => {
      if (json.includes(overLimit)) throw new Error("INVALID_REQUEST");
      return values.canonicalRequest(json);
    },
  };
});
usePlatformEnvironment({
  siteUrl: "http://localhost:5190",
  convexSiteUrl: "http://127.0.0.1:3239",
  secret: "synthetic-import-limit-secret",
});

it("lote acima do limite canônico é recusado como INVALID_REQUEST pela REST e pelo console", async () => {
  const f = await fixture();
  const files = [
    {
      name: overLimit,
      size: f.bytes.length,
      sha256: createHash("sha256").update(f.bytes).digest("hex"),
    },
  ];
  const response = await f.request("/v1/imports", "POST", { companyId: f.scope.companyId, files });
  expect(response.status).toBe(400);
  expect((await response.json()).error).toMatchObject({
    code: "INVALID_REQUEST",
    retryable: false,
  });
  const owner = await person(f.t, f.scope.organizationId, "owner");
  const refusal: unknown = await owner
    .mutation(api.imports.reserve, {
      organizationId: f.scope.organizationId,
      companyId: f.scope.companyId,
      environment: "sandbox",
      key: "over-limit",
      files,
    })
    .then(
      () => null,
      (error: unknown) => error,
    );
  expect(refusal).toBeInstanceOf(ConvexError);
  expect(publicError(refusal)).toMatchObject({ status: 400, error: { code: "INVALID_REQUEST" } });
  expect(await f.t.run((ctx) => ctx.db.query("imports").take(1))).toHaveLength(0);
});
