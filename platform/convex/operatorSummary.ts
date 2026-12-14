import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { buildSha } from "./buildInfo";
import { requirePlatformEnvironment } from "./environment";
import { freecorpsTarget } from "./issuanceFiscal";
import { certificateHead } from "./lib/certificateAccess";
import { certificateState } from "./lib/certificateValues";
import { companyKind } from "./lib/companyValues";
import { captureFiscalHalted } from "./lib/fiscalCaptureRelease";
import { issuanceRelease, issuanceReleaseState } from "./lib/issuanceRelease";
import { dpsSequencesOf, nfseProfileOf, sequenceView } from "./lib/nfseProfile";
import {
  comExtChoice,
  ibsCbsClassification,
  opSimpNac,
  pisCofinsClassification,
  regApTribSN,
  regEspTrib,
} from "./lib/nfseProfileValues";

/** Last four digits: enough for a person to recognize a CNPJ or fingerprint, never the whole. */
const suffix = (value: string) => value.slice(-4);

const summary = v.object({
  company: v.object({
    id: v.id("companies"),
    organizationId: v.id("organizations"),
    kind: companyKind,
    cnpjSuffix: v.string(),
    city: v.string(),
    state: v.string(),
  }),
  release: v.object({
    state: v.union(
      v.literal("none"),
      v.literal("released"),
      v.literal("withdrawn"),
      v.literal("cut"),
    ),
    blocked: v.boolean(),
    updatedAt: v.union(v.number(), v.null()),
  }),
  certificate: v.union(
    v.null(),
    v.object({
      state: certificateState,
      version: v.number(),
      cnpjMatchesCompany: v.boolean(),
      fingerprintSuffix: v.union(v.string(), v.null()),
      notAfter: v.union(v.number(), v.null()),
    }),
  ),
  profile: v.union(
    v.null(),
    v.object({
      municipalityCode: v.string(),
      opSimpNac,
      regApTribSN: v.optional(regApTribSN),
      regEspTrib,
      dpsSeries: v.string(),
      campinasDpsSeries: v.optional(v.string()),
      hasMunicipalRegistration: v.boolean(),
      hasIssuerEmail: v.boolean(),
      version: v.number(),
      activities: v.array(
        v.object({
          code: v.string(),
          cnae: v.string(),
          lc116Item: v.string(),
          cTribNac: v.string(),
          nbs: v.optional(v.string()),
          cTribMun: v.optional(v.string()),
          cTribMunAtSefin: v.optional(v.boolean()),
          cPaisPrestacaoFromTaker: v.optional(v.boolean()),
          cPaisResultOmitted: v.optional(v.boolean()),
          ibsCbs: v.optional(ibsCbsClassification),
          approxTaxRates: v.optional(v.object({ federal: v.string(), state: v.string() })),
          comExt: v.optional(comExtChoice),
          pisCofins: v.optional(pisCofinsClassification),
        }),
      ),
    }),
  ),
  sequences: v.array(
    v.object({
      environment: v.string(),
      series: v.string(),
      start: v.number(),
      next: v.number(),
    }),
  ),
});

/**
 * What an operator needs to check a company before a fiscal step (release, profile, A1, DPS
 * numbering), for `bunx convex run operatorSummary:companyFiscal` with the deploy key. It is the
 * read the AGENTS.md rule points to instead of `convex data` over production tables: it returns
 * codes, states and suffixes only, never the certificate envelope, a CNPJ, an address line, the
 * municipal registration or an e-mail, so a failing script around it cannot print them.
 */
export const companyFiscal = internalQuery({
  args: {
    organizationId: v.optional(v.id("organizations")),
    companyId: v.optional(v.id("companies")),
    cnpj: v.optional(v.string()),
  },
  returns: summary,
  handler: async (ctx, target) => {
    const company = await freecorpsTarget(ctx, target);
    const [release, state, head, profile, sequences] = await Promise.all([
      issuanceRelease(ctx, company),
      issuanceReleaseState(ctx, company),
      certificateHead(ctx, company._id),
      nfseProfileOf(ctx, company._id),
      dpsSequencesOf(ctx, company._id),
    ]);
    const certId = head?.activeId ?? head?.latestId;
    const cert = certId ? await ctx.db.get("certificates", certId) : null;
    const own = cert && cert.companyId === company._id ? cert : null;
    return {
      company: {
        id: company._id,
        organizationId: company.organizationId,
        kind: company.kind,
        cnpjSuffix: suffix(company.cnpj),
        city: company.address.city,
        state: company.address.state,
      },
      release: {
        state,
        blocked: release?.blocked ?? false,
        updatedAt: release?.updatedAt ?? null,
      },
      certificate: own && {
        state: own.state,
        version: own.version,
        cnpjMatchesCompany: own.metadata?.cnpj === company.cnpj,
        fingerprintSuffix: own.metadata ? suffix(own.metadata.fingerprint) : null,
        notAfter: own.metadata?.notAfter ?? null,
      },
      profile: profile && {
        municipalityCode: profile.municipalityCode,
        opSimpNac: profile.opSimpNac,
        ...(profile.regApTribSN !== undefined ? { regApTribSN: profile.regApTribSN } : {}),
        regEspTrib: profile.regEspTrib,
        dpsSeries: profile.dpsSeries,
        ...(profile.campinasDpsSeries ? { campinasDpsSeries: profile.campinasDpsSeries } : {}),
        hasMunicipalRegistration: !!profile.municipalRegistration,
        hasIssuerEmail: !!profile.issuerEmail,
        version: profile.version,
        activities: profile.activities.map((a) => ({
          code: a.code,
          cnae: a.cnae,
          lc116Item: a.lc116Item,
          cTribNac: a.cTribNac,
          ...(a.nbs ? { nbs: a.nbs } : {}),
          ...(a.cTribMun ? { cTribMun: a.cTribMun } : {}),
          ...(a.cTribMunAtSefin ? { cTribMunAtSefin: true } : {}),
          ...(a.cPaisPrestacaoFromTaker ? { cPaisPrestacaoFromTaker: true } : {}),
          ...(a.cPaisResultOmitted ? { cPaisResultOmitted: true } : {}),
          ...(a.ibsCbs ? { ibsCbs: a.ibsCbs } : {}),
          ...(a.approxTaxRates ? { approxTaxRates: a.approxTaxRates } : {}),
          ...(a.comExt ? { comExt: a.comExt } : {}),
          ...(a.pisCofins ? { pisCofins: a.pisCofins } : {}),
        })),
      },
      sequences: sequences.map((row) => {
        const view = sequenceView(row);
        return {
          environment: view.environment,
          series: view.series,
          start: view.start,
          next: view.next,
        };
      }),
    };
  },
});

/**
 * The deployment's profile and fiscal switches, for operators and the release, gate and proof
 * scripts, which call it with the deploy key (`bunx convex run operatorSummary:deployment`).
 * The anonymous `/health` of the installation (the hosted site) answers only `status` and `sha`,
 * so nobody outside learns from it whether the real issuance or capture is open.
 */
export const deployment = internalQuery({
  args: {},
  returns: v.object({
    status: v.literal("ok"),
    appEnv: v.union(v.literal("development"), v.literal("validation"), v.literal("installation")),
    productEnv: v.union(v.literal("sandbox"), v.literal("production")),
    fiscalEnv: v.string(),
    issuanceFiscal: v.union(v.literal("enabled"), v.literal("disabled")),
    // `halted`: both variables open the capture, but the persisted general stop closes it (#424).
    captureFiscal: v.union(v.literal("enabled"), v.literal("disabled"), v.literal("halted")),
    sha: v.union(v.string(), v.null()),
  }),
  handler: async (ctx) => {
    const { appEnv, productEnv, fiscalEnv, issuanceFiscal, captureFiscal } =
      requirePlatformEnvironment();
    const halted = captureFiscal === "enabled" && (await captureFiscalHalted(ctx));
    return {
      status: "ok" as const,
      appEnv,
      productEnv,
      fiscalEnv,
      issuanceFiscal,
      captureFiscal: halted ? ("halted" as const) : captureFiscal,
      sha: buildSha,
    };
  },
});

/** How many rows of each kind `stopped` reads at most: a count at the cap reads as "or more". */
const STOPPED_CAP = {
  operations: 50,
  organizations: 1000,
  deliveries: 200,
  imports: 200,
  alerts: 500,
};
const tally = v.object({
  count: v.number(),
  /** The read stopped at the cap: there are at least `count`. */
  capped: v.boolean(),
  /** The oldest date of the kind (ms since the epoch), or null when there is none. */
  oldestAt: v.union(v.number(), v.null()),
});
const byKey = v.array(v.object({ key: v.string(), count: v.number() }));
function countBy<T>(rows: T[], key: (row: T) => string) {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1);
  return [...counts]
    .map(([k, count]) => ({ key: k, count }))
    .sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : 1));
}
function oldest(values: number[]) {
  return values.length ? Math.min(...values) : null;
}

/**
 * What is stopped across every organization of the deployment (#679), for
 * `bunx convex run operatorSummary:stopped`: operations paused or failed by task, the webhook
 * deliveries waiting or paused, the last ones that failed by code (#693: a destination down for
 * days ends its deliveries as `failed`, not paused), the import batches still open and the
 * delivery of the capture alerts. Numbers, states, task names and dates only: no organization,
 * company, request or response, so a script around it cannot print a customer's data. Each read is bounded
 * (`STOPPED_CAP`); a count at the cap says `capped`, and then the oldest date, tasks and codes
 * cover only the rows read (the operations of the first organizations read). Ages are now minus `oldestAt`: a query does
 * not read the clock.
 */
export const stopped = internalQuery({
  args: {},
  returns: v.object({
    operations: v.object({
      paused: v.object({ ...tally.fields, byTask: byKey, byCode: byKey }),
      failed: v.object({ ...tally.fields, byTask: byKey, byCode: byKey }),
      /** More organizations than were read: the operation counts cover only the first ones. */
      organizationsCapped: v.boolean(),
    }),
    webhooks: v.object({
      waiting: tally,
      paused: tally,
      /**
       * The last failed deliveries read (#693), by code: a failure stays until a resend, so this
       * is the latest ones, with the date of the newest attempt, not a count of open incidents.
       */
      failed: v.object({
        read: v.number(),
        capped: v.boolean(),
        /** When the newest one's last attempt was scheduled. */
        latestAt: v.union(v.number(), v.null()),
        byCode: byKey,
      }),
    }),
    imports: v.object({ open: tally }),
    captureAlerts: v.object({
      /** The last alerts read, newest first, counted by delivery state. */
      read: v.number(),
      byDelivery: byKey,
      oldestUndeliveredAt: v.union(v.number(), v.null()),
    }),
  }),
  handler: async (ctx) => {
    const organizations = await ctx.db.query("organizations").take(STOPPED_CAP.organizations + 1);
    const operationsIn = async (state: "paused" | "failed") => {
      const rows: Array<{ task: string; code: string; updatedAt: number }> = [];
      for (const organization of organizations.slice(0, STOPPED_CAP.organizations)) {
        const left = STOPPED_CAP.operations + 1 - rows.length;
        if (left <= 0) break;
        const page = await ctx.db
          .query("operations")
          .withIndex("by_organizationId_and_state", (q) =>
            q.eq("organizationId", organization._id).eq("state", state),
          )
          .take(left);
        for (const op of page)
          rows.push({ task: op.task.name, code: op.code ?? "", updatedAt: op.updatedAt });
      }
      const kept = rows.slice(0, STOPPED_CAP.operations);
      return {
        count: kept.length,
        capped: rows.length > STOPPED_CAP.operations,
        oldestAt: oldest(kept.map((row) => row.updatedAt)),
        byTask: countBy(kept, (row) => row.task),
        byCode: countBy(kept, (row) => row.code),
      };
    };
    const paused = await operationsIn("paused");
    const failed = await operationsIn("failed");

    const deliveriesIn = async (states: Array<"queued" | "retry_wait" | "paused">) => {
      const dates: number[] = [];
      let capped = false;
      for (const state of states) {
        const page = await ctx.db
          .query("webhookDeliveries")
          .withIndex("by_state_and_nextAttemptAt", (q) => q.eq("state", state))
          .take(STOPPED_CAP.deliveries + 1);
        capped ||= page.length > STOPPED_CAP.deliveries;
        dates.push(...page.slice(0, STOPPED_CAP.deliveries).map((row) => row.createdAt));
      }
      return { count: dates.length, capped, oldestAt: oldest(dates) };
    };

    const failedDeliveries = await ctx.db
      .query("webhookDeliveries")
      .withIndex("by_state_and_nextAttemptAt", (q) => q.eq("state", "failed"))
      .order("desc")
      .take(STOPPED_CAP.deliveries + 1);
    const failedKept = failedDeliveries.slice(0, STOPPED_CAP.deliveries);

    const open = await ctx.db
      .query("imports")
      .withIndex("by_completedAt_and_createdAt", (q) => q.eq("completedAt", undefined))
      .take(STOPPED_CAP.imports + 1);
    const openKept = open.slice(0, STOPPED_CAP.imports);

    const alerts = await ctx.db
      .query("captureAlerts")
      .withIndex("by_createdAt")
      .order("desc")
      .take(STOPPED_CAP.alerts);
    const undelivered = alerts.filter((row) =>
      ["pending", "sending", "failed", "uncertain"].includes(row.delivery),
    );

    return {
      operations: {
        paused,
        failed,
        organizationsCapped: organizations.length > STOPPED_CAP.organizations,
      },
      webhooks: {
        waiting: await deliveriesIn(["queued", "retry_wait"]),
        paused: await deliveriesIn(["paused"]),
        failed: {
          read: failedKept.length,
          capped: failedDeliveries.length > STOPPED_CAP.deliveries,
          latestAt: failedKept[0]?.nextAttemptAt ?? null,
          byCode: countBy(failedKept, (row) => row.code ?? "UNKNOWN"),
        },
      },
      imports: {
        open: {
          count: openKept.length,
          capped: open.length > STOPPED_CAP.imports,
          oldestAt: openKept[0]?.createdAt ?? null,
        },
      },
      captureAlerts: {
        read: alerts.length,
        byDelivery: countBy(alerts, (row) => row.delivery),
        oldestUndeliveredAt: oldest(undelivered.map((row) => row.createdAt)),
      },
    };
  },
});

/**
 * How many companies `companyMunicipalities` reads at most; at the cap it says `capped`. Each
 * company costs one more index range (its NFS-e profile), and a transaction has 4,096: raising
 * the cap or adding a read per company needs pagination instead.
 */
const COMPANIES_CAP = 4000;
const municipalityCount = v.object({ municipalityCode: v.string(), companies: v.number() });
const addressCount = v.object({ state: v.string(), city: v.string(), companies: v.number() });

/**
 * Where the deployment's companies are, for the municipal coverage of the NFS-e issuance (#817):
 * `bunx convex run operatorSummary:companyMunicipalities` piped into
 * `scripts/fiscal/municipal-coverage.ts`, which crosses it with the official adhesion sheet and
 * prints only IBGE codes and counts. A company with an NFS-e profile counts by the profile's
 * municipality (the one the issuance uses); one without, by the city and UF of its address, which
 * the script resolves to IBGE. Demonstration companies stay out. Counts only: no company,
 * organization, CNPJ or address line. The read is bounded (`COMPANIES_CAP`).
 */
export const companyMunicipalities = internalQuery({
  args: {},
  returns: v.object({
    read: v.number(),
    capped: v.boolean(),
    demonstration: v.number(),
    profiles: v.array(municipalityCount),
    addresses: v.array(addressCount),
  }),
  handler: async (ctx) => {
    const companies = await ctx.db.query("companies").take(COMPANIES_CAP + 1);
    const kept = companies.slice(0, COMPANIES_CAP);
    const declared = kept.filter((company) => company.kind === "declared");
    const located = await Promise.all(
      declared.map(async (company) => ({
        company,
        profile: await nfseProfileOf(ctx, company._id),
      })),
    );
    const profiles = countBy(
      located.flatMap(({ profile }) => (profile ? [profile.municipalityCode] : [])),
      (code) => code,
    );
    const addresses = countBy(
      located.flatMap(({ company, profile }) => (profile ? [] : [company.address])),
      // A separator no city or UF carries, split back below.
      (address) => `${address.state}\u0000${address.city}`,
    );
    return {
      read: kept.length,
      capped: companies.length > COMPANIES_CAP,
      demonstration: kept.length - declared.length,
      profiles: profiles.map(({ key, count }) => ({ municipalityCode: key, companies: count })),
      addresses: addresses.map(({ key, count }) => {
        const [state = "", city = ""] = key.split("\u0000");
        return { state, city, companies: count };
      }),
    };
  },
});
