import { v, type Infer } from "convex/values";

/**
 * Validators of the municipal parameters of the national NFS-e (#815), the rates the ADN answered
 * to the operator probe. The rules and the reads are in `municipalParameters.ts`.
 */

/** The authority's world the reading came from: production or the restricted production. */
export const municipalWorld = v.union(v.literal("producao"), v.literal("producao-restrita"));
export type MunicipalWorld = Infer<typeof municipalWorld>;
export const municipalRate = v.object({
  /** ISS rate in percent, exact decimal text with 4 places (`2.0000`). */
  rate: v.string(),
  /** First day in force, `AAAA-MM-DD`. */
  from: v.string(),
  /** Last day in force, `AAAA-MM-DD`; null while open. */
  until: v.union(v.string(), v.null()),
});
export type MunicipalRate = Infer<typeof municipalRate>;
/**
 * `parametrized`: the authority answered rates for the code. `absent`: its history of rates
 * answered 404 with its own JSON ("sem dados"), so the municipality has no such code.
 */
export const municipalReadingStatus = v.union(v.literal("parametrized"), v.literal("absent"));
export const municipalReadingFields = {
  world: municipalWorld,
  municipalityCode: v.string(),
  /** `II.SS.DD.CCC`: the 6 digits of `cTribNac` and the 3 of the municipal complement. */
  serviceCode: v.string(),
  status: municipalReadingStatus,
  rates: v.array(municipalRate),
  /** When the probe read it, epoch ms. */
  readAt: v.number(),
  /** SHA-256 of the bodies the reading came from, in the order read: the version of the data. */
  sha256: v.string(),
};
export const municipalReading = v.object(municipalReadingFields);
export type MunicipalReading = Infer<typeof municipalReading>;
