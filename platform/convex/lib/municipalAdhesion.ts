import { hojeBrasilia } from "@freecorps/fiscal-nfse/pure";
import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { TransportMode } from "./issuanceValues";
import { DAY } from "./operationalAudit";

/**
 * Adhesion of the provider's municipality to the Emissor Nacional, read in the ADN before a DPS
 * number is reserved (#814). The route (`resolveRoute`) sends every municipality outside its
 * rules to the Sefin Nacional; a municipality that kept its own issuer only shares the notes with
 * the ADN, and the Sefin rejects the DPS of a non-opting provider there (E0039, ADR 0004). The
 * Simples Nacional issues by the Emissor Nacional anyway (Resolução CGSN 191/2026), so only the
 * non-opting provider is held.
 *
 * Only a fresh read decides. Without one (never read, read too old, ADN unavailable), the
 * platform assumes nothing: the DPS goes to the Sefin, whose answer is the evidence, and a new
 * read is scheduled when the transport is real.
 */
export type AdhesionWorld = Doc<"municipalAdhesions">["world"];

/** A read older than this neither refuses nor releases. */
export const ADHESION_FRESH_FOR = DAY;
/** Attempts of the same world and municipality are at least this far apart. */
export const ADHESION_RETRY_AFTER = 3_600_000;

/** ADN host of each world, fixed in code: the read action never takes a host from data. */
export const ADHESION_HOSTS: Readonly<Record<AdhesionWorld, string>> = {
  producao: "adn.nfse.gov.br",
  "producao-restrita": "adn.producaorestrita.nfse.gov.br",
};

/**
 * The world whose answer applies to an issuance: the restricted production for its own
 * transport, the production for the production and for the simulator, which mimics it.
 */
export const adhesionWorldOf = (transport: TransportMode): AdhesionWorld =>
  transport === "producao-restrita" ? "producao-restrita" : "producao";

export async function adhesionOf(ctx: QueryCtx, world: AdhesionWorld, municipalityCode: string) {
  return ctx.db
    .query("municipalAdhesions")
    .withIndex("by_world_and_municipalityCode", (q) =>
      q.eq("world", world).eq("municipalityCode", municipalityCode),
    )
    .unique();
}

/** A read that carries the flag and is at most `ADHESION_FRESH_FOR` old. */
const fresh = (row: Doc<"municipalAdhesions"> | null, now: number) =>
  row?.readAt !== undefined &&
  row.emissorNacional !== undefined &&
  now - row.readAt <= ADHESION_FRESH_FOR;

const brDate = (at: number) => hojeBrasilia(new Date(at)).split("-").reverse().join("/");

type AdhesionArgs = {
  transport: TransportMode;
  target: string;
  municipalityCode: string;
  simples: boolean;
  now: number;
};

/**
 * Whether a fresh read holds a non-opting provider bound to the Sefin Nacional, without throwing:
 * the date of that read, or `null`. `requireMunicipalAdhesion` refuses on it, and the issuance
 * readiness (`issuance.issuanceReadiness`) lists it, so the two never disagree.
 */
export async function municipalAdhesionRefusal(ctx: QueryCtx, args: AdhesionArgs) {
  return (await adhesionCheck(ctx, args)).refusedAt ?? null;
}
async function adhesionCheck(ctx: QueryCtx, args: AdhesionArgs) {
  if (args.target !== "sefin-nacional" || args.simples) return { applies: false as const };
  const row = await adhesionOf(ctx, adhesionWorldOf(args.transport), args.municipalityCode);
  const refusedAt = fresh(row, args.now) && row!.emissorNacional === 0 ? row!.readAt! : null;
  return { applies: true as const, row, refusedAt };
}

/**
 * Called on acceptance, after the route and before the number. Refuses a non-opting provider
 * bound to the Sefin Nacional whose municipality a fresh read says did not adhere; otherwise
 * lets it through and, on a real transport without a fresh read, schedules one.
 */
export async function requireMunicipalAdhesion(
  ctx: MutationCtx,
  args: AdhesionArgs & {
    organizationId: Id<"organizations">;
    companyId: Id<"companies">;
    environment: "sandbox" | "production";
  },
) {
  const check = await adhesionCheck(ctx, args);
  if (!check.applies) return;
  if (check.refusedAt !== null)
    throw new ConvexError({
      code: "NFSE_ROUTE_UNSUPPORTED",
      reason: "ROUTE_NO_ADHESION",
      message: `O município ${args.municipalityCode} não aderiu ao Emissor Nacional (leitura do ADN em ${brDate(check.refusedAt)}): prestador não optante do Simples Nacional emite pelo emissor da prefeitura, que esta plataforma não suporta.`,
    });
  if (args.transport !== "simulated" && !fresh(check.row, args.now))
    await scheduleAdhesionRead(ctx, args, check.row, args.now);
}

/**
 * Schedules a read of the company's municipality unless one was attempted in the last hour. The
 * read action checks the policy again in its own transaction; this only spares the scheduler.
 */
export async function scheduleAdhesionRead(
  ctx: MutationCtx,
  scope: {
    organizationId: Id<"organizations">;
    companyId: Id<"companies">;
    environment: "sandbox" | "production";
  },
  row: Doc<"municipalAdhesions"> | null,
  now: number,
) {
  if (row && now - row.attemptedAt < ADHESION_RETRY_AFTER) return;
  await ctx.scheduler.runAfter(0, internal.municipalAdhesionRead.read, {
    organizationId: scope.organizationId,
    companyId: scope.companyId,
    environment: scope.environment,
  });
}

/** Flags of the agreement; the body is `{ parametrosConvenio: {...} }` or the object itself. */
export function adhesionFlags(body: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = null;
  }
  const outer = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
  const inner = (
    outer.parametrosConvenio && typeof outer.parametrosConvenio === "object"
      ? outer.parametrosConvenio
      : outer
  ) as Record<string, unknown>;
  const flag = (value: unknown) => (typeof value === "number" ? value : null);
  return {
    aderenteAmbienteNacional: flag(inner.aderenteAmbienteNacional),
    aderenteEmissorNacional: flag(inner.aderenteEmissorNacional),
  };
}

/**
 * Records one answer. A 2xx with `aderenteEmissorNacional` 0 or 1 replaces the flags and
 * `readAt`; anything else only marks the attempt, so a failure never erases a good read.
 */
export async function recordAdhesion(
  ctx: MutationCtx,
  args: {
    world: AdhesionWorld;
    municipalityCode: string;
    httpStatus: number | null;
    code: string | null;
    aderenteEmissorNacional: number | null;
    aderenteAmbienteNacional: number | null;
    at: number;
  },
) {
  const definitive =
    args.httpStatus !== null &&
    args.httpStatus >= 200 &&
    args.httpStatus < 300 &&
    (args.aderenteEmissorNacional === 0 || args.aderenteEmissorNacional === 1);
  const outcome = args.httpStatus !== null ? String(args.httpStatus) : (args.code ?? "failed");
  const row = await adhesionOf(ctx, args.world, args.municipalityCode);
  const read = definitive
    ? {
        emissorNacional: args.aderenteEmissorNacional!,
        ...(args.aderenteAmbienteNacional !== null
          ? { ambienteNacional: args.aderenteAmbienteNacional }
          : {}),
        readAt: args.at,
      }
    : {};
  const fields = {
    world: args.world,
    municipalityCode: args.municipalityCode,
    attemptedAt: args.at,
    outcome,
  };
  if (!row) await ctx.db.insert("municipalAdhesions", { ...fields, ...read });
  // `replace` drops an `ambienteNacional` the new answer no longer carries.
  else if (definitive) await ctx.db.replace("municipalAdhesions", row._id, { ...fields, ...read });
  else await ctx.db.patch("municipalAdhesions", row._id, { attemptedAt: args.at, outcome });
}
