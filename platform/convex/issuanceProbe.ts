"use node";
import {
  EVENTOS_QUE_CANCELAM,
  NFSE_TARGET_IDS,
  SEFIN_HOSTS,
  buildDpsId,
  distributionPath,
  dpsIdOf,
  nacional,
  readDistribution,
  resolveEndpoint,
  rolesOf,
  type NfseTarget,
  type NfseTransport,
} from "@freecorps/fiscal-nfse";
import { ConvexError, v, type Infer } from "convex/values";
import { createHash } from "node:crypto";
import { sha256HexSync } from "./lib/sha256Node";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction } from "./_generated/server";
import { currentCertificateKeyring, decryptCertificate } from "./lib/certificateCrypto";
import { certificateRequest } from "./lib/certificateTransport";
import { responseDiagnostic } from "./lib/operationValues";
import { adhesionFlags } from "./lib/municipalAdhesion";
import { readingsOf, type ParameterAnswer } from "./lib/municipalParameters";
import type { MunicipalWorld } from "./lib/municipalParameterValues";

/**
 * Operator probes of the real NFS-e transport, read-only: GETs to fixed origins, without a body
 * (the transport refuses anything else, `PROBE_GET_ONLY`). Nothing is signed, sent or persisted
 * at the authority, no DPS number is reserved and no operation is created.
 *
 * `verify`, before any issuance, by the environment asked (`environment`):
 *
 * - `producao-restrita` (default): the restricted production, under the issuance's sandbox policy
 *   (`FNFE_NFSE_SANDBOX_TRANSPORT=producao-restrita` and the company in
 *   `FNFE_NFSE_RESTRICTED_COMPANIES`). DPS consultation by an Id that cannot exist (series
 *   49999, number 999999999999999 of the company's own CNPJ) in the Sefin and in Campinas, the
 *   municipal agreement in the Sefin and the ADN of the restricted production and, if asked, in
 *   the ADN of production, and the municipal parameters.
 * - Fiscal production deployment (phase 4): the company in `FNFE_NFSE_PRODUCTION_COMPANIES`, and
 *   only production hosts (`PRODUCTION_PROBE_HOSTS`): the impossible DPS in the Sefin of
 *   production, at the two addresses (`sefin-nacional-v2` is the `/v2`), the agreement and the parameters in the ADN of production.
 *
 * A 404 with the authority's JSON (`not-found`) proves that the authority accepted the client
 * certificate and answered the API; 401/403 (`ADN_ACCESS_DENIED`) says it refused it; a 404
 * without that JSON is `CONSULT_INCONCLUSIVE`, with `diagnostic`, the criterion the issuance uses.
 * Municipal parameters come back parsed and bounded (`PARAMETER_BODY_LIMIT`), never logged; the
 * rates of `aliquota` and `historicoaliquotas` are also kept in `nfseMunicipalParameters`, per
 * world, for the profile and the issuance to check against (#815).
 *
 * `verifyIssued`, after an authorization by the Sefin Nacional: the DPS by its Id and the NFS-e by
 * the recorded key, in the world that authorized it (production, or the restricted production of
 * a sandbox issuance under the same policy as `verify`), to record whether a single NFS-e answers
 * for the Id, and the events of the NFS-e, to compare the cancellation there with the site's. In
 * the restricted production the DPS read is the consultation the reconciliation makes.
 *
 * Every run, allowed or refused, goes to the Freecorps probe history (`issuanceProbeEvents`,
 * with the GitHub login); the customer's certificate audit gets `nfse-probe` or, in production,
 * `nfse-probe-production`, with the generic operator.
 */
// Inside the series range of an own application (1 to 49999, E0010): the Sefin may refuse a
// series outside it before looking the Id up, and the probe would not see the 404 of an absence.
export const PROBE_SERIES = 49_999;
export const PROBE_NUMBER = 999_999_999_999_999;
export const ADN_HOSTS = {
  producaoRestrita: "adn.producaorestrita.nfse.gov.br",
  producao: "adn.nfse.gov.br",
} as const;
const CAMPINAS = "3509502";
// Every target of the package: one added there is probed here without another list.
const PROBE_TARGETS = NFSE_TARGET_IDS;

const consultation = v.object({
  target: v.string(),
  host: v.string(),
  outcome: v.string(),
  code: v.union(v.string(), v.null()),
  httpStatus: v.union(v.number(), v.null()),
  /** Sanitized transport error (`CERTIFICATE_TIMEOUT`, `CERTIFICATE_NETWORK_ERROR`...). */
  transportError: v.union(v.string(), v.null()),
  /** Shape of an unreadable answer (`uncertain`); never body values. */
  diagnostic: v.union(responseDiagnostic, v.null()),
});
const adhesion = v.object({
  source: v.string(),
  host: v.string(),
  httpStatus: v.union(v.number(), v.null()),
  aderenteAmbienteNacional: v.union(v.number(), v.null()),
  aderenteEmissorNacional: v.union(v.number(), v.null()),
  code: v.union(v.string(), v.null()),
});

const parameterRead = v.object({
  source: v.string(),
  /** `aliquota`, `historicoaliquotas`, `regimes_especiais`, `retencoes` or `beneficio`. */
  query: v.string(),
  host: v.string(),
  path: v.string(),
  httpStatus: v.union(v.number(), v.null()),
  /** Size of the body received, in bytes; null without a response. */
  bytes: v.union(v.number(), v.null()),
  /** Parsed JSON, when the body fits the limit and is a valid Convex value. */
  json: v.any(),
  /** Otherwise the body as text, cut at the limit (`truncated`). */
  text: v.union(v.string(), v.null()),
  truncated: v.boolean(),
  /** Sanitized transport error, as in `adhesion`. */
  code: v.union(v.string(), v.null()),
});

const probeResult = v.object({
  certificate: v.object({ id: v.id("certificates"), version: v.number() }),
  dpsId: v.string(),
  consultations: v.array(consultation),
  adhesion: v.array(adhesion),
  parameters: v.array(parameterRead),
});
type ProbeResult = Infer<typeof probeResult>;
/** What `certificateUse.authorizeProbe` hands out when the policy allows the probe. */
type Granted = {
  certificate: Doc<"certificates">;
  eventId: Id<"issuanceProbeEvents">;
  environment: "producao-restrita" | "producao";
  issuance: {
    id: Id<"issuances">;
    dpsId: string;
    accessKey: string;
    sefinApi: "v2" | null;
    cancelled: boolean;
  } | null;
};
type Material = { pfx: Buffer; password: Buffer };

/** GET-only transport pinned to one origin; remembers the sanitized error of the last call. */
function probeTransport(origin: string, material: Material, maxBytes = 256 * 1024) {
  const state: { error: string | null } = { error: null };
  const transport: NfseTransport = async (request) => {
    if (request.method !== "GET" || request.body !== undefined) throw new Error("PROBE_GET_ONLY");
    try {
      const response = await certificateRequest(
        {
          url: request.url,
          headers: request.headers,
          allowedOrigins: [origin],
          timeoutMs: 15_000,
          maxBytes,
        },
        material,
      );
      return {
        status: response.status,
        body: response.body.toString("utf8"),
        contentType: response.contentType ?? null,
      };
    } catch (error) {
      state.error =
        error instanceof Error && /^[A-Z0-9_]{1,60}$/.test(error.message)
          ? error.message
          : "PROBE_TRANSPORT_FAILED";
      throw error;
    }
  };
  return { transport, state };
}

// 8 KiB cut the `retencoes` of a large municipality (45.487 bytes in the ADN of production, #830), and a
// truncated read concludes nothing. 128 KiB stays under the transport cap (256 KiB) and keeps the
// result of ten reads (five queries, two ADNs) far from the function return limit.
export const PARAMETER_BODY_LIMIT = 128 * 1024;
/** Codes one probe run keeps of the rate answers: the asked one and its neighbours, bounded. */
const MAX_KEPT_READINGS = 20;

/**
 * Service code of the ADN parameters, `II.SS.DD.CCC`: the 6 digits of the DPS `cTribNac` plus
 * the 3 of the municipal complement (`000` when the municipality created none). The service
 * answers 400 to any other spelling, including the same 9 digits without dots, so 6 digits get
 * `.000` and 9 digits get the dots. Null when it is not a service code.
 */
export function parameterServiceCode(code: string) {
  const match = /^(\d{2})\.?(\d{2})\.?(\d{2})(?:\.?(\d{3}))?$/.exec(code);
  return match ? `${match[1]}.${match[2]}.${match[3]}.${match[4] ?? "000"}` : null;
}

/**
 * Competence as the ISO date the service reads (`AAAA-MM-DD`); `AAAA-MM` becomes the first day.
 * Other spellings are refused here: the service reads ambiguous dates month first.
 */
export function parameterCompetence(competence: string) {
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(competence);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3] ?? "1")];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return null;
  return `${match[1]}-${match[2]}-${String(day).padStart(2, "0")}`;
}

/** Whether a parsed JSON value is also a valid Convex value (field names, nesting). */
function convexValue(value: unknown, depth = 0): boolean {
  if (depth > 16) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  // Convex refuses arrays over 8192 values, objects over 1024 entries and field names over 1024
  // characters; such a body goes back as text instead of failing the whole probe result.
  if (Array.isArray(value))
    return value.length <= 8192 && value.every((item) => convexValue(item, depth + 1));
  if (typeof value !== "object") return false;
  const entries = Object.entries(value);
  return (
    entries.length <= 1024 &&
    entries.every(
      ([key, item]) =>
        key.length <= 1024 &&
        /^[\x20-\x7e]+$/.test(key) &&
        !/^[$_]/.test(key) &&
        convexValue(item, depth + 1),
    )
  );
}

/** The body of a parameter read, parsed when it fits the limit, else a cut excerpt. */
export function boundedBody(body: string) {
  const raw = Buffer.from(body, "utf8");
  if (raw.length > PARAMETER_BODY_LIMIT) {
    // A cut inside a multibyte character decodes as U+FFFD; drop it.
    const text = raw.subarray(0, PARAMETER_BODY_LIMIT).toString("utf8").replace(/�+$/u, "");
    return { bytes: raw.length, json: null, text, truncated: true };
  }
  try {
    const json: unknown = JSON.parse(body);
    if (convexValue(json)) return { bytes: raw.length, json, text: null, truncated: false };
  } catch {
    // Not JSON: the text itself, within the limit.
  }
  return { bytes: raw.length, json: null, text: body, truncated: false };
}

const parametersArg = v.object({
  /** `cTribNac` (6 digits, complement `000`) or the full code with the complement (9 digits). */
  serviceCode: v.string(),
  /** `AAAA-MM` or `AAAA-MM-DD`. */
  competence: v.string(),
  /** Number of a municipal benefit (`nBM`) to read; optional. */
  benefitNumber: v.optional(v.string()),
  /** Also read in the ADN of production (`adn.nfse.gov.br`), read only. */
  production: v.optional(v.boolean()),
});

/** GET paths of the ADN parameters API for one municipality, service and competence. */
export function parameterPaths(
  municipality: string,
  parameters: { serviceCode: string; competence: string; benefitNumber?: string },
) {
  const service = parameterServiceCode(parameters.serviceCode);
  const competence = parameterCompetence(parameters.competence);
  const benefit = parameters.benefitNumber;
  if (!service || !competence || (benefit !== undefined && !/^\d{1,14}$/.test(benefit)))
    return null;
  const base = `/parametrizacao/${municipality}`;
  return [
    { query: "aliquota", path: `${base}/${service}/${competence}/aliquota` },
    { query: "historicoaliquotas", path: `${base}/${service}/historicoaliquotas` },
    { query: "regimes_especiais", path: `${base}/${service}/${competence}/regimes_especiais` },
    { query: "retencoes", path: `${base}/${competence}/retencoes` },
    ...(benefit
      ? [{ query: "beneficio", path: `${base}/${benefit}/${competence}/beneficio` }]
      : []),
  ];
}

/**
 * Hosts the probes may reach on the fiscal production deployment, fixed here: the Sefin Nacional
 * of production for the DPS and NFS-e reads, and the ADN of production for the agreement and the
 * municipal parameters. Only GETs, without a body.
 */
export const PRODUCTION_PROBE_HOSTS: readonly string[] = [SEFIN_HOSTS.producao, ADN_HOSTS.producao];
function productionHost(host: string) {
  if (!PRODUCTION_PROBE_HOSTS.includes(host)) throw new ConvexError({ code: "PROBE_HOST_DENIED" });
  return host;
}
/** The restricted verification reads only the Sefin of the restricted production. */
function restrictedSefinHost(host: string) {
  if (host !== SEFIN_HOSTS.producaoRestrita) throw new ConvexError({ code: "PROBE_HOST_DENIED" });
  return host;
}
const scopeOf = (args: {
  organizationId: Id<"organizations">;
  companyId: Id<"companies">;
  operator: string;
  reason: string;
}) => ({
  organizationId: args.organizationId,
  companyId: args.companyId,
  operator: args.operator,
  reason: args.reason,
});
type Read = { target: string; host: string; outcome: string; httpStatus: number | null };

export const verify = internalAction({
  args: {
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    operator: v.string(),
    reason: v.string(),
    /** IBGE code of the municipality whose agreement is read; Campinas by default. */
    municipalityCode: v.optional(v.string()),
    /**
     * The world read: the restricted production by default; `producao` only for a company whose
     * issuance was released on the site (ADR 0013).
     */
    environment: v.optional(v.union(v.literal("producao-restrita"), v.literal("producao"))),
    /** Restricted production only: also read the agreement in the ADN of production. */
    productionAdhesion: v.optional(v.boolean()),
    /** Municipal parameters of a service in a competence; not read unless given. */
    parameters: v.optional(parametersArg),
  },
  returns: probeResult,
  handler: async (ctx, args): Promise<ProbeResult> => {
    const municipality = args.municipalityCode ?? CAMPINAS;
    if (!/^\d{7}$/.test(municipality)) throw new ConvexError({ code: "INVALID_REQUEST" });
    const parameterQueries = args.parameters ? parameterPaths(municipality, args.parameters) : [];
    if (!parameterQueries) throw new ConvexError({ code: "INVALID_REQUEST" });
    const scope = scopeOf(args);
    const answer: Granted | { denied: string } = await ctx.runMutation(
      internal.certificateUse.authorizeProbe,
      { ...scope, kind: "probe", ...(args.environment ? { environment: args.environment } : {}) },
    );
    // The refusal is already in the history; the certificate is sealed and usable otherwise.
    if ("denied" in answer) throw new ConvexError({ code: answer.denied });
    const granted = answer;
    const cert = granted.certificate;
    if (!cert.envelope || !cert.metadata)
      throw new ConvexError({ code: "CERTIFICATE_UNAVAILABLE" });
    // On the fiscal production deployment every read goes to production, and only there.
    const production = granted.environment === "producao";
    let material: ReturnType<typeof decryptCertificate> | undefined;
    let result: "success" | "failed" = "failed";
    const reads: Read[] = [];
    try {
      const dpsId = buildDpsId({
        cLocEmi: municipality,
        serie: PROBE_SERIES,
        nDPS: PROBE_NUMBER,
        prest: { cnpj: cert.metadata.cnpj },
      });
      material = decryptCertificate(
        currentCertificateKeyring(),
        { ...cert, id: cert._id },
        cert.envelope,
      );
      const consultations = [];
      // Both addresses of the production Sefin, so the `/v2` answers here before any note goes there.
      const consultTargets: NfseTarget[] = production
        ? [
            { id: "sefin-nacional", environment: "producao" },
            { id: "sefin-nacional", environment: "producao", api: "v2" },
          ]
        : PROBE_TARGETS.map((id) => ({ id, environment: "producao-restrita" as const }));
      for (const target of consultTargets) {
        const name = target.api ? `${target.id}-${target.api}` : target.id;
        const host = production
          ? productionHost(resolveEndpoint(target).host)
          : resolveEndpoint(target).host;
        const { transport, state } = probeTransport(`https://${host}`, material);
        const found = await nacional.consultByDps(dpsId, { transport, target });
        consultations.push({
          target: name,
          host,
          outcome: found.kind,
          code: "code" in found ? found.code : null,
          httpStatus: found.httpStatus,
          transportError: state.error,
          diagnostic: found.kind === "uncertain" ? found.diagnostic : null,
        });
        reads.push({ target: name, host, outcome: found.kind, httpStatus: found.httpStatus });
      }
      const sources = production
        ? [
            {
              source: "adn-producao",
              host: productionHost(ADN_HOSTS.producao),
              path: `/parametrizacao/${municipality}/convenio`,
            },
          ]
        : [
            {
              source: "sefin-producao-restrita",
              host: SEFIN_HOSTS.producaoRestrita,
              path: `/SefinNacional/parametros_municipais/${municipality}/convenio`,
            },
            {
              source: "adn-producao-restrita",
              host: ADN_HOSTS.producaoRestrita,
              path: `/parametrizacao/${municipality}/convenio`,
            },
            ...(args.productionAdhesion
              ? [
                  {
                    source: "adn-producao",
                    host: ADN_HOSTS.producao,
                    path: `/parametrizacao/${municipality}/convenio`,
                  },
                ]
              : []),
          ];
      const adhesionResults = [];
      for (const { source, host, path } of sources) {
        const { transport, state } = probeTransport(`https://${host}`, material);
        try {
          const response = await transport({
            method: "GET",
            url: `https://${host}${path}`,
            headers: { Accept: "application/json" },
          });
          adhesionResults.push({
            source,
            host,
            httpStatus: response.status,
            ...(response.status >= 200 && response.status < 300
              ? adhesionFlags(response.body)
              : { aderenteAmbienteNacional: null, aderenteEmissorNacional: null }),
            code: null,
          });
          reads.push({ target: source, host, outcome: "adhesion", httpStatus: response.status });
        } catch {
          adhesionResults.push({
            source,
            host,
            httpStatus: null,
            aderenteAmbienteNacional: null,
            aderenteEmissorNacional: null,
            code: state.error,
          });
          reads.push({ target: source, host, outcome: state.error ?? "failed", httpStatus: null });
        }
      }
      // What the ADN answered also feeds the acceptance gate (#814), like an automatic read.
      const adnWorlds: Record<string, "producao" | "producao-restrita"> = {
        "adn-producao": "producao",
        "adn-producao-restrita": "producao-restrita",
      };
      await ctx.runMutation(internal.municipalAdhesion.recordProbe, {
        reads: adhesionResults.flatMap(({ source, httpStatus, code, ...flags }) =>
          adnWorlds[source]
            ? [
                {
                  world: adnWorlds[source],
                  municipalityCode: municipality,
                  httpStatus,
                  code,
                  aderenteEmissorNacional: flags.aderenteEmissorNacional,
                  aderenteAmbienteNacional: flags.aderenteAmbienteNacional,
                },
              ]
            : [],
        ),
      });
      const parameterHosts = production
        ? [
            {
              source: "adn-producao",
              world: "producao" as const,
              host: productionHost(ADN_HOSTS.producao),
            },
          ]
        : [
            {
              source: "adn-producao-restrita",
              world: "producao-restrita" as const,
              host: ADN_HOSTS.producaoRestrita,
            },
            ...(args.parameters?.production
              ? [{ source: "adn-producao", world: "producao" as const, host: ADN_HOSTS.producao }]
              : []),
          ];
      const parameters = [];
      const kept: { world: MunicipalWorld; answers: ParameterAnswer[] }[] = [];
      for (const { source, world, host } of args.parameters ? parameterHosts : []) {
        const { transport, state } = probeTransport(`https://${host}`, material);
        const answers: ParameterAnswer[] = [];
        kept.push({ world, answers });
        for (const { query, path } of parameterQueries) {
          state.error = null;
          try {
            const response = await transport({
              method: "GET",
              url: `https://${host}${path}`,
              headers: { Accept: "application/json" },
            });
            if (query === "aliquota" || query === "historicoaliquotas")
              answers.push({ query, status: response.status, body: response.body });
            parameters.push({
              source,
              query,
              host,
              path,
              httpStatus: response.status,
              ...boundedBody(response.body),
              code: null,
            });
            reads.push({
              target: `${source}:${query}`,
              host,
              outcome: "read",
              httpStatus: response.status,
            });
          } catch {
            if (query === "aliquota" || query === "historicoaliquotas")
              answers.push({ query, status: null, body: null });
            parameters.push({
              source,
              query,
              host,
              path,
              httpStatus: null,
              bytes: null,
              json: null,
              text: null,
              truncated: false,
              code: state.error,
            });
            reads.push({
              target: `${source}:${query}`,
              host,
              outcome: state.error ?? "failed",
              httpStatus: null,
            });
          }
        }
      }
      // Asked service as the ADN keys it; `parameterPaths` already refused any other spelling.
      const serviceCode = args.parameters && parameterServiceCode(args.parameters.serviceCode);
      for (const { world, answers } of serviceCode ? kept : []) {
        const readings = readingsOf(serviceCode!, answers).slice(0, MAX_KEPT_READINGS);
        if (!readings.length) continue;
        const digest = createHash("sha256");
        for (const answer of answers) digest.update(`${answer.query}\n${answer.body ?? ""}\n`);
        await ctx.runMutation(internal.municipalParameters.record, {
          world,
          municipalityCode: municipality,
          readBy: args.operator,
          sha256: digest.digest("hex"),
          readings,
        });
      }
      result = "success";
      return {
        certificate: { id: cert._id, version: cert.version },
        dpsId,
        consultations,
        adhesion: adhesionResults,
        parameters,
      };
    } finally {
      material?.dispose();
      await ctx.runMutation(internal.certificateUse.completeProbe, {
        organizationId: args.organizationId,
        companyId: args.companyId,
        eventId: granted.eventId,
        certificateId: cert._id,
        version: cert.version,
        result,
        reads,
      });
    }
  },
});

const verifyIssuedResult = v.object({
  issuanceId: v.id("issuances"),
  dpsId: v.string(),
  accessKey: v.string(),
  /** DPS consultation by Id in the Sefin that authorized the issuance. */
  dps: v.object({
    outcome: v.string(),
    httpStatus: v.union(v.number(), v.null()),
    /** Access key the Sefin answered for the DPS Id; null when it answered none. */
    accessKey: v.union(v.string(), v.null()),
    transportError: v.union(v.string(), v.null()),
  }),
  /** NFS-e download by the recorded access key. */
  nfse: v.object({
    outcome: v.string(),
    httpStatus: v.union(v.number(), v.null()),
    /** The NFS-e contains the `infDPS` with the issuance's DPS Id. */
    dpsMatches: v.boolean(),
    transportError: v.union(v.string(), v.null()),
  }),
  /**
   * Events of the NFS-e in the same Sefin (`GET .../nfse/{key}/eventos`), read after the DPS and
   * the NFS-e and apart from them: a failure here never changes `single` nor fails the run.
   */
  events: v.object({
    /** `found`, `none` (the authority answered that the note has no event), `transient`, `uncertain`. */
    outcome: v.string(),
    code: v.union(v.string(), v.null()),
    httpStatus: v.union(v.number(), v.null()),
    transportError: v.union(v.string(), v.null()),
    /** Diagnostic of an unreadable answer (`uncertain`); never body values. */
    diagnostic: v.union(responseDiagnostic, v.null()),
    /** Type (`101101`), `nSeqEvento` and `dhProc` of each event; never the XML. */
    items: v.array(v.object({ type: v.string(), sequence: v.number(), processedAt: v.string() })),
    /**
     * The Sefin has an event that cancels the note (`EVENTOS_QUE_CANCELAM`: 101101, 105102,
     * 105104, 305101); null when it answered neither way, or `none` without the NFS-e found.
     */
    cancelled: v.union(v.boolean(), v.null()),
    /** The site recorded the cancellation (issuance `cancelled`). */
    siteCancelled: v.boolean(),
    /** `cancelled` equals `siteCancelled`; null when the Sefin answered neither way. */
    matches: v.union(v.boolean(), v.null()),
  }),
  /**
   * `true`: a single NFS-e answers for the DPS Id, and it is the recorded one (the DPS
   * consultation found the recorded key and the NFS-e of that key carries this DPS). `false`: the
   * authority answered another key for the Id, or an NFS-e without this DPS. `null`: no such
   * answer either way (not found, transient, unreadable, no response).
   */
  single: v.union(v.boolean(), v.null()),
});

/**
 * Read-only verification of an issuance authorized by the Sefin Nacional (#198, #244): consults the
 * DPS by its Id and downloads the NFS-e by the recorded access key, both GETs to the Sefin that
 * authorized it, and records whether a single NFS-e answers for the Id. A `production` issuance is
 * read in the Sefin of production, under the production rule; a `sandbox` issuance of the
 * restricted production, in the Sefin of the restricted production, only while the company is in
 * the sandbox window. It also reads the events of the NFS-e in the same Sefin and compares the
 * cancellation there with the one the site recorded (#387). It never signs, submits or changes
 * the issuance. A consultation of the ADN
 * of production by access key is not made: its path could not be confirmed in the official
 * documentation, which opens only with a client certificate.
 */
export const verifyIssued = internalAction({
  args: {
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    issuanceId: v.id("issuances"),
    operator: v.string(),
    reason: v.string(),
  },
  returns: verifyIssuedResult,
  handler: async (ctx, args): Promise<Infer<typeof verifyIssuedResult>> => {
    const scope = scopeOf(args);
    const answer: Granted | { denied: string } = await ctx.runMutation(
      internal.certificateUse.authorizeProbe,
      { ...scope, kind: "verify-issued", issuanceId: args.issuanceId },
    );
    // The refusal is already in the history.
    if ("denied" in answer) throw new ConvexError({ code: answer.denied });
    const granted = answer;
    const cert = granted.certificate;
    if (!granted.issuance || !cert.envelope)
      throw new ConvexError({ code: "ISSUANCE_PROBE_DISABLED" });
    const environment = granted.environment;
    const { dpsId, accessKey, sefinApi } = granted.issuance;
    let material: ReturnType<typeof decryptCertificate> | undefined;
    let result: "success" | "failed" = "failed";
    const reads: Read[] = [];
    let single: boolean | null = null;
    try {
      material = decryptCertificate(
        currentCertificateKeyring(),
        { ...cert, id: cert._id },
        cert.envelope,
      );
      const target: NfseTarget = {
        id: "sefin-nacional",
        environment,
        ...(sefinApi ? { api: sefinApi } : {}),
      };
      const host =
        environment === "producao"
          ? productionHost(resolveEndpoint(target).host)
          : restrictedSefinHost(resolveEndpoint(target).host);
      const dpsRead = probeTransport(`https://${host}`, material);
      const found = await nacional.consultByDps(dpsId, { transport: dpsRead.transport, target });
      reads.push({ target: "sefin-dps", host, outcome: found.kind, httpStatus: found.httpStatus });
      const nfseRead = probeTransport(`https://${host}`, material);
      const nfse = await nacional.consultByAccessKey(accessKey, {
        transport: nfseRead.transport,
        target,
      });
      reads.push({ target: "sefin-nfse", host, outcome: nfse.kind, httpStatus: nfse.httpStatus });
      const dpsMatches =
        nfse.kind === "found" &&
        new RegExp(`<(?:[\\w.-]+:)?infDPS\\b[^>]*\\sId=["']${dpsId}["']`).test(nfse.nfseXml);
      const answered = found.kind === "found" ? found.chaveAcesso : null;
      // `false` only when the authority answered something else: another key for the DPS Id, or
      // an NFS-e without this DPS. Anything short of two found answers proves nothing (`null`).
      if (
        (found.kind === "found" && answered !== accessKey) ||
        (nfse.kind === "found" && !dpsMatches)
      )
        single = false;
      else if (found.kind === "found" && nfse.kind === "found") single = true;
      // The events, apart: whatever they answer, the DPS and NFS-e verification above stands.
      const eventsRead = probeTransport(`https://${host}`, material);
      const events = await nacional.consultEvents(accessKey, {
        transport: eventsRead.transport,
        target,
      });
      reads.push({
        target: "sefin-eventos",
        host,
        outcome: events.kind,
        httpStatus: events.httpStatus,
      });
      const items = events.kind === "found" ? events.events : [];
      // Any type that cancels the note counts, not only the platform's own (101101). When the key
      // serves another note (without this DPS), its events say nothing of this issuance. "No
      // event" proves no cancellation only for the issuance's own note, just served with this
      // DPS: the 404 of a missing note looks the same.
      const otherNote = nfse.kind === "found" && !dpsMatches;
      const sefinCancelled = otherNote
        ? null
        : events.kind === "found"
          ? items.some((item) => EVENTOS_QUE_CANCELAM.includes(item.type))
          : events.kind === "none" && dpsMatches
            ? false
            : null;
      const siteCancelled = granted.issuance.cancelled;
      // A read without any answer (transport failure) of the DPS or the NFS-e fails the run.
      result = dpsRead.state.error || nfseRead.state.error ? "failed" : "success";
      return {
        issuanceId: granted.issuance.id,
        dpsId,
        accessKey,
        dps: {
          outcome: found.kind,
          httpStatus: found.httpStatus,
          accessKey: answered,
          transportError: dpsRead.state.error,
        },
        nfse: {
          outcome: nfse.kind,
          httpStatus: nfse.httpStatus,
          dpsMatches,
          transportError: nfseRead.state.error,
        },
        events: {
          outcome: events.kind,
          code: "code" in events ? events.code : null,
          httpStatus: events.httpStatus,
          transportError: eventsRead.state.error,
          diagnostic: events.kind === "uncertain" ? events.diagnostic : null,
          items: items.map(({ type, sequence, processedAt }) => ({ type, sequence, processedAt })),
          cancelled: sefinCancelled,
          siteCancelled,
          matches: sefinCancelled === null ? null : sefinCancelled === siteCancelled,
        },
        single,
      };
    } finally {
      material?.dispose();
      await ctx.runMutation(internal.certificateUse.completeProbe, {
        organizationId: args.organizationId,
        companyId: args.companyId,
        eventId: granted.eventId,
        certificateId: cert._id,
        version: cert.version,
        result,
        reads,
        // Recorded only for a run that got answers; a failed one proves nothing either way.
        ...(result === "success" ? { single } : {}),
      });
    }
  },
});

// ---------------------------------------------------------------------------------------------
// Distribution of the ADN (#16): read only, in production, for the released company.

/** The whole budget of GETs to the distribution in one run: pages, repetition and cursor 1. */
export const DISTRIBUTION_READS = 6;
export const DISTRIBUTION_PAGES = 3;
const DISTRIBUTION_BYTES = 2 * 1024 * 1024;
/** Where the contribuintes API keeps its OpenAPI, as the parameters API does (`/parametrizacao/...`). */
export const CONTRIBUINTES_OPENAPI_PATH = "/contribuintes/swagger/v1/swagger.json";
const MAX_OPENAPI_PATHS = 200;

const distributedDocument = v.object({
  nsu: v.number(),
  /** 50 positions; in the sealed receipt only, the public one keeps the last 6. */
  accessKey: v.union(v.string(), v.null()),
  documentType: v.union(v.string(), v.null()),
  eventType: v.union(v.string(), v.null()),
  generatedAt: v.union(v.string(), v.null()),
  /** SHA-256 and size of the XML as decompressed; never the XML. */
  xmlSha256: v.union(v.string(), v.null()),
  xmlBytes: v.union(v.number(), v.null()),
  xmlError: v.union(v.string(), v.null()),
  /** Groups of the XML that carry the company's CNPJ: `emit`, `prest`, `toma`, `interm`. */
  roles: v.array(v.string()),
  /** An issuance of this site in production with the same DPS Id and key; null for no DPS Id. */
  issuedHere: v.union(v.boolean(), v.null()),
});
const distributionRead = v.object({
  /** `page` follows the cursor; `repeat` reads the first page again; `cursor-one` starts at 1. */
  purpose: v.string(),
  nsu: v.number(),
  /** With `lote=true`, besides `cnpjConsulta`. */
  lote: v.boolean(),
  outcome: v.string(),
  code: v.union(v.string(), v.null()),
  httpStatus: v.union(v.number(), v.null()),
  transportError: v.union(v.string(), v.null()),
  diagnostic: v.union(responseDiagnostic, v.null()),
  status: v.union(v.string(), v.null()),
  codes: v.array(v.string()),
  alerts: v.array(v.string()),
  /** Field names of the `Erros`/`Alertas` items of a refusal (`rejected`); never values. */
  itemKeys: v.array(v.string()),
  documents: v.array(distributedDocument),
});
const distributionResult = v.object({
  certificate: v.object({ id: v.id("certificates"), version: v.number() }),
  openapi: v.object({
    path: v.string(),
    httpStatus: v.union(v.number(), v.null()),
    bytes: v.union(v.number(), v.null()),
    sha256: v.union(v.string(), v.null()),
    title: v.union(v.string(), v.null()),
    version: v.union(v.string(), v.null()),
    /** Paths and methods of the contract, bounded; the full body stays out of the result. */
    /** `servers[].url` of the document: the base the paths hang from. */
    servers: v.array(v.string()),
    paths: v.array(
      v.object({ path: v.string(), methods: v.array(v.string()), parameters: v.array(v.string()) }),
    ),
    transportError: v.union(v.string(), v.null()),
  }),
  reads: v.array(distributionRead),
  /** The query includes the NSU asked, seen on a follow-up page; null when none answered. */
  inclusive: v.union(v.boolean(), v.null()),
  /** Reading the first page again gave the same NSUs and XMLs. */
  repeatMatches: v.union(v.boolean(), v.null()),
  /** Starting at 0 and at 1 gave the same first NSU. */
  zeroEqualsOne: v.union(v.boolean(), v.null()),
  /** The last NSU read and whether the queue answered empty after it. */
  lastNsu: v.union(v.number(), v.null()),
  ended: v.boolean(),
});
type DistributionRead = Infer<typeof distributionRead>;

/**
 * Title, version, servers and the paths of an OpenAPI document, each with its methods and the
 * parameters as `in:name`, `*` when required (`$ref` to `components.parameters` resolved); nothing
 * when it is not one. The parameters say what `GET /DFe/{NSU}` asks for: the ADN of production
 * refused NSU 0 and 1, plain and with the `lote` parameters, with 400 and no error items (#16).
 */
export function openapiOutline(body: string) {
  try {
    const doc = JSON.parse(body) as {
      info?: { title?: unknown; version?: unknown };
      servers?: unknown;
      paths?: Record<string, unknown>;
      components?: { parameters?: Record<string, unknown> };
    };
    const textOf = (value: unknown) => (typeof value === "string" ? value.slice(0, 200) : null);
    const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
    const parameterOf = (value: unknown): string | null => {
      let param = value as { $ref?: unknown; name?: unknown; in?: unknown; required?: unknown };
      if (param && typeof param.$ref === "string") {
        const ref = /^#\/components\/parameters\/(.+)$/.exec(param.$ref)?.[1];
        param = (ref && (doc.components?.parameters?.[ref] as typeof param)) || {};
      }
      if (!param || typeof param.name !== "string" || !NAME.test(param.name)) return null;
      const where = typeof param.in === "string" && NAME.test(param.in) ? param.in : "?";
      return `${where}:${param.name}${param.required === true ? "*" : ""}`;
    };
    const parametersOf = (list: unknown) =>
      (Array.isArray(list) ? list : []).flatMap((item) => parameterOf(item) ?? []);
    const paths = Object.entries(doc.paths ?? {})
      .slice(0, MAX_OPENAPI_PATHS)
      .map(([path, raw]) => {
        const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const methods = Object.keys(item).filter((method) =>
          /^(get|post|put|patch|delete|head|options)$/i.test(method),
        );
        const shared = parametersOf(item.parameters);
        const own = methods.flatMap((method) =>
          parametersOf((item[method] as { parameters?: unknown } | null)?.parameters),
        );
        return {
          path: path.slice(0, 300),
          methods: methods.map((method) => method.toUpperCase()),
          parameters: [...new Set([...shared, ...own])].slice(0, 30),
        };
      });
    const servers = (Array.isArray(doc.servers) ? doc.servers : [])
      .flatMap((server) => textOf((server as { url?: unknown } | null)?.url) ?? [])
      .slice(0, 5);
    return { title: textOf(doc.info?.title), version: textOf(doc.info?.version), servers, paths };
  } catch {
    return { title: null, version: null, servers: [], paths: [] };
  }
}

/**
 * Read-only proof of the ADN distribution for one company (#16): the OpenAPI of the contribuintes
 * API and the queue by NSU (`GET /contribuintes/DFe/{NSU}`), with the company's A1, in the ADN of
 * production only, under the policy of the production probe (the company with the issuance
 * released or withdrawn on the site). At most `DISTRIBUTION_READS` GETs to the queue: up to
 * `pages` pages following the cursor, the first page again (repetition), and the start at 1 when
 * the run started at 0. Nothing is acknowledged, stored or sent; the result has hashes, types and
 * NSUs, never the XML. Every run goes to the probe history and the certificate audit.
 */
export const distribution = internalAction({
  args: {
    organizationId: v.id("organizations"),
    companyId: v.id("companies"),
    operator: v.string(),
    reason: v.string(),
    /**
     * First NSU asked; 0 by default. The query answers the NSUs after the one asked (18/12/2026,
     * with `cnpjConsulta`), so 0 is the only start that reads NSU 1.
     */
    nsu: v.optional(v.number()),
    /** Pages to follow, 1 to `DISTRIBUTION_PAGES`; all by default. */
    pages: v.optional(v.number()),
  },
  returns: distributionResult,
  handler: async (ctx, args): Promise<Infer<typeof distributionResult>> => {
    const start = args.nsu ?? 0;
    const pages = args.pages ?? DISTRIBUTION_PAGES;
    if (
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !Number.isInteger(pages) ||
      pages < 1 ||
      pages > DISTRIBUTION_PAGES
    )
      throw new ConvexError({ code: "INVALID_REQUEST" });
    const answer: Granted | { denied: string } = await ctx.runMutation(
      internal.certificateUse.authorizeProbe,
      { ...scopeOf(args), kind: "probe", environment: "producao", distribution: true },
    );
    if ("denied" in answer) throw new ConvexError({ code: answer.denied });
    const granted = answer;
    const cert = granted.certificate;
    if (!cert.envelope || !cert.metadata || granted.environment !== "producao")
      throw new ConvexError({ code: "CERTIFICATE_UNAVAILABLE" });
    const cnpj = cert.metadata.cnpj;
    const host = productionHost(ADN_HOSTS.producao);
    let material: ReturnType<typeof decryptCertificate> | undefined;
    let result: "success" | "failed" = "failed";
    const history: Read[] = [];
    try {
      material = decryptCertificate(
        currentCertificateKeyring(),
        { ...cert, id: cert._id },
        cert.envelope,
      );
      // A page brings up to 50 documents in gzip+base64; 256 KiB could cut a page of NFS-e.
      const { transport, state } = probeTransport(`https://${host}`, material, DISTRIBUTION_BYTES);

      const openapi = {
        path: CONTRIBUINTES_OPENAPI_PATH,
        httpStatus: null as number | null,
        bytes: null as number | null,
        sha256: null as string | null,
        title: null as string | null,
        version: null as string | null,
        servers: [] as string[],
        paths: [] as { path: string; methods: string[]; parameters: string[] }[],
        transportError: null as string | null,
      };
      try {
        const response = await transport({
          method: "GET",
          url: `https://${host}${CONTRIBUINTES_OPENAPI_PATH}`,
          headers: { Accept: "application/json" },
        });
        openapi.httpStatus = response.status;
        openapi.bytes = Buffer.byteLength(response.body, "utf8");
        openapi.sha256 = sha256HexSync(response.body);
        if (response.status >= 200 && response.status < 300)
          Object.assign(openapi, openapiOutline(response.body));
      } catch {
        openapi.transportError = state.error;
      }
      history.push({
        target: "adn-openapi",
        host,
        outcome: openapi.httpStatus === null ? (state.error ?? "failed") : "read",
        httpStatus: openapi.httpStatus,
      });

      const reads: DistributionRead[] = [];
      let lote = false;
      const read = async (nsu: number, purpose: string): Promise<DistributionRead> => {
        state.error = null;
        const entry: DistributionRead = {
          purpose,
          nsu,
          lote,
          outcome: "failed",
          code: null,
          httpStatus: null,
          transportError: null,
          diagnostic: null,
          status: null,
          codes: [],
          alerts: [],
          itemKeys: [],
          documents: [],
        };
        try {
          const response = await transport({
            method: "GET",
            // The company's own CNPJ as `cnpjConsulta`: without it the ADN refused the queue.
            url: `https://${host}${distributionPath(nsu, { cnpj, lote })}`,
            headers: { Accept: "application/json" },
          });
          const outcome = readDistribution(response);
          entry.outcome = outcome.kind;
          entry.httpStatus = outcome.httpStatus;
          if ("code" in outcome) entry.code = outcome.code;
          if (outcome.kind === "uncertain") entry.diagnostic = outcome.diagnostic;
          if (
            outcome.kind === "documents" ||
            outcome.kind === "empty" ||
            outcome.kind === "rejected"
          )
            entry.status = outcome.status;
          if (outcome.kind === "rejected") {
            entry.alerts = outcome.alerts;
            entry.itemKeys = outcome.itemKeys;
          }
          if ("codes" in outcome) entry.codes = outcome.codes;
          if (outcome.kind === "documents") {
            entry.alerts = outcome.alerts;
            const notes = outcome.documents.map((doc) => ({
              doc,
              dpsId: doc.xml ? dpsIdOf(doc.xml) : null,
            }));
            const lookups = notes.flatMap(({ doc, dpsId }) =>
              dpsId && doc.accessKey ? [{ dpsId, accessKey: doc.accessKey }] : [],
            );
            const here = lookups.length
              ? await ctx.runQuery(internal.certificateUse.probeIssuedHere, {
                  companyId: args.companyId,
                  notes: lookups,
                })
              : [];
            let next = 0;
            entry.documents = notes.map(({ doc, dpsId }) => ({
              nsu: doc.nsu,
              accessKey: doc.accessKey,
              documentType: doc.documentType,
              eventType: doc.eventType,
              generatedAt: doc.generatedAt,
              xmlSha256: doc.xml === null ? null : sha256HexSync(doc.xml),
              xmlBytes: doc.xml === null ? null : Buffer.byteLength(doc.xml, "utf8"),
              xmlError: doc.xmlError,
              roles: doc.xml ? rolesOf(doc.xml, cnpj) : [],
              issuedHere: dpsId && doc.accessKey ? here[next++]! : null,
            }));
          }
        } catch {
          entry.transportError = state.error;
        }
        reads.push(entry);
        history.push({
          target: `adn-dfe:${purpose}`,
          host,
          outcome: entry.transportError ?? entry.outcome,
          httpStatus: entry.httpStatus,
        });
        return entry;
      };

      let first = await read(start, "page");
      // `lote=true` (a parameter of the OpenAPI, undocumented), once, if the query without it did
      // not answer the queue's shape or was refused.
      const unanswered = (entry: DistributionRead) =>
        entry.outcome === "uncertain" || entry.outcome === "rejected";
      if (unanswered(first)) {
        lote = true;
        first = await read(start, "page");
        if (unanswered(first)) lote = false;
      }
      let last = first;
      let lastNsu: number | null = null;
      // Whether `/DFe/{NSU}` includes the NSU asked. The next page is asked at the last NSU read,
      // not after it: an inclusive query repeats that one record (seen, and then the cursor moves
      // past it), an exclusive one gives the next; asking `last + 1` would skip a record if the
      // query were exclusive. Unknown until a follow-up page answers.
      let inclusive: boolean | null = null;
      for (let page = 1; ; page++) {
        if (last.outcome !== "documents") break;
        lastNsu = Math.max(...last.documents.map((doc) => doc.nsu));
        if (page >= pages || reads.length >= DISTRIBUTION_READS - 2) break;
        const asked: number = inclusive ? lastNsu + 1 : lastNsu;
        last = await read(asked, "page");
        if (inclusive === null && asked === lastNsu) {
          // The record at `lastNsu` exists, so an empty answer means the query excludes it.
          if (last.outcome === "documents") inclusive = last.documents[0]!.nsu === lastNsu;
          else if (last.outcome === "empty") inclusive = false;
        }
      }
      const ended = last.outcome === "empty";
      const fingerprint = (entry: DistributionRead) =>
        entry.documents.map((doc) => `${doc.nsu}:${doc.xmlSha256}`).join(",");
      let repeatMatches: boolean | null = null;
      let zeroEqualsOne: boolean | null = null;
      if (first.outcome === "documents") {
        const again = await read(start, "repeat");
        if (again.outcome === "documents")
          repeatMatches = fingerprint(again) === fingerprint(first);
        if (start === 0 && reads.length < DISTRIBUTION_READS) {
          const one = await read(1, "cursor-one");
          if (one.outcome === "documents")
            zeroEqualsOne = one.documents[0]!.nsu === first.documents[0]!.nsu;
        }
      }
      result = reads.some((entry) => entry.transportError === null) ? "success" : "failed";
      return {
        certificate: { id: cert._id, version: cert.version },
        openapi,
        reads,
        inclusive,
        repeatMatches,
        zeroEqualsOne,
        lastNsu,
        ended,
      };
    } finally {
      material?.dispose();
      await ctx.runMutation(internal.certificateUse.completeProbe, {
        organizationId: args.organizationId,
        companyId: args.companyId,
        eventId: granted.eventId,
        certificateId: cert._id,
        version: cert.version,
        result,
        reads: history,
      });
    }
  },
});
