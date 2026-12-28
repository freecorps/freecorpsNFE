import { accountPolicy } from "../account-policy.mjs";
import { installationOrigin } from "../installation";
import { fiscalProofPolicy, productEnvironmentOf, proofFiscalTarget } from "./lib/fiscalProof";

/**
 * The deployment variables the profile reads. Only `requirePlatformEnvironment` passes
 * `process.env`; every other module reads the result from the validated profile (#130).
 */
export type DeploymentVariables = Readonly<Record<string, string | undefined>>;

/**
 * Variables of the separate fiscal production deployment that ADR 0013 retired. A deployment that
 * still carries one is refused instead of silently ignoring it: the fiscal issuance now opens only
 * by `FNFE_ISSUANCE_FISCAL` and the company's own release.
 */
const retiredIssuanceVariables = ["FNFE_ISSUANCE_ENV", "FNFE_NFSE_PRODUCTION_COMPANIES"] as const;

/**
 * Company ids separated by commas. Empty or malformed means none: a list of companies allowed to
 * reach a tax authority fails closed.
 */
export function companyList(raw: string | undefined): ReadonlySet<string> {
  const value = (raw ?? "").trim();
  if (!value) return new Set();
  const ids = value.split(",").map((id) => id.trim());
  return ids.every((id) => /^[a-zA-Z0-9]{1,100}$/.test(id)) ? new Set(ids) : new Set();
}

/**
 * Profiles the platform runs under (`APP_ENV`): the loopback development stack, the controlled
 * validation deployment and the hosted installation. All keep crons off; the profile never
 * selects the product environment or the fiscal transport, which keep their own gates.
 */
export const platformProfiles = ["development", "validation", "installation"] as const;
export type PlatformProfile = (typeof platformProfiles)[number];

/**
 * Checks the deployment against its profile. Accounts are separate from fiscal integrations. The
 * profile is the only reader of the fiscal, issuance and capture variables (#130): a module that
 * needs one reads the validated field here, so a partial or invalid combination is refused
 * everywhere.
 */
export function requirePlatformEnvironment() {
  const profile: PlatformProfile =
    process.env.APP_ENV === "development" || process.env.APP_ENV === "installation"
      ? process.env.APP_ENV
      : "validation";
  const local = profile === "development";
  const installation = profile === "installation";
  // The throwaway preview of the read evaluation (#642) runs no platform profile, and a platform
  // deployment never opens the hosted proof functions (`testing/operationProof.ts`).
  if (process.env.FNFE_HOSTED_PROOF !== undefined)
    throw new Error("Invalid platform configuration: FNFE_HOSTED_PROOF");
  if (installation) {
    installationOrigin(process.env.SITE_URL);
    installationOrigin(process.env.CONVEX_SITE_URL);
    // Public REST address served by the Worker; direct backend calls are refused.
    installationOrigin(process.env.API_URL);
    if (process.env.AUTH_PROXY_MODE !== "signed" || process.env.FISCAL_ENV !== "disabled")
      throw new Error(
        "Invalid installation configuration: signed proxy and disabled fiscal transport required",
      );
    // The site captures through the company release (ADR 0007, phase 4), never the #50 policy.
    if (process.env.FNFE_FISCAL_PROOF !== undefined)
      throw new Error("Invalid platform configuration: FNFE_FISCAL_PROOF");
    if (![undefined, "", "disabled", "sefaz"].includes(process.env.FNFE_CAPTURE_TRANSPORT))
      throw new Error("Invalid platform configuration: FNFE_CAPTURE_TRANSPORT");
    if (![undefined, "", "disabled", "adn"].includes(process.env.FNFE_CAPTURE_NFSE_TRANSPORT))
      throw new Error("Invalid platform configuration: FNFE_CAPTURE_NFSE_TRANSPORT");
  }
  // The capture reads the production on the dedicated #50 target, marked at publish, where the
  // platform environment is production too; the site reaches it per released company
  // (`captureFiscal`, `issuanceFiscal` below).
  const fiscalTarget = proofFiscalTarget(process.env);
  if (process.env.FNFE_PROOF_FISCAL_ENV && fiscalTarget !== "production")
    throw new Error("Invalid platform configuration: FNFE_PROOF_FISCAL_ENV");
  for (const name of retiredIssuanceVariables)
    // Present at all, even empty, is refused (ADR 0013).
    if (process.env[name] !== undefined) throw new Error(`Invalid platform configuration: ${name}`);
  const fiscalEnv =
    process.env.FISCAL_ENV === fiscalTarget && process.env.FNFE_CAPTURE_TRANSPORT === "sefaz"
      ? fiscalTarget
      : "disabled";
  if (
    local &&
    (!/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.CONVEX_SITE_URL ?? "") ||
      !/^http:\/\/localhost:\d+$/.test(process.env.SITE_URL ?? ""))
  )
    throw new Error("Local platform requires loopback backend and frontend");
  const expected = {
    APP_ENV: profile,
    PRODUCT_ENV: productEnvironmentOf(fiscalTarget),
    FISCAL_ENV: fiscalEnv,
    FNFE_CRONS: "off",
    SITE_URL:
      local || installation
        ? process.env.SITE_URL
        : "https://freecorpsnfe-validation.freecorps.workers.dev",
  };
  const webhookMode = process.env.WEBHOOK_MODE;
  if (webhookMode !== "disabled" && webhookMode !== "https")
    throw new Error("Invalid platform configuration: WEBHOOK_MODE");
  for (const [name, value] of Object.entries(expected)) {
    if (process.env[name] !== value) {
      throw new Error(`Invalid platform configuration: ${name}`);
    }
  }
  let accounts: ReturnType<typeof accountPolicy>;
  try {
    accounts = accountPolicy(process.env, local);
  } catch {
    throw new Error("Invalid platform configuration: accounts");
  }
  return {
    profile,
    local,
    installation,
    appEnv: profile,
    productEnv: expected.PRODUCT_ENV,
    siteUrl: process.env.SITE_URL!,
    /** `CONVEX_SITE_URL`, the backend's own HTTP address (Better Auth's `baseURL`). */
    convexSiteUrl: process.env.CONVEX_SITE_URL!,
    apiUrl: installation ? process.env.API_URL! : process.env.CONVEX_SITE_URL!,
    accounts,
    /** `CONVEX_CLOUD_URL`, recorded with release, probe and certificate events. */
    deploymentUrl: process.env.CONVEX_CLOUD_URL ?? "",
    /** Fiscal environment the #50 target may reach; `homologation` on every other deployment. */
    fiscalTarget,
    /** `disabled`, or the fiscal target when the real capture transport is on (#50 proof). */
    fiscalEnv,
    /**
     * `enabled` when the hosted site may issue real NFS-e for released companies (ADR 0013):
     * `FNFE_ISSUANCE_FISCAL=enabled` on the sandbox-based installation only: never on a
     * developer's loopback stack nor on the validation profile. Any other value is the general
     * cut, and it says nothing about whether any company is released.
     */
    issuanceFiscal:
      installation &&
      expected.PRODUCT_ENV === "sandbox" &&
      process.env.FNFE_ISSUANCE_FISCAL === "enabled"
        ? ("enabled" as const)
        : ("disabled" as const),
    /**
     * The address of the production Sefin for the notes accepted from now on: `v2` (layout 1.02)
     * with `FNFE_ISSUANCE_SEFIN_API=v2`, otherwise `v1` (`/SefinNacional`, layout 1.01). It opens
     * no issuance, and a note already accepted keeps the address frozen in its snapshot.
     */
    issuanceSefinApi:
      process.env.FNFE_ISSUANCE_SEFIN_API === "v2" ? ("v2" as const) : ("v1" as const),
    /**
     * Companies whose NFS-e leaves the simulator for the restricted production (ADR 0004 §8,
     * phase 3): the sandbox, `FNFE_NFSE_SANDBOX_TRANSPORT=producao-restrita` **and** the company
     * in `FNFE_NFSE_RESTRICTED_COMPANIES`. Empty anywhere else.
     */
    restrictedCompanies:
      expected.PRODUCT_ENV === "sandbox" &&
      process.env.FNFE_NFSE_SANDBOX_TRANSPORT === "producao-restrita"
        ? companyList(process.env.FNFE_NFSE_RESTRICTED_COMPANIES)
        : companyList(undefined),
    /**
     * Companies whose NF-e 55 leaves the simulator for the SEFAZ homologation (`tpAmb` 2, ADR
     * 0016 §7): the sandbox, `FNFE_NFE_SANDBOX_TRANSPORT=sefaz-homologacao` **and** the company
     * in `FNFE_NFE_HOMOLOGATION_COMPANIES`. Empty anywhere else, and with only one of the two.
     * Its own variables: neither the NFS-e's nor `FNFE_ISSUANCE_FISCAL` reach the NF-e.
     */
    nfeHomologationCompanies:
      expected.PRODUCT_ENV === "sandbox" &&
      process.env.FNFE_NFE_SANDBOX_TRANSPORT === "sefaz-homologacao"
        ? companyList(process.env.FNFE_NFE_HOMOLOGATION_COMPANIES)
        : companyList(undefined),
    /** `WEBHOOK_MODE`: `https` delivers the outbox, `disabled` keeps it. */
    webhookMode,
    /**
     * `FNFE_AD_CONVERSIONS=enabled`: a sign-in that brings a Google Ads click id records the new
     * account and reports it to Google (#425). Never on a developer's loopback stack. Off, no
     * click id is stored at all.
     */
    adConversions:
      !local && process.env.FNFE_AD_CONVERSIONS === "enabled"
        ? ("enabled" as const)
        : ("disabled" as const),
    /**
     * `FNFE_CAPTURE_FISCAL=enabled`: companies may release the site capture, and released ones
     * read as released (`lib/fiscalCaptureRelease.ts`). Any other value is the general cut.
     */
    captureSwitch:
      process.env.FNFE_CAPTURE_FISCAL === "enabled" ? ("enabled" as const) : ("disabled" as const),
    /**
     * `FNFE_CAPTURE_NFSE_FISCAL=enabled`: companies may release the NFS-e capture, and released
     * ones read as released (`lib/nfseCaptureRelease.ts`, ADR 0018). Any other value is its
     * general cut; the NF-e capture and the issuance switches never reach it.
     */
    nfseCaptureSwitch:
      process.env.FNFE_CAPTURE_NFSE_FISCAL === "enabled"
        ? ("enabled" as const)
        : ("disabled" as const),
    /** `FNFE_CAPTURE_NFSE_TRANSPORT=adn`: the real ADN adapter answers; anything else refuses. */
    nfseCaptureTransport:
      process.env.FNFE_CAPTURE_NFSE_TRANSPORT === "adn" ? ("adn" as const) : ("disabled" as const),
    /**
     * `enabled` when the hosted site may query the ADN for released companies (ADR 0018, §2): both
     * NFS-e capture switches on. The NF-e capture's switches never open nor close it.
     */
    nfseCaptureFiscal:
      installation &&
      expected.PRODUCT_ENV === "sandbox" &&
      process.env.FNFE_CAPTURE_NFSE_FISCAL === "enabled" &&
      process.env.FNFE_CAPTURE_NFSE_TRANSPORT === "adn"
        ? ("enabled" as const)
        : ("disabled" as const),
    /** `FNFE_CAPTURE_TRANSPORT=sefaz`: the real capture adapter answers; anything else refuses. */
    captureTransport:
      process.env.FNFE_CAPTURE_TRANSPORT === "sefaz" ? ("sefaz" as const) : ("disabled" as const),
    /** The #50 proof policy (`FNFE_FISCAL_PROOF`), or null when absent or malformed. */
    fiscalProof: fiscalProofPolicy(process.env.FNFE_FISCAL_PROOF),
    /** `FNFE_CAPTURE_ALERT_EMAIL` as written; `lib/captureSupervision.ts` validates it. */
    captureAlertEmail: process.env.FNFE_CAPTURE_ALERT_EMAIL ?? "",
    /**
     * `enabled` when the hosted site may query the source for released companies: both site
     * switches on (`lib/siteCapture.ts`). It says nothing about whether any company is released.
     */
    captureFiscal:
      installation &&
      expected.PRODUCT_ENV === "sandbox" &&
      process.env.FNFE_CAPTURE_FISCAL === "enabled" &&
      process.env.FNFE_CAPTURE_TRANSPORT === "sefaz"
        ? ("enabled" as const)
        : ("disabled" as const),
    /**
     * `enabled` when the hosted site may send the awareness event of a received NF-e (#590): both
     * capture switches and `FNFE_MANIFEST_FISCAL=enabled`, a switch of its own because the event is
     * registered at the tax authority and the capture only reads.
     */
    manifestFiscal:
      installation &&
      expected.PRODUCT_ENV === "sandbox" &&
      process.env.FNFE_CAPTURE_FISCAL === "enabled" &&
      process.env.FNFE_CAPTURE_TRANSPORT === "sefaz" &&
      process.env.FNFE_MANIFEST_FISCAL === "enabled"
        ? ("enabled" as const)
        : ("disabled" as const),
  };
}

export type PlatformEnvironment = ReturnType<typeof requirePlatformEnvironment>;

/**
 * Operational switches read on any deployment, with or without a platform profile (#130). The bare
 * proof previews (`testing/operationProof.ts`) and the restore destinations of the cold archive
 * run the cold tier, the archive, imports and usage without one, and `requirePlatformEnvironment`
 * refuses there on purpose. So these are read as written, unvalidated, on every call (Node may
 * replace `process.env`); none of them opens a fiscal, account or delivery path, which stay
 * behind the validated profile.
 */
export function deploymentSwitches() {
  return {
    /** `FNFE_CRONS=off`, as every profile requires; a restore destination proves it before use. */
    cronsOff: process.env.FNFE_CRONS === "off",
    /** `FISCAL_ENV=disabled`: no real fiscal transport on the deployment. */
    fiscalDisabled: process.env.FISCAL_ENV === "disabled",
    /** The switch of either site capture, NF-e or NFS-e, for the isolation checks only. */
    captureFiscal:
      process.env.FNFE_CAPTURE_FISCAL === "enabled" ||
      process.env.FNFE_CAPTURE_NFSE_FISCAL === "enabled",
    /** `FNFE_COLD_TIER=enabled`, the cold tier's gate (`coldTier.ts`). */
    coldTier: process.env.FNFE_COLD_TIER === "enabled",
    /** `FNFE_COLD_LOCKED_THROUGH` as written; `coldTier.lockedThrough` validates it. */
    coldLockedThrough: process.env.FNFE_COLD_LOCKED_THROUGH,
    /** `FNFE_COLD_ARCHIVE` as written; only `enabled` opens the archive (`lib/coldArchiveCore.ts`). */
    coldArchive: process.env.FNFE_COLD_ARCHIVE ?? null,
    /** `FNFE_USAGE_LANES`: anything but `off` spreads reservations over the lanes. */
    usageLanes: process.env.FNFE_USAGE_LANES !== "off",
    /**
     * `FNFE_CAPACITY_LANES`: anything but `off` spreads the capacity totals over lanes and the
     * concurrency leases over numbered slots (#579).
     */
    capacityLanes: process.env.FNFE_CAPACITY_LANES !== "off",
  };
}
