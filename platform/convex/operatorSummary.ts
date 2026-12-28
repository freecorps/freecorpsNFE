import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { buildSha } from "./buildInfo";
import { requirePlatformEnvironment } from "./environment";
import { freecorpsTarget } from "./issuanceFiscal";
import { certificateHead } from "./lib/certificateAccess";
import { allHeldPayments } from "./lib/billingCore";
import { closureState } from "./lib/closureSchema";
import { closureOf } from "./lib/organizationClosure";
import { planFor } from "./lib/usageCore";
import { certificateState } from "./lib/certificateValues";
import { companyKind } from "./lib/companyValues";
import { runAlive } from "./lib/chainGuard";
import { coldTierGate } from "./lib/coldObjects";
import { captureFiscalHalted } from "./lib/fiscalCaptureRelease";
import { nfseCaptureFiscalHalted } from "./lib/nfseCaptureRelease";
import { issuanceRelease, issuanceReleaseState } from "./lib/issuanceRelease";
import { dpsSequencesOf, nfseProfileOf, sequenceView } from "./lib/nfseProfile";
import {
  approxTaxRates,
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
      formerSimples: v.optional(v.boolean()),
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
          approxTaxRates: v.optional(approxTaxRates),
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
      next: v.union(v.number(), v.null()),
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
    const [release, state, head, profile] = await Promise.all([
      issuanceRelease(ctx, company),
      issuanceReleaseState(ctx, company),
      certificateHead(ctx, company._id),
      nfseProfileOf(ctx, company._id),
    ]);
    const sequences = await dpsSequencesOf(ctx, company._id, profile);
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
        ...(profile.formerSimples ? { formerSimples: true } : {}),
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
    // The address of the production Sefin for new notes; it opens nothing by itself.
    issuanceSefinApi: v.union(v.literal("v1"), v.literal("v2")),
    // `halted`: both variables open the capture, but the persisted general stop closes it (#424).
    captureFiscal: v.union(v.literal("enabled"), v.literal("disabled"), v.literal("halted")),
    // The NFS-e capture's own two variables and stop (ADR 0018, §2).
    nfseCaptureFiscal: v.union(v.literal("enabled"), v.literal("disabled"), v.literal("halted")),
    // The switch of the awareness event (#590); the general stop closes it too, so it also halts.
    manifestFiscal: v.union(v.literal("enabled"), v.literal("disabled"), v.literal("halted")),
    sha: v.union(v.string(), v.null()),
  }),
  handler: async (ctx) => {
    const {
      appEnv,
      productEnv,
      fiscalEnv,
      issuanceFiscal,
      issuanceSefinApi,
      captureFiscal,
      nfseCaptureFiscal,
      manifestFiscal,
    } = requirePlatformEnvironment();
    const halted = captureFiscal === "enabled" && (await captureFiscalHalted(ctx));
    const nfseHalted = nfseCaptureFiscal === "enabled" && (await nfseCaptureFiscalHalted(ctx));
    return {
      status: "ok" as const,
      appEnv,
      productEnv,
      fiscalEnv,
      issuanceFiscal,
      issuanceSefinApi,
      captureFiscal: halted ? ("halted" as const) : captureFiscal,
      nfseCaptureFiscal: nfseHalted ? ("halted" as const) : nfseCaptureFiscal,
      manifestFiscal: halted && manifestFiscal === "enabled" ? ("halted" as const) : manifestFiscal,
      sha: buildSha,
    };
  },
});

/**
 * The cold tier's sweep (#1261), for `bunx convex run operatorSummary:coldTier`: the gate, whether
 * the chain has a run coming and where its last sweep is, with dates and counts only. A chain
 * `stopped` has the gate on and nothing scheduled: a step or a start failed for good, and
 * `coldTier.watch` starts it again. As in `stopped`, ages are now minus the date.
 */
export const coldTier = internalQuery({
  args: {},
  returns: v.object({
    chain: v.union(
      v.literal("off"),
      v.literal("misconfigured"),
      v.literal("never_started"),
      v.literal("scheduled"),
      v.literal("stopped"),
    ),
    lastSweep: v.union(
      v.null(),
      v.object({
        state: v.union(v.literal("running"), v.literal("done")),
        generation: v.number(),
        phase: v.number(),
        startedAt: v.number(),
        /** The last step that ended. */
        updatedAt: v.number(),
        /** The notes of this sweep by outcome (`claimed`, `hotWindow`, `archive`, `legalHold`). */
        counts: v.record(v.string(), v.number()),
      }),
    ),
  }),
  handler: async (ctx) => {
    const gate = coldTierGate();
    const sweep = await ctx.db.query("coldTierSweeps").first();
    const alive = await runAlive(ctx, sweep?.next);
    return {
      chain:
        gate !== "on"
          ? gate
          : !sweep
            ? ("never_started" as const)
            : alive
              ? ("scheduled" as const)
              : ("stopped" as const),
      lastSweep: sweep && {
        state: sweep.state,
        generation: sweep.generation,
        phase: sweep.phase,
        startedAt: sweep.startedAt,
        updatedAt: sweep.updatedAt,
        counts: sweep.counts,
      },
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
  closures: 100,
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
 * delivery of the capture alerts, and the closed organizations not purged yet (#1365), whose
 * `oldestAt` is the earliest deadline (`purgeBy`): in the past, that purge is overdue. Numbers, states, task names and dates only: no organization,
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
    closures: tally,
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

    const closures = [];
    for (const state of ["closing", "purging"] as const)
      closures.push(
        ...(await ctx.db
          .query("organizationClosures")
          .withIndex("by_state_and_purgeBy", (q) => q.eq("state", state))
          .take(STOPPED_CAP.closures + 1)),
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
      closures: {
        count: Math.min(closures.length, STOPPED_CAP.closures),
        capped: closures.length > STOPPED_CAP.closures,
        oldestAt: oldest(closures.map((row) => row.purgeBy)),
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

/**
 * How many rows of each kind `billingOrganization` returns, newest first. Events and Checkouts
 * are indexed by state, so each state reads the whole cap: the newest N overall may all be in one
 * state. At most 200 events and 40 Checkouts are read, for one operator call.
 */
const BILLING_CAP = { events: 50, grants: 20, checkouts: 10 };
const billingEventStates = ["received", "processed", "ignored", "failed"] as const;
const checkoutStates = ["creating", "open", "complete", "expired"] as const;
const newestFirst = (a: { createdAt: number }, b: { createdAt: number }) =>
  b.createdAt - a.createdAt;
/** The later of the conference's mark and the legacy one on the account (#600), or null. */
function lastSyncedAt(...marks: Array<number | undefined>) {
  const known = marks.filter((mark): mark is number => mark !== undefined);
  return known.length ? Math.max(...known) : null;
}

/**
 * The card billing of one organization as the deployment holds it (#653), for
 * `bunx convex run operatorSummary:billingOrganization '{"slug":"…"}'` while a person exercises
 * Stripe: the plan in force, each account (`livemode`), the last Checkouts, the paid invoices
 * weighed and the events received, with their states and codes. It is the read AGENTS.md asks for
 * instead of `convex data` over the billing tables: no Customer, subscription, invoice, charge,
 * session or event id and no payment URL, so the output can go into an issue comment.
 */
export const billingOrganization = internalQuery({
  args: {
    organizationId: v.optional(v.id("organizations")),
    slug: v.optional(v.string()),
  },
  returns: v.object({
    organizationId: v.id("organizations"),
    plan: v.union(
      v.null(),
      v.object({
        tier: v.string(),
        startsAt: v.number(),
        endsAt: v.union(v.number(), v.null()),
        periodAnchor: v.union(v.number(), v.null()),
        annual: v.boolean(),
      }),
    ),
    accounts: v.array(
      v.object({
        livemode: v.boolean(),
        renewalTier: v.union(v.string(), v.null()),
        subscription: v.union(
          v.null(),
          v.object({
            status: v.string(),
            tier: v.union(v.string(), v.null()),
            cancelAtPeriodEnd: v.boolean(),
            periodEnd: v.union(v.number(), v.null()),
            annual: v.boolean(),
          }),
        ),
        openInvoice: v.union(
          v.null(),
          v.object({
            amountDueCents: v.number(),
            hasUrl: v.boolean(),
            /** A refused renewal: voided once another subscription is paid (#1414, #1437). */
            monthly: v.boolean(),
            annual: v.boolean(),
            /** It was, and Stripe has not confirmed the void yet. */
            replaced: v.boolean(),
          }),
        ),
        /** Voided at Stripe because another subscription replaced its own (#1414, #1437). */
        voidedRenewalCents: v.union(v.number(), v.null()),
        /** Still to be charged for the first time, even with the renewal cancelled (#1415). */
        pendingRenewal: v.union(
          v.null(),
          v.object({ amountDueCents: v.number(), current: v.boolean(), replaced: v.boolean() }),
        ),
        syncError: v.union(v.string(), v.null()),
        syncRetry: v.union(
          v.null(),
          v.object({ code: v.string(), attempts: v.number(), nextAt: v.number() }),
        ),
        syncedAt: v.union(v.number(), v.null()),
      }),
    ),
    checkouts: v.array(
      v.object({
        kind: v.string(),
        tier: v.string(),
        cycle: v.union(v.literal("monthly"), v.literal("annual")),
        state: v.string(),
        /** Closed here, but Stripe has not confirmed it: may still be paid (`expireCheckout`). */
        expiry: v.union(v.literal("pending"), v.literal("failed"), v.null()),
        grantCents: v.number(),
        createdAt: v.number(),
        expiresAt: v.number(),
      }),
    ),
    grants: v.array(
      v.object({
        tier: v.union(v.string(), v.null()),
        period: v.union(v.string(), v.null()),
        amountCents: v.number(),
        state: v.string(),
        code: v.union(v.string(), v.null()),
        annual: v.boolean(),
        resolved: v.boolean(),
        createdAt: v.number(),
      }),
    ),
    events: v.array(
      v.object({
        type: v.string(),
        livemode: v.boolean(),
        state: v.string(),
        code: v.union(v.string(), v.null()),
        /** The last failed attempt's code, kept after a later success: read it with `state`. */
        lastError: v.union(v.string(), v.null()),
        review: v.boolean(),
        resolved: v.boolean(),
        amountCents: v.union(v.number(), v.null()),
        attempts: v.number(),
        createdAt: v.number(),
        updatedAt: v.number(),
      }),
    ),
  }),
  handler: async (ctx, { organizationId, slug }) => {
    if ((organizationId === undefined) === (slug === undefined))
      throw new Error("BILLING_SUMMARY_TARGET: informe organizationId ou slug");
    const organization =
      organizationId !== undefined
        ? await ctx.db.get("organizations", organizationId)
        : await ctx.db
            .query("organizations")
            .withIndex("by_slug", (q) => q.eq("slug", slug!))
            .unique();
    if (!organization) throw new Error("BILLING_SUMMARY_NOT_FOUND");
    const orgId = organization._id;
    const [plan, accounts, grants, eventLists, checkoutLists] = await Promise.all([
      planFor(ctx, orgId),
      ctx.db
        .query("billingAccounts")
        .withIndex("by_organizationId_and_livemode", (q) => q.eq("organizationId", orgId))
        .take(2),
      ctx.db
        .query("billingGrants")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", orgId))
        .order("desc")
        .take(BILLING_CAP.grants),
      Promise.all(
        billingEventStates.map((state) =>
          ctx.db
            .query("billingEvents")
            .withIndex("by_organizationId_and_state", (q) =>
              q.eq("organizationId", orgId).eq("state", state),
            )
            .order("desc")
            .take(BILLING_CAP.events),
        ),
      ),
      Promise.all(
        checkoutStates.map((state) =>
          ctx.db
            .query("billingCheckouts")
            .withIndex("by_organizationId_and_state", (q) =>
              q.eq("organizationId", orgId).eq("state", state),
            )
            .order("desc")
            .take(BILLING_CAP.checkouts),
        ),
      ),
    ]);
    const conferences = await Promise.all(
      accounts.map((account) =>
        ctx.db
          .query("billingConferences")
          .withIndex("by_accountId", (q) => q.eq("accountId", account._id))
          .unique(),
      ),
    );
    return {
      organizationId: orgId,
      plan: plan
        ? {
            tier: plan.catalogTier ?? "custom",
            startsAt: plan.startsAt,
            endsAt: plan.endsAt,
            periodAnchor: plan.periodAnchor ?? null,
            annual: plan.termId !== undefined,
          }
        : null,
      accounts: accounts.map((account, i) => ({
        livemode: account.livemode,
        renewalTier: account.renewalTier ?? null,
        subscription: account.subscription
          ? {
              status: account.subscription.status,
              tier: account.subscription.tier,
              cancelAtPeriodEnd: account.subscription.cancelAtPeriodEnd,
              periodEnd: account.subscription.periodEnd,
              annual: account.subscription.annual === true,
            }
          : null,
        openInvoice: account.openInvoice
          ? {
              amountDueCents: account.openInvoice.amountDueCents,
              hasUrl: account.openInvoice.url !== null,
              monthly: account.openInvoice.monthly === true,
              annual: account.openInvoice.annual === true,
              replaced: account.openInvoice.replaced === true,
            }
          : null,
        voidedRenewalCents: account.voidedRenewalCents ?? null,
        pendingRenewal: account.pendingRenewal
          ? {
              amountDueCents: account.pendingRenewal.amountDueCents,
              current: account.pendingRenewal.current,
              replaced: account.pendingRenewal.replaced === true,
            }
          : null,
        syncError: account.syncError ?? null,
        syncRetry: account.syncRetry
          ? {
              code: account.syncRetry.code,
              attempts: account.syncRetry.attempts,
              nextAt: account.syncRetry.nextAt,
            }
          : null,
        syncedAt: lastSyncedAt(conferences[i]?.syncedAt, account.syncedAt),
      })),
      checkouts: checkoutLists
        .flat()
        .sort(newestFirst)
        .slice(0, BILLING_CAP.checkouts)
        .map((checkout) => ({
          kind: checkout.kind,
          tier: checkout.tier,
          cycle: checkout.cycle ?? ("monthly" as const),
          state: checkout.state,
          expiry: checkout.expiry ?? null,
          grantCents: checkout.grantCents,
          createdAt: checkout.createdAt,
          expiresAt: checkout.expiresAt,
        })),
      grants: grants.map((grant) => ({
        tier: grant.tier,
        period: grant.period,
        amountCents: grant.amountCents,
        state: grant.state,
        code: grant.code ?? null,
        annual: grant.termId !== undefined,
        resolved: grant.resolvedBy !== undefined,
        createdAt: grant.createdAt,
      })),
      events: eventLists
        .flat()
        .sort(newestFirst)
        .slice(0, BILLING_CAP.events)
        .map((event) => ({
          type: event.type,
          livemode: event.livemode,
          state: event.state,
          code: event.code ?? null,
          lastError: event.error ?? null,
          review: event.review,
          resolved: event.resolvedBy !== undefined,
          amountCents: event.amountCents ?? null,
          attempts: event.attempts,
          createdAt: event.createdAt,
          updatedAt: event.updatedAt,
        })),
    };
  },
});

/** How many payments `heldPayments` returns; at most this many of each of its two kinds are read. */
const HELD_CAP = 100;

/**
 * The payments that wait for a person in every organization, oldest first (#1312), for
 * `bunx convex run operatorSummary:heldPayments`: also of a closed or purged organization, which
 * `billingOrganization` no longer finds. `grantId` is what `billing:resolveReview` takes, and
 * `invoiceId`, the only Stripe id here, the one to refund: two charges may have the same amount
 * and day. No name, e-mail, CNPJ, Customer or payment URL. `capped`: there are more, which show
 * up as these are settled.
 */
export const heldPayments = internalQuery({
  args: {},
  returns: v.object({
    payments: v.array(
      v.object({
        grantId: v.id("billingGrants"),
        organizationId: v.id("organizations"),
        invoiceId: v.string(),
        code: v.union(v.string(), v.null()),
        amountCents: v.number(),
        createdAt: v.number(),
        /** Null while the organization is open. */
        closure: v.union(v.null(), v.object({ state: closureState, requestedAt: v.number() })),
      }),
    ),
    capped: v.boolean(),
  }),
  handler: async (ctx) => {
    const held = (await allHeldPayments(ctx, HELD_CAP + 1)).sort(
      (a, b) => a.createdAt - b.createdAt,
    );
    return {
      payments: await Promise.all(
        held.slice(0, HELD_CAP).map(async (grant) => {
          const closure = await closureOf(ctx, grant.organizationId);
          return {
            grantId: grant._id,
            organizationId: grant.organizationId,
            invoiceId: grant.invoiceId,
            code: grant.code ?? null,
            amountCents: grant.amountCents,
            createdAt: grant.createdAt,
            closure: closure && { state: closure.state, requestedAt: closure.requestedAt },
          };
        }),
      ),
      capped: held.length > HELD_CAP,
    };
  },
});
