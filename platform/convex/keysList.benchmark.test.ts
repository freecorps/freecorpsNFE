import { expect, it } from "vite-plus/test";
import { query, type QueryCtx } from "./_generated/server";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import * as keys from "./keys";
import { TERMS_OF_USE_VERSION } from "./lib/termsOfUseArchive";
import { platformTest, signedIn, usePlatformEnvironment } from "../../tests/helpers/platform";

/**
 * Reads of the project's keys (#1021) with many keys over the same companies: each company and its
 * concession are read once per query, whatever the number of keys, and `keys.usable` does not read
 * the revoked history.
 */
const NOW = Date.UTC(2026, 9, 23, 15);
usePlatformEnvironment({
  siteUrl: "http://localhost:5203",
  convexSiteUrl: "http://127.0.0.1:3263",
  secret: "synthetic-keys-benchmark",
  now: NOW,
});

type Metrics = { databaseQueries: number; documentsRead: number; bytesRead: number };

async function scenario(size: { keys: number; companies: number; revoked?: number }) {
  let last: Metrics | null = null;
  const measured = (name: "list" | "usable") => {
    const { _handler } = keys[name] as unknown as {
      _handler: (ctx: QueryCtx, args: unknown) => Promise<unknown>;
    };
    return query({
      handler: async (ctx, args) => {
        const result = await _handler(ctx, args);
        const used = await ctx.meta.getTransactionMetrics();
        last = {
          databaseQueries: used.databaseQueries.used,
          documentsRead: used.documentsRead.used,
          bytesRead: used.bytesRead.used,
        };
        return result;
      },
    });
  };
  const t = platformTest({
    "../../platform/convex/keys.ts": async () => ({
      ...keys,
      list: measured("list"),
      usable: measured("usable"),
    }),
  });
  const { client: owner } = await signedIn(t);
  const { organizationId } = await owner.mutation(api.organizations.create, {
    name: "Equipe sintética",
    slug: "benchmark-1021",
    termsOfUse: TERMS_OF_USE_VERSION ?? undefined,
  });
  const { projectId } = await owner.mutation(api.projects.create, {
    organizationId,
    name: "Integração sintética",
    externalReference: "benchmark",
  });
  const { companyId } = await owner.mutation(api.companies.create, {
    organizationId,
    cnpj: "00000000000191",
    name: "Empresa sintética",
    address: {
      street: "Rua sintética",
      number: "1",
      complement: "",
      district: "Centro",
      city: "Cidade sintética",
      state: "SP",
      postalCode: "01000-000",
    },
  });
  const companyIds = await t.run(async (ctx) => {
    const ids: Id<"companies">[] = [];
    const project = (await ctx.db.get("projects", projectId))!;
    const scopes = ["companies:read" as const];
    const first = (await ctx.db.get("companies", companyId))!;
    const { _id, _creationTime, ...fields } = first;
    for (let c = 0; c < size.companies; c++) {
      const id =
        c === 0
          ? first._id
          : await ctx.db.insert("companies", { ...fields, cnpj: String(c).padStart(14, "0") });
      ids.push(id);
      await ctx.db.insert("projectCompanies", {
        organizationId,
        projectId,
        companyId: id,
        scopes,
        environments: ["sandbox"],
        active: true,
        version: 1,
        accessEpoch: 0,
      });
    }
    for (let k = 0; k < size.keys + (size.revoked ?? 0); k++)
      await ctx.db.insert("apiKeys", {
        organizationId,
        projectId,
        projectEpoch: project.accessEpoch,
        name: `Chave ${k}`,
        keyHash: String(k).padStart(64, "0"),
        prefix: "fnfe_sintetic",
        scopes,
        environment: "sandbox",
        companyIds: ids,
        grantEpochs: ids.map(() => 0),
        expiresAt: NOW + 86_400_000,
        revokedAt: k < size.keys ? null : NOW,
        rotatedAt: null,
        createdAt: NOW,
        creatorMembershipId: project.creatorMembershipId,
      });
    return ids;
  });
  const scope = { organizationId, projectId, contextKey: "benchmark-1021" };
  const list = await owner.query(api.keys.list, {
    ...scope,
    paginationOpts: { numItems: 50, cursor: null },
  });
  expect(list.page).toHaveLength(Math.min(50, size.keys + (size.revoked ?? 0)));
  expect(list.page.every((key) => !key.concessionsChanged)).toBe(true);
  const listed = last!;
  const usable = await owner.query(api.keys.usable, {
    ...scope,
    asOf: NOW,
    choice: { environment: "sandbox", scopes: ["companies:read"], companyIds },
  });
  expect(usable.keys).toHaveLength(Math.min(20, size.keys));
  return { list: listed, usable: last! };
}

it("reads each company and concession once, however many keys share them", async () => {
  const all = await scenario({ keys: 50, companies: 50 });
  const fewKeys = await scenario({ keys: 10, companies: 50 });
  const fewCompanies = await scenario({ keys: 50, companies: 10 });
  const history = await scenario({ keys: 10, companies: 50, revoked: 300 });
  // Forty keys more: their own rows, and no other query.
  expect(all.list.documentsRead - fewKeys.list.documentsRead).toBe(40);
  expect(all.list.databaseQueries).toBe(fewKeys.list.databaseQueries);
  // Forty companies more: the company and its concession.
  expect(all.list.documentsRead - fewCompanies.list.documentsRead).toBe(80);
  // The revoked history costs `usable` nothing.
  expect(history.usable).toEqual(fewKeys.usable);
});
