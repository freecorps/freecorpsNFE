"use node";
import { createHash } from "node:crypto";
import { ConvexError, v, type Infer } from "convex/values";
import {
  diagnoseDistribution,
  distributionRequest,
  envelopeAccessKey,
  NfeError,
  parseDistribution,
} from "@freecorps/fiscal-nfe/distribution";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { claimFields, outcome } from "./lib/operationValues";
import { RefusedBeforeSend, transportWithCertificate } from "./lib/certificateRuntime";
import { distributionResult, httpResult, transportFailure } from "./lib/authorityHealth";
import { recordAuthorityCall } from "./lib/authorityRecord";
import { requirePlatformEnvironment } from "./environment";
import { siteCaptureProfile } from "./lib/siteCapture";
import { CAPTURE_HOUR, CAPTURE_STORE_PARALLELISM } from "./lib/captureValues";

const deleteFiles = async (ctx: ActionCtx, storageIds: Id<"_storage">[]) => {
  await Promise.allSettled(storageIds.map((storageId) => ctx.storage.delete(storageId)));
};

/** Stores the envelopes' files in order; if one fails, the ones stored are deleted first. */
async function storeAll(ctx: ActionCtx, files: Uint8Array[]) {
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

/**
 * The `consChNFe` of a key recovery (#548), executor and reconciler alike. A kept answer is read
 * again without a new query: its hash checked, parsed in the key mode and each envelope's key
 * compared with the key asked, so an answer about another NF-e is refused whole and nothing of it
 * becomes a document. Without a kept answer, the query: the transport the stream uses (synthetic
 * locally, the site's in production), the pinned A1 through the vault, and the answer kept before
 * anything reads it. A transport error is uncertain and waits the source's hour; its retry is the
 * reconciliation, which asks the same key again inside the same budget, under the usage already
 * charged.
 */
export const execute = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: async (ctx, args): Promise<Infer<typeof outcome>> => {
    const claim = { operationId: args.operationId, generation: args.generation, fence: args.fence };
    const input = await ctx.runMutation(internal.captureKeyProcessing.prepare, claim);
    if (!input) return { kind: "definitive", code: "CAPTURE_INACTIVE" };
    if (input.known) return { kind: "success", response: JSON.stringify({ known: input.known }) };
    // Nothing was charged: `prepare` stops before the plan and the budget.
    if (!input.transport) return { kind: "definitive", code: "FISCAL_TRANSPORT_DISABLED" };
    if (input.waitUntil > Date.now())
      return { kind: "wait", code: "SOURCE_COOLDOWN", notBefore: input.waitUntil };
    const fail = async (code: string) => {
      await ctx.runMutation(internal.captureKeyProcessing.failed, { ...claim, code });
      return { kind: "definitive", code } as const;
    };
    let batchId: Id<"captureBatches">, raw: Uint8Array;
    // Whether this attempt asked the SEFAZ: a stored batch or a synthetic answer did not.
    let sent = false;
    if (input.batch) {
      const blob = await ctx.storage.get(input.batch.rawId);
      if (!blob) return fail("BATCH_UNAVAILABLE");
      raw = new Uint8Array(await blob.arrayBuffer());
      if (createHash("sha256").update(raw).digest("hex") !== input.batch.rawHash)
        return fail("BATCH_HASH_MISMATCH");
      batchId = input.batch._id;
    } else {
      const platform = requirePlatformEnvironment();
      const synthetic: string | null =
        platform.local && platform.fiscalEnv === "disabled"
          ? await ctx.runMutation(internal.testing.captureProof.next, { streamId: input.streamId })
          : null;
      // Only the site's production; the #50 proof never sends a key query (`prepare`).
      const siteTransport = siteCaptureProfile() && input.environment === "production";
      if (synthetic === null && !siteTransport) return fail("FISCAL_TRANSPORT_DISABLED");
      const request = distributionRequest({
        cnpj: input.identity,
        environment: input.environment,
        mode: "consChNFe",
        accessKey: input.accessKey,
      });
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
              notBefore: Date.now() + CAPTURE_HOUR,
            };
          }
          raw = response.body;
          // Counted once read, below: the cStat says whether the SEFAZ served it.
          sent = true;
        } catch (error) {
          if (!(error instanceof RefusedBeforeSend))
            await recordAuthorityCall(
              ctx,
              claim.operationId,
              "nfe-distribuicao",
              transportFailure(error),
            );
          if (error instanceof RefusedBeforeSend) {
            const waitUntil: number | null = await ctx.runMutation(
              internal.captureKeyProcessing.refusedBeforeSend,
              { ...claim, code: error.code, defer: error.defer ?? null },
            );
            return waitUntil === null
              ? { kind: "definitive", code: error.code }
              : { kind: "wait", code: error.code, notBefore: waitUntil };
          }
          return {
            kind: "uncertain",
            code: "SOURCE_RESULT_UNCERTAIN",
            notBefore: Date.now() + CAPTURE_HOUR,
          };
        }
      const rawId = await ctx.storage.store(
        new Blob([Uint8Array.from(raw)], { type: "application/xml" }),
      );
      const saved = await ctx.runMutation(internal.captureKeyProcessing.raw, {
        ...claim,
        rawId,
        rawHash: createHash("sha256").update(raw).digest("hex"),
      });
      if (!saved) {
        await ctx.storage.delete(rawId);
        return { kind: "uncertain", code: "CAPTURE_CHANGED" };
      }
      batchId = saved;
    }
    let result: ReturnType<typeof parseDistribution>;
    try {
      result = parseDistribution(raw, input.environment, "consChNFe");
    } catch {
      // An answer we cannot read may be our parser's fault, not the SEFAZ's: not counted.
      return fail("SOURCE_RESPONSE_INVALID");
    }
    if (sent)
      await recordAuthorityCall(
        ctx,
        claim.operationId,
        "nfe-distribuicao",
        distributionResult(result.status),
      );
    // The connector does not check the key of a key answer's envelopes: every one must be about
    // the NF-e asked, or none is kept (#548).
    if (result.envelopes.some((envelope) => envelopeAccessKey(envelope.xml) !== input.accessKey))
      return fail("SOURCE_KEY_MISMATCH");
    if (
      !(await ctx.runMutation(internal.captureKeyProcessing.describe, {
        ...claim,
        batchId,
        status: result.status,
        count: result.envelopes.length,
      }))
    )
      return { kind: "uncertain", code: "CAPTURE_CHANGED" };
    let reused = 0;
    if (result.envelopes.length) {
      const storageIds = await storeAll(
        ctx,
        result.envelopes.map((envelope) => envelope.xml),
      );
      try {
        ({ reused } = await ctx.runMutation(internal.captureKeyProcessing.received, {
          ...claim,
          batchId,
          items: result.envelopes.map((envelope, index) => ({
            nsu: envelope.nsu,
            schema: envelope.schema,
            sha256: envelope.sha256,
            size: envelope.xml.length,
            storageId: storageIds[index]!,
          })),
        }));
      } catch (error) {
        // A refusal rolled the transaction back, so no file is attached; any other error may come
        // after the commit, and the files stay for the retry, which finds the batch saved.
        if (error instanceof ConvexError) await deleteFiles(ctx, storageIds);
        throw error;
      }
    }
    const count = (prefix: string) =>
      result.envelopes.filter((envelope) => envelope.schema.startsWith(prefix)).length;
    return {
      kind: "success",
      response: JSON.stringify({
        documents: count("procNFe"),
        summaries: count("resNFe"),
        events: result.envelopes.length - count("procNFe") - count("resNFe"),
        reused,
      }),
    };
  },
});

/**
 * What an operation's kept answer says and why it failed to parse (`SOURCE_RESPONSE_INVALID`):
 * a key recovery's or a stream query's, for an operator with the deploy key:
 * `bunx convex run captureKeyWorker:diagnose '{"operationId":"…"}'`. It sends no query and
 * changes nothing. The result carries the batch mode, the answer's header fields, the class of
 * its `xMotivo`, its shape and the parser's and the XSD's reasons (`diagnoseDistribution`), never
 * an envelope's content nor the `xMotivo` text.
 */
export const diagnose = internalAction({
  args: { operationId: v.id("operations") },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { operationId }): Promise<string | null> => {
    const kept = await ctx.runQuery(internal.captureKeyProcessing.keptAnswer, { operationId });
    if (!kept) return null;
    const blob = await ctx.storage.get(kept.rawId);
    if (!blob) return JSON.stringify({ file: "missing" });
    const raw = new Uint8Array(await blob.arrayBuffer());
    let parser: { code: string; field: string | null } | null = null;
    try {
      parseDistribution(raw, kept.environment, kept.mode);
    } catch (error) {
      parser =
        error instanceof NfeError
          ? { code: error.code, field: error.field }
          : {
              // A message may quote the answer: it leaves only when it is a code, as the schema
              // check throws (`DISTRIBUTION_SCHEMA_INVALID`); otherwise only the error's class.
              code:
                error instanceof Error
                  ? /^[A-Z][A-Z0-9_]{0,79}$/.test(error.message)
                    ? error.message
                    : error.name
                  : "UNKNOWN",
              field: null,
            };
    }
    return JSON.stringify({
      mode: kept.mode,
      hashMatches: createHash("sha256").update(raw).digest("hex") === kept.rawHash,
      parser,
      ...diagnoseDistribution(raw),
    });
  },
});
