// @vitest-environment jsdom
import { expect, it, vi } from "vite-plus/test";
import { router } from "../routes";

// The real client would open a connection to the deployment of this checkout.
vi.mock("../lib/convex-client", () => ({ convex: {} }));

/** What the documents route keeps of an address, as the router read it. */
const kept = (address: string) => {
  const search = router.options.parseSearch(address);
  const { validateSearch } = router.routesByPath["/app/$organizationSlug/documents"].options;
  return (validateSearch as (search: Record<string, unknown>) => object)(search);
};

it("o endereço de Documentos só guarda página e quantidade que a lista aceita (#1360)", () => {
  expect(kept("?page=3&perPage=50&aba=json")).toMatchObject({
    page: 3,
    perPage: "50",
    aba: "json",
  });
  // The first page has no number, and what is not a page is the first one.
  for (const page of ["1", "0", "-2", "1.5", "abc", "1e99"])
    expect(kept(`?page=${page}`)).toMatchObject({ page: undefined });
  expect(kept("?perPage=30&aba=7")).toMatchObject({ perPage: undefined, aba: undefined });
});
