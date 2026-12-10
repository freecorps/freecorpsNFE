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
