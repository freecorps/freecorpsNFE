import { dhBrasilia } from "@freecorps/fiscal-nfse/pure";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { NfeSnapshot } from "./lib/nfeIssuanceCore";
import { activeClaim } from "./lib/operationCore";
import { claimFields } from "./lib/operationValues";

/**
 * Synthetic authority of the NF-e sandbox (transport `simulated`, ADR 0016, §7). It keeps its
 * state per company, environment and access key, answers only the claimed operation of a
 * simulated sandbox issuance, and only for that issuance's own key. Nothing here has fiscal value:
 * the protocol it returns carries `tpAmb` 2 and a synthetic `nProt`.
 *
 * Outcomes are chosen by markers in `additionalInfo` (`infCpl`), so an integration can rehearse
 * each one:
 *
 * - `[simular:rejeicao]`: rejection `SIM100`, definitive.
 * - `[simular:denegacao]`: denial, protocol with cStat 302.
 * - `[simular:indisponivel]`: the first submission answers "serviço paralisado" (transient).
 * - `[simular:timeout]`: the first submission is authorized but the answer is lost; the
 *   consultation by key finds it, without a resend.
 * - `[simular:perda]`: the first submission is lost before reaching the authority; the
 *   consultation answers "não consta" and the same bytes are sent again.
 * - `[simular:duplicidade]`: like `timeout`, but the first consultation still answers "não
 *   consta"; the resend gets "Duplicidade de NF-e" and the next consultation finds the note.
 */
const marker = (text: string | undefined, name: string) =>
  (text ?? "").toLowerCase().includes(`[simular:${name}]`);

/** Deterministic 15-digit protocol number of the key. */
function protocolNumber(accessKey: string) {
  let hash = 7;
  for (const char of accessKey) hash = (hash * 31 + char.charCodeAt(0)) % 1_000_000_000_000;
  return `9${accessKey.slice(0, 2)}${String(hash).padStart(12, "0")}`;
}

const protocolReply = v.object({
  kind: v.literal("protocol"),
  status: v.string(),
  reason: v.string(),
  number: v.string(),
  receivedAt: v.string(),
  digest: v.string(),
});
const reply = v.union(
  v.object({ kind: v.literal("lost") }),
  protocolReply,
  v.object({ kind: v.literal("rejected"), code: v.string(), message: v.string() }),
  v.object({ kind: v.literal("duplicate") }),
  v.object({ kind: v.literal("unavailable") }),
  v.object({ kind: v.literal("absent") }),
);

const REASONS: Record<string, string> = {
  "100": "Autorizado o uso da NF-e",
  "302": "Uso Denegado: Irregularidade fiscal do destinatario",
};

function decided(state: Doc<"nfeIssuanceSimulations">) {
  return {
    kind: "protocol" as const,
    status: state.status!,
    reason: REASONS[state.status!] ?? "Sandbox freecorpsNFE",
    number: state.protocolNumber!,
    receivedAt: state.receivedAt!,
    digest: state.digest!,
  };
}

async function stateOf(ctx: MutationCtx, op: Doc<"operations">, accessKey: string) {
  return ctx.db
    .query("nfeIssuanceSimulations")
    .withIndex("by_companyId_and_environment_and_accessKey", (q) =>
      q.eq("companyId", op.companyId).eq("environment", op.environment).eq("accessKey", accessKey),
    )
    .unique();
}

export const exchange = internalMutation({
  args: {
    ...claimFields,
    method: v.union(v.literal("submit"), v.literal("consult")),
    accessKey: v.string(),
    xml: v.optional(v.string()),
  },
  returns: reply,
  handler: async (ctx, { method, accessKey, xml, ...claim }) => {
    const op = await activeClaim(ctx, claim);
    const issuance = op
      ? await ctx.db
          .query("nfeIssuances")
          .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
          .unique()
      : null;
    // Only the claimed operation of a simulated sandbox issuance reaches the simulator, and only
    // with the key that issuance fixed: no other company's or issuance's state answers.
    if (
      !op ||
      !issuance ||
      op.environment !== "sandbox" ||
      issuance.transport !== "simulated" ||
      issuance.accessKey !== accessKey
    )
      return { kind: "lost" as const };
    const info = (JSON.parse(issuance.snapshot) as NfeSnapshot).request.additionalInfo;
    const state = await stateOf(ctx, op, accessKey);
    if (method === "consult") {
      if (state && state.lag > 0) {
        await ctx.db.patch("nfeIssuanceSimulations", state._id, { lag: state.lag - 1 });
        return { kind: "absent" as const };
      }
      return state?.status ? decided(state) : { kind: "absent" as const };
    }
    const digest = /<DigestValue>([^<]+)<\/DigestValue>/.exec(xml ?? "")?.[1];
    if (!xml || !digest || !xml.includes(`Id="NFe${accessKey}"`))
      return { kind: "rejected" as const, code: "SIM001", message: "NF-e ilegível." };
    const posts = (state?.posts ?? 0) + 1;
    const save = async (fields: Partial<Doc<"nfeIssuanceSimulations">>) => {
      if (state) await ctx.db.patch("nfeIssuanceSimulations", state._id, { posts, ...fields });
      else
        await ctx.db.insert("nfeIssuanceSimulations", {
          organizationId: op.organizationId,
          companyId: op.companyId,
          environment: op.environment,
          accessKey,
          posts,
          lag: 0,
          ...fields,
        });
    };
    // A key the authority already decided is a duplicate, whatever the bytes (cStat 204).
    if (state?.status) {
      await save({});
      return { kind: "duplicate" as const };
    }
    const first = posts === 1;
    if (marker(info, "rejeicao")) {
      await save({});
      return {
        kind: "rejected" as const,
        code: "SIM100",
        message:
          "Rejeição simulada pelo sandbox: as informações complementares pediram [simular:rejeicao].",
      };
    }
    if (first && marker(info, "indisponivel")) {
      await save({});
      return { kind: "unavailable" as const };
    }
    if (first && marker(info, "perda")) {
      await save({});
      return { kind: "lost" as const };
    }
    const decision = {
      status: marker(info, "denegacao") ? "302" : "100",
      protocolNumber: protocolNumber(accessKey),
      receivedAt: dhBrasilia(new Date()),
      digest,
    };
    if (first && (marker(info, "timeout") || marker(info, "duplicidade"))) {
      await save({ ...decision, lag: marker(info, "duplicidade") ? 1 : 0 });
      return { kind: "lost" as const };
    }
    await save(decision);
    return decided({ ...(state ?? ({} as Doc<"nfeIssuanceSimulations">)), ...decision });
  },
});
