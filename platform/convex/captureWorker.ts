"use node";
import { createHash } from "node:crypto";
import { ConvexError, v, type Infer } from "convex/values";
import { distributionRequest, parseDistribution } from "@freecorps/fiscal-nfe/distribution";
import {
  cteDistributionRequest,
  parseCteDistribution,
} from "@freecorps/fiscal-nfe/cte-distribution";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { claimFields, outcome } from "./lib/operationValues";
import { RefusedBeforeSend, transportWithCertificate } from "./lib/certificateRuntime";
import { distributionResult, httpResult, transportFailure } from "./lib/authorityHealth";
import { recordAuthorityCall } from "./lib/authorityRecord";
import { requirePlatformEnvironment } from "./environment";
import { productEnvironmentOf } from "./lib/fiscalProof";
import { siteCaptureProfile } from "./lib/siteCapture";
import { cutByVariable } from "./lib/captureAttention";
import { CAPTURE_ENVELOPE_SLICE, CAPTURE_STORE_PARALLELISM } from "./lib/captureValues";

/**
 * Deletes files no record holds. A failed delete leaves an orphan file, never a wrong record, so
 * it does not replace the result or the error the caller is about to return.
 */
const deleteFiles = async (ctx: ActionCtx, storageIds: Id<"_storage">[]) => {
  await Promise.allSettled(storageIds.map((storageId) => ctx.storage.delete(storageId)));
};

/**
 * Stores a slice's envelopes, `CAPTURE_STORE_PARALLELISM` at a time, and returns their ids in
 * order. If one store fails, the files already stored are deleted before the error escapes.
 */
async function storeSlice(ctx: ActionCtx, files: Uint8Array[]) {
  const storageIds: Id<"_storage">[] = [];
  for (let start = 0; start < files.length; start += CAPTURE_STORE_PARALLELISM) {
    const stored = await Promise.allSettled(
      files
        .slice(start, start + CAPTURE_STORE_PARALLELISM)
        .map((xml) =>
          ctx.storage.store(new Blob([Uint8Array.from(xml)], { type: "application/xml" })),
        ),
    );
    for (const result of stored) if (result.status === "fulfilled") storageIds.push(result.value);
    const failure = stored.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failure) {
      await deleteFiles(ctx, storageIds);
      throw failure.reason;
    }
  }
  return storageIds;
}

export const execute = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: async (ctx, args): Promise<Infer<typeof outcome>> => {
    const claim = { operationId: args.operationId, generation: args.generation, fence: args.fence };
    const input = await ctx.runMutation(internal.captureProcessing.prepare, claim);
    if (!input) return { kind: "definitive", code: "CAPTURE_INACTIVE" };
    // Nothing is sent before the window: a wait, never a failure (#421).
    if (input.waitUntil > Date.now())
      return { kind: "wait", code: "SOURCE_COOLDOWN", notBefore: input.waitUntil };
    let batchId: Id<"captureBatches">, raw: Uint8Array;
    // Whether this attempt asked the SEFAZ: a stored batch or a synthetic answer did not.
    let sent = false;
    if (input.batch) {
      const blob = await ctx.storage.get(input.batch.rawId);
      if (!blob) {
        await ctx.runMutation(internal.captureProcessing.failed, {
          ...claim,
          code: "BATCH_UNAVAILABLE",
        });
        return { kind: "definitive", code: "BATCH_UNAVAILABLE" };
      }
      raw = new Uint8Array(await blob.arrayBuffer());
      if (createHash("sha256").update(raw).digest("hex") !== input.batch.rawHash) {
        await ctx.runMutation(internal.captureProcessing.failed, {
          ...claim,
          code: "BATCH_HASH_MISMATCH",
        });
        return { kind: "definitive", code: "BATCH_HASH_MISMATCH" };
      }
      batchId = input.batch._id;
    } else {
      // Read now, not at the start: Node can replace `process.env` between invocations, and the
      // profile reads the current object.
      const platform = requirePlatformEnvironment();
      const synthetic: string | null =
        platform.local && platform.fiscalEnv === "disabled"
          ? await ctx.runMutation(internal.testing.captureProof.next, {
              streamId: input.stream._id,
            })
          : null;
      // `fiscalEnv` is the #50 target only with the real transport on (`environment.ts`).
      const proofTransport =
        platform.fiscalEnv !== "disabled" &&
        input.stream.environment === productEnvironmentOf(platform.fiscalTarget);
      // The hosted site: only production streams, whose operation `prepare` and the vault
      // authorize against the company's release (`lib/siteCapture.ts`).
      const siteTransport = siteCaptureProfile() && input.stream.environment === "production";
      // The CT-e has no release nor fiscal proof yet (#542): only the local synthetic answer.
      const cte = input.stream.service === "cte-distribution";
      if (synthetic === null && (cte || (!proofTransport && !siteTransport))) {
        // Whether it was the Freecorps cut is read now, with the variables that refused the
        // transport: `failed` runs later and they may be back by then (#601).
        await ctx.runMutation(internal.captureProcessing.failed, {
          ...claim,
          code: "FISCAL_TRANSPORT_DISABLED",
          cut: cutByVariable(input.stream, "FISCAL_TRANSPORT_DISABLED"),
        });
        return { kind: "definitive", code: "FISCAL_TRANSPORT_DISABLED" };
      }
      // The company's address lost its state since the activation: the query cannot be built.
      if (cte && !input.uf) {
        await ctx.runMutation(internal.captureProcessing.failed, {
          ...claim,
          code: "CAPTURE_COMPANY_UNSUPPORTED",
        });
        return { kind: "definitive", code: "CAPTURE_COMPANY_UNSUPPORTED" };
      }
      // Built even for a synthetic answer: a CNPJ or state the source refuses fails here, as it
      // would before a real send. Only the NF-e request ever reaches the transport.
      const query = {
        cnpj: input.stream.identity,
        environment: input.stream.environment,
        nsu: input.nsu,
        mode: input.mode,
      };
      const request = cte
        ? cteDistributionRequest({ ...query, uf: input.uf ?? "" })
        : distributionRequest(query);
      if (synthetic !== null) raw = new TextEncoder().encode(synthetic);
      else
        try {
          const response = await transportWithCertificate(ctx, claim, {
            ...request,
            allowedOrigins: [new URL(request.url).origin],
            maxBytes: 2 * 1024 * 1024,
          });
          if (response.status !== 200) {
            await recordAuthorityCall(
              ctx,
              claim.operationId,
              "nfe-distribuicao",
              httpResult(response.status),
            );
            return {
              kind: "uncertain",
              code: "SOURCE_HTTP_ERROR",
              notBefore: Date.now() + 3_600_000,
            };
          }
          raw = response.body;
          // The answer itself is counted once read, below: its cStat says whether the SEFAZ
          // served it.
          sent = true;
        } catch (error) {
          if (!(error instanceof RefusedBeforeSend))
            await recordAuthorityCall(
              ctx,
              claim.operationId,
              "nfe-distribuicao",
              transportFailure(error),
            );
          // The vault refused before the request (`RefusedBeforeSend` is thrown only before the
          // A1 is decrypted and the request made): nothing reached the source, so there is
          // nothing to reconcile. `prepare`'s reservation is undone, then the operation waits
          // or pauses with the refusal's code, without becoming uncertain (#421).
          if (error instanceof RefusedBeforeSend) {
            const waitUntil: number | null = await ctx.runMutation(
              internal.captureProcessing.refusedBeforeSend,
              { ...claim, code: error.code, defer: error.defer ?? null, cut: error.cut },
            );
            return waitUntil === null
              ? { kind: "definitive", code: error.code }
              : { kind: "wait", code: error.code, notBefore: waitUntil };
          }
          // Any other error may come after the request left: the result is unknown.
          return {
            kind: "uncertain",
            code: "SOURCE_RESULT_UNCERTAIN",
            notBefore: Date.now() + 3_600_000,
          };
        }
      const rawId = await ctx.storage.store(
        new Blob([Uint8Array.from(raw)], { type: "application/xml" }),
      );
      // Persistence errors escape: the operation watchdog retains the uncertain external effect.
      const saved = await ctx.runMutation(internal.captureProcessing.raw, {
        ...claim,
        rawId,
        rawHash: createHash("sha256").update(raw).digest("hex"),
        nsu: input.nsu,
        mode: input.mode,
      });
      if (!saved) {
        await ctx.storage.delete(rawId);
        return { kind: "uncertain", code: "CAPTURE_CHANGED" };
      }
      batchId = saved;
    }
    let result: ReturnType<typeof parseDistribution>;
    try {
      // A stored batch is read again by its stream's service.
      result =
        input.stream.service === "cte-distribution"
          ? parseCteDistribution(raw, input.stream.environment)
          : parseDistribution(raw, input.stream.environment);
    } catch {
      // An answer we cannot read may be our parser's fault, not the SEFAZ's: not counted.
      await ctx.runMutation(internal.captureProcessing.failed, {
        ...claim,
        code: "SOURCE_RESPONSE_INVALID",
      });
      return { kind: "definitive", code: "SOURCE_RESPONSE_INVALID" };
    }
    if (sent)
      await recordAuthorityCall(
        ctx,
        claim.operationId,
        "nfe-distribuicao",
        distributionResult(result.status),
      );
    if (
      !(await ctx.runMutation(internal.captureProcessing.describe, {
        ...claim,
        batchId,
        status: result.status,
        lastNsu: result.lastNsu,
        maxNsu: result.maxNsu,
        count: result.envelopes.length,
      }))
    )
      return { kind: "uncertain", code: "CAPTURE_CHANGED" };
    // One transaction per slice, not per envelope (#163). A retry resumes at the batch's
    // `saved`: the slices before it find their entries and only delete the repeated files.
    for (let from = 0; from < result.envelopes.length; from += CAPTURE_ENVELOPE_SLICE) {
      const slice = result.envelopes.slice(from, from + CAPTURE_ENVELOPE_SLICE);
      const storageIds = await storeSlice(
        ctx,
        slice.map((envelope) => envelope.xml),
      );
      let saved: { saved: number; stop: "changed" | "conflict" | null };
      try {
        saved = await ctx.runMutation(internal.captureProcessing.envelopes, {
          ...claim,
          batchId,
          from,
          items: slice.map((envelope, index) => ({
            nsu: envelope.nsu,
            schema: envelope.schema,
            sha256: envelope.sha256,
            eventType: envelope.eventType,
            size: envelope.xml.length,
            storageId: storageIds[index]!,
          })),
        });
      } catch (error) {
        // A refusal (`deny`) rolled the whole slice back, so none of its files is attached, and
        // the storage sweep (`importUpload.sweepPage`) only collects the import, content and
        // export types, not `application/xml`. Any other error may come after the commit: the
        // files stay, and the operation watchdog retains the uncertain effect.
        if (error instanceof ConvexError) await deleteFiles(ctx, storageIds);
        throw error;
      }
      if (saved.stop !== null) {
        // `changed`: nothing of the slice was written. `conflict`: the items before `saved` were,
        // with the stream's attention; the rest keep no record.
        await deleteFiles(ctx, storageIds.slice(saved.saved));
        return { kind: "uncertain", code: "CAPTURE_CHANGED" };
      }
    }
    return {
      kind: "success",
      response: JSON.stringify({ status: result.status, count: result.envelopes.length }),
    };
  },
});
