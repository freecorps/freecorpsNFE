import { v } from "convex/values";

/**
 * `free` is the Sandbox plan: no charge, Sandbox only (its Production note quota is zero). It was
 * the "Gratuito" until #708, which moved the entry plan with Production to `essential`, paid.
 */
export const catalogTier = v.union(
  v.literal("free"),
  v.literal("essential"),
  v.literal("intermediate"),
  v.literal("large"),
);
export const assignedTier = v.union(catalogTier, v.literal("custom"));
export const isCatalogTier = (tier: string): tier is typeof catalogTier.type =>
  tier === "free" || tier === "essential" || tier === "intermediate" || tier === "large";
export const paidTier = v.union(
  v.literal("essential"),
  v.literal("intermediate"),
  v.literal("large"),
);
export const planCapacity = v.object({
  filesBytes: v.number(),
  databaseBytes: v.number(),
  companies: v.number(),
  members: v.number(),
  projects: v.number(),
  downloadsBytes: v.number(),
  exportsCount: v.number(),
  exportsBytes: v.number(),
  restReads: v.number(),
});
export type CatalogTier = typeof catalogTier.type;
const MiB = 2 ** 20;
const GiB = 2 ** 30;
/**
 * Integer cents; no shared vendor allowance is granted afresh to each customer. `annualCents` is
 * 12 months for the price of 10 (ADR 0010, decision 4.2), sold only once `annualEnabled` holds
 * and the tier has a yearly lookup key (`ANNUAL_PRICE_LOOKUP_KEYS`).
 */
export const PLATFORM_PLANS = {
  free: {
    name: "Sandbox",
    monthlyCents: 0,
    concurrency: 1,
    // Sandbox only (#708): zero new notes a month in Production refuse its imports, captures and
    // issuances there; `imports` and `captures` are the Sandbox's test quota.
    limits: {
      imports: 100,
      captures: 100,
      registry: 10,
      bytes: 64 * MiB,
      deliveries: 300,
      notes: 0,
    },
    capacity: {
      filesBytes: 128 * MiB,
      databaseBytes: 32 * MiB,
      companies: 1,
      members: 2,
      projects: 1,
      downloadsBytes: 256 * MiB,
      exportsCount: 2,
      exportsBytes: 256 * MiB,
      restReads: 2000,
    },
    monthlySubsidyCents: 1700,
  },
  essential: {
    name: "Essencial",
    monthlyCents: 5000,
    // Decided price of its annual, not sold yet: no yearly lookup key and no offer (#708).
    annualCents: 50000,
    concurrency: 1,
    // In Production, 100 new notes a month gate imports and captures together (ADR 0010,
    // decision 10); `imports` and `captures` stay the sandbox's test quota.
    limits: {
      imports: 100,
      captures: 100,
      registry: 10,
      bytes: 64 * MiB,
      deliveries: 300,
      notes: 100,
    },
    capacity: {
      filesBytes: 128 * MiB,
      databaseBytes: 32 * MiB,
      companies: 1,
      members: 2,
      projects: 1,
      downloadsBytes: 256 * MiB,
      exportsCount: 2,
      exportsBytes: 256 * MiB,
      restReads: 2000,
    },
    monthlySubsidyCents: 0,
  },
  intermediate: {
    name: "Intermediário",
    monthlyCents: 14900,
    annualCents: 149000,
    concurrency: 2,
    limits: { imports: 1000, captures: 1000, registry: 100, bytes: 128 * MiB, deliveries: 3000 },
    capacity: {
      filesBytes: 512 * MiB,
      databaseBytes: 64 * MiB,
      companies: 5,
      members: 5,
      projects: 3,
      downloadsBytes: GiB,
      exportsCount: 10,
      exportsBytes: GiB,
      restReads: 10000,
    },
    monthlySubsidyCents: 0,
  },
  large: {
    name: "Grande",
    monthlyCents: 49900,
    annualCents: 499000,
    concurrency: 4,
    limits: { imports: 5000, captures: 5000, registry: 500, bytes: 512 * MiB, deliveries: 15000 },
    capacity: {
      filesBytes: 2 * GiB,
      databaseBytes: 256 * MiB,
      companies: 10,
      members: 15,
      projects: 10,
      downloadsBytes: 4 * GiB,
      exportsCount: 30,
      exportsBytes: 4 * GiB,
      restReads: 50000,
    },
    monthlySubsidyCents: 0,
  },
} as const;
