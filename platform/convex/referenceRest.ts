import { jsonRoute } from "./lib/externalHttp";
import { internal } from "./_generated/api";
import { deny } from "./lib/organizationAccess";
import type { ReferenceDataset } from "../../packages/contracts/src/references";

export const route = jsonRoute(
  { notFound: "Referência não encontrada." },
  async ({ ctx, url, ...input }) => {
    const match =
      /^\/v1\/references\/(municipalities|ncm|cfop|cst-ibs-cbs|cclasstrib|ccredpres)(?:\/(\d+))?$/.exec(
        url.pathname,
      );
    // The classifications of a CST are a cClassTrib listing restricted to that CST.
    const classifications = /^\/v1\/references\/cst-ibs-cbs\/(\d+)\/classifications$/.exec(
      url.pathname,
    );
    if (!match && !classifications) return deny("NOT_FOUND", { reason: "UNKNOWN_ROUTE" });
    const environment = input.environment;
    if (environment !== "sandbox" && environment !== "production")
      return deny("ENVIRONMENT_DENIED");
    const companyId = url.searchParams.get("companyId");
    if (!companyId || !/^[a-z0-9]{16,64}$/.test(companyId)) return deny("NOT_FOUND");
    const data = await ctx.runQuery(internal.references.rest, {
      keyHash: input.keyHash,
      environment,
      companyId,
      dataset: classifications ? "cclasstrib" : (match![1] as ReferenceDataset),
      date: url.searchParams.get("date") ?? new Date().toISOString().slice(0, 10),
      ...(classifications ? { cst: classifications[1]! } : {}),
      ...(match?.[2] ? { code: match[2] } : {}),
      ...(url.searchParams.has("version") ? { version: url.searchParams.get("version")! } : {}),
      ...(url.searchParams.has("q") ? { q: url.searchParams.get("q")! } : {}),
      ...(url.searchParams.has("cursor") ? { cursor: url.searchParams.get("cursor")! } : {}),
      ...(url.searchParams.has("limit") ? { limit: Number(url.searchParams.get("limit")) } : {}),
    });
    return { data };
  },
);
