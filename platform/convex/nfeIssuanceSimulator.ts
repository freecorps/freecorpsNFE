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

// ---------------------------------------------------------------------------------------------
// Cancellation and voiding (#595)

/**
 * The synthetic authority's answer to the cancellation event and to the voiding, under the same
 * rules: only the claimed operation of a simulated sandbox request, only for its own key or
 * range. The state lives in `nfeIssuanceSimulations` under the event's or the range's `Id`, with
 * the company and the environment, so the same CNPJ in another organization never shares it.
 *
 * Markers in the justification: `[simular:rejeicao]` (rejected, nothing registered),
 * `[simular:indisponivel]` (the first submission is not processed), `[simular:perda]` (the first
 * submission is lost before reaching the authority), `[simular:timeout]` (registered, the answer
 * is lost). The cancellation is also rejected with 501 after 24 h of the authorization. A
 * cancellation already registered answers 573; a range already voided answers 563 with the
 * protocol it kept.
 */
const eventReply = v.union(
  v.object({ kind: v.literal("lost") }),
  v.object({ kind: v.literal("unavailable") }),
  v.object({ kind: v.literal("absent") }),
  v.object({
    kind: v.literal("answer"),
    status: v.string(),
    reason: v.string(),
    protocol: v.union(v.string(), v.null()),
    receivedAt: v.string(),
    digest: v.union(v.string(), v.null()),
  }),
);

const EVENT_REASONS: Record<string, string> = {
  "135": "Evento registrado e vinculado a NF-e",
  "573": "Rejeicao: Duplicidade de Evento",
  "501": "Rejeicao: Prazo de cancelamento superior ao previsto na Legislacao",
  "102": "Inutilizacao de numero homologado",
  "563": "Rejeicao: Ja existe pedido de inutilizacao com a mesma faixa de inutilizacao",
};
/** Deterministic 15-digit protocol number of an event or a range. */
const eventProtocol = (id: string) =>
  protocolNumber(id.replace(/\D/g, "").slice(-44).padStart(44, "0")).replace(/^9/, "8");

export const exchangeEvent = internalMutation({
  args: {
    ...claimFields,
    method: v.union(v.literal("cancel"), v.literal("consult"), v.literal("void")),
    id: v.string(),
    xml: v.optional(v.string()),
  },
  returns: eventReply,
  handler: async (ctx, { method, id, xml, ...claim }) => {
    const op = await activeClaim(ctx, claim);
    if (!op || op.environment !== "sandbox") return { kind: "lost" as const };
    const now = Date.now();
    let justification: string;
    let submissions: number;
    if (method === "void") {
      const voiding = await ctx.db
        .query("nfeVoidings")
        .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
        .unique();
      if (!voiding || voiding.rangeId !== id) return { kind: "lost" as const };
      justification = voiding.justification;
      submissions = voiding.submissions;
    } else {
      const cancellation = await ctx.db
        .query("nfeCancellations")
        .withIndex("by_operationId", (q) => q.eq("operationId", op._id))
        .unique();
      const issuance = cancellation
        ? await ctx.db.get("nfeIssuances", cancellation.nfeIssuanceId)
        : null;
      if (
        !cancellation ||
        !issuance ||
        issuance.transport !== "simulated" ||
        id !== `ID110111${issuance.accessKey}01`
      )
        return { kind: "lost" as const };
      justification = cancellation.justification;
      submissions = cancellation.submissions;
      const state = await stateOf(ctx, op, id);
      if (method === "consult")
        return state?.status
          ? {
              kind: "answer" as const,
              status: state.status,
              reason: EVENT_REASONS[state.status] ?? "Sandbox freecorpsNFE",
              protocol: state.protocolNumber ?? null,
              receivedAt: state.receivedAt!,
              digest: state.digest ?? null,
            }
          : { kind: "absent" as const };
      const authorizedAt = Date.parse(issuance.protocol?.receivedAt ?? "");
      if (!state?.status && !(now - authorizedAt <= 24 * 60 * 60 * 1000))
        return {
          kind: "answer" as const,
          status: "501",
          reason: EVENT_REASONS["501"]!,
          protocol: null,
          receivedAt: dhBrasilia(new Date(now)),
          digest: null,
        };
    }
    const digest = /<DigestValue>([^<]+)<\/DigestValue>/.exec(xml ?? "")?.[1] ?? null;
    if (!xml || !digest || !xml.includes(`Id="${id}"`))
      return {
        kind: "answer" as const,
        status: "SIM001",
        reason: "Pedido ilegivel.",
        protocol: null,
        receivedAt: dhBrasilia(new Date(now)),
        digest: null,
      };
    const state = await stateOf(ctx, op, id);
    const posts = (state?.posts ?? 0) + 1;
    const save = async (fields: Partial<Doc<"nfeIssuanceSimulations">>) => {
      if (state) await ctx.db.patch("nfeIssuanceSimulations", state._id, { posts, ...fields });
      else
        await ctx.db.insert("nfeIssuanceSimulations", {
          organizationId: op.organizationId,
          companyId: op.companyId,
          environment: op.environment,
          accessKey: id,
          posts,
          lag: 0,
          ...fields,
        });
    };
    if (state?.status) {
      await save({});
      // A registered event or range: 573 for the event, 563 with the kept protocol for the range.
      return method === "void"
        ? {
            kind: "answer" as const,
            status: "563",
            reason: EVENT_REASONS["563"]!,
            protocol: state.protocolNumber ?? null,
            receivedAt: state.receivedAt!,
            digest: state.digest ?? null,
          }
        : {
            kind: "answer" as const,
            status: "573",
            reason: EVENT_REASONS["573"]!,
            protocol: null,
            receivedAt: dhBrasilia(new Date(now)),
            digest: null,
          };
    }
    const first = submissions === 1;
    if (marker(justification, "rejeicao")) {
      await save({});
      return {
        kind: "answer" as const,
        status: "SIM100",
        reason: "Rejeicao simulada pelo sandbox: a justificativa pediu [simular:rejeicao].",
        protocol: null,
        receivedAt: dhBrasilia(new Date(now)),
        digest: null,
      };
    }
    if (first && marker(justification, "indisponivel")) {
      await save({});
      return { kind: "unavailable" as const };
    }
    if (first && marker(justification, "perda")) {
      await save({});
      return { kind: "lost" as const };
    }
    const status = method === "void" ? "102" : "135";
    const decision = {
      status,
      protocolNumber: eventProtocol(id),
      receivedAt: dhBrasilia(new Date(now)),
      digest,
    };
    await save(decision);
    if (first && marker(justification, "timeout")) return { kind: "lost" as const };
    return {
      kind: "answer" as const,
      status,
      reason: EVENT_REASONS[status]!,
      protocol: decision.protocolNumber,
      receivedAt: decision.receivedAt,
      digest,
    };
  },
});
