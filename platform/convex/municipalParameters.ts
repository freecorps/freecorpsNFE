import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { municipalReadingOf } from "./lib/municipalParameters";
import {
  municipalRate,
  municipalReadingStatus,
  municipalWorld,
} from "./lib/municipalParameterValues";

/**
 * Records what one probe run read of the municipal parameters (#815), replacing the previous
 * reading of each code: the newest answer of the authority is the one in force. Internal: only
 * `issuanceProbe.verify` calls it, after the probe policy allowed the read.
 */
export const record = internalMutation({
  args: {
    world: municipalWorld,
    municipalityCode: v.string(),
    readBy: v.string(),
    sha256: v.string(),
    readings: v.array(
      v.object({
        serviceCode: v.string(),
        status: municipalReadingStatus,
        rates: v.array(municipalRate),
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const readAt = Date.now();
    for (const reading of args.readings) {
      const row = {
        world: args.world,
        municipalityCode: args.municipalityCode,
        serviceCode: reading.serviceCode,
        status: reading.status,
        rates: reading.rates,
        readAt,
        sha256: args.sha256,
        readBy: args.readBy,
      };
      const current = await municipalReadingOf(
        ctx,
        args.world,
        args.municipalityCode,
        reading.serviceCode,
      );
      if (current) await ctx.db.replace("nfseMunicipalParameters", current._id, row);
      else await ctx.db.insert("nfseMunicipalParameters", row);
    }
    return null;
  },
});
