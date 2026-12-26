"use node";
import { sha256HexSync } from "./lib/sha256Node";
import { v, type Infer } from "convex/values";
import { distributionPath, readDistribution } from "@freecorps/fiscal-nfse";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { claimFields, outcome } from "./lib/operationValues";
import { RefusedBeforeSend, transportWithCertificate } from "./lib/certificateRuntime";
import { requirePlatformEnvironment } from "./environment";
import { nfseSiteCaptureProfile } from "./lib/siteCapture";
import { cutByVariable } from "./lib/captureAttention";
import { persistEnvelopes } from "./lib/captureFiles";
import { ADN_DOCUMENTS, ADN_EMPTY, ADN_RETRY_MS } from "./lib/captureValues";

const ADN_ORIGIN = "https://adn.nfse.gov.br";
/** Records of a full page: the ADN has more when it answers this many (#16). */
const PAGE = 50;
/** Expanded XML taken from one page, within `CAPTURE_RESERVED_BYTES` with the answer's 2 MiB. */
const MAX_EXPANDED = 16 * 1024 * 1024;

/**
 * One page of the ADN distribution for a company's NFS-e stream (ADR 0018, §4). The query asks
 * for the checkpoint, since the route is exclusive, and reading does not consume the queue: an
 * uncertain query is reconciled by asking for the same page. An answer that is not about the
 * queue (401, 403, 429, 5xx) is not stored and postpones the query; any other is stored before it
 * is read, and one that cannot be read stops the stream without moving it.
 */
export const execute = internalAction({
  args: { ...claimFields, request: v.string() },
  returns: outcome,
  handler: async (ctx, args): Promise<Infer<typeof outcome>> => {
    const claim = { operationId: args.operationId, generation: args.generation, fence: args.fence };
    const input = await ctx.runMutation(internal.captureProcessing.prepare, claim);
    if (!input) return { kind: "definitive", code: "CAPTURE_INACTIVE" };
    const fail = async (code: string, options: { cut?: boolean; discard?: boolean } = {}) => {
      await ctx.runMutation(internal.captureProcessing.failed, { ...claim, code, ...options });
      return { kind: "definitive" as const, code };
    };
    // Decided by `prepare`, never by a new reading of the variables: nothing was reserved.
    if (!input.transport) return fail("FISCAL_TRANSPORT_DISABLED");
    if (input.waitUntil > Date.now())
      return { kind: "wait", code: "SOURCE_COOLDOWN", notBefore: input.waitUntil };
    let batchId: Id<"captureBatches">, raw: Uint8Array, httpStatus: number;
    if (input.batch) {
      const blob = await ctx.storage.get(input.batch.rawId);
      if (!blob) return fail("BATCH_UNAVAILABLE", { discard: true });
      raw = new Uint8Array(await blob.arrayBuffer());
      if (sha256HexSync(raw) !== input.batch.rawHash)
        return fail("BATCH_HASH_MISMATCH", { discard: true });
      batchId = input.batch._id;
      httpStatus = input.batch.httpStatus ?? 200;
    } else {
      // Read now, not at the start: Node can replace `process.env` between invocations.
      const platform = requirePlatformEnvironment();
      const synthetic: string | null =
        platform.local && platform.fiscalEnv === "disabled"
          ? await ctx.runMutation(internal.testing.captureProof.next, {
              streamId: input.stream._id,
            })
          : null;
      const site = nfseSiteCaptureProfile() && input.stream.environment === "production";
      if (synthetic === null && !site)
        return fail("FISCAL_TRANSPORT_DISABLED", {
          cut: cutByVariable(input.stream, "FISCAL_TRANSPORT_DISABLED"),
        });
      // Built even for a synthetic answer: what the ADN could not be asked fails here too.
      const url = ADN_ORIGIN + distributionPath(Number(input.nsu), { cnpj: input.stream.identity });
      let retryAfter: string | null = null;
      if (synthetic !== null) {
        const answer = JSON.parse(synthetic) as {
          status: number;
          body: string;
          retryAfter?: string;
        };
        httpStatus = answer.status;
        raw = new TextEncoder().encode(answer.body);
        retryAfter = answer.retryAfter ?? null;
      } else
        try {
          const response = await transportWithCertificate(ctx, claim, {
            url,
            headers: { Accept: "application/json" },
            allowedOrigins: [ADN_ORIGIN],
            maxBytes: 2 * 1024 * 1024,
          });
          httpStatus = response.status;
          raw = response.body;
          retryAfter = response.retryAfter ?? null;
        } catch (error) {
          // Thrown only before the A1 is decrypted and the request made (#421).
          if (error instanceof RefusedBeforeSend) {
            const waitUntil: number | null = await ctx.runMutation(
              internal.captureProcessing.refusedBeforeSend,
              { ...claim, code: error.code, defer: error.defer ?? null, cut: error.cut },
            );
            return waitUntil === null
              ? { kind: "definitive", code: error.code }
              : { kind: "wait", code: error.code, notBefore: waitUntil };
          }
          return {
            kind: "uncertain",
            code: "SOURCE_RESULT_UNCERTAIN",
            notBefore: Date.now() + ADN_RETRY_MS,
          };
        }
      const answer = readDistribution({ status: httpStatus, body: textOf(raw) });
      if (answer.kind === "transient") {
        const until: number | null = await ctx.runMutation(
          internal.nfseCaptureProcessing.postponed,
          { ...claim, code: answer.code, retryAfter },
        );
        return until === null
          ? { kind: "definitive", code: answer.code }
          : { kind: "wait", code: answer.code, notBefore: until };
      }
      const rawId = await ctx.storage.store(
        new Blob([Uint8Array.from(raw)], { type: "application/json" }),
      );
      // Persistence errors escape: the operation watchdog retains the uncertain query.
      const saved = await ctx.runMutation(internal.captureProcessing.raw, {
        ...claim,
        rawId,
        rawHash: sha256HexSync(raw),
        nsu: input.nsu,
        mode: input.mode,
        httpStatus,
      });
      if (!saved) {
        await ctx.storage.delete(rawId);
        return { kind: "uncertain", code: "CAPTURE_CHANGED" };
      }
      batchId = saved;
    }
    const answer = readDistribution({ status: httpStatus, body: textOf(raw) });
    if (answer.kind !== "documents" && answer.kind !== "empty")
      return fail("SOURCE_RESPONSE_INVALID", { discard: true });
    const page = answer.kind === "documents" ? pageOf(answer.documents) : EMPTY;
    const status = answer.kind === "documents" ? ADN_DOCUMENTS : ADN_EMPTY;
    const described = await ctx.runMutation(internal.captureProcessing.describe, {
      ...claim,
      batchId,
      status,
      lastNsu: page.envelopes.at(-1)?.nsu ?? null,
      // The ADN does not say where its queue ends.
      maxNsu: null,
      count: page.envelopes.length,
    });
    if (!described || !(await persistEnvelopes(ctx, claim, batchId, page.envelopes)))
      return { kind: "uncertain", code: "CAPTURE_CHANGED" };
    return {
      kind: "success",
      response: JSON.stringify({
        status,
        count: page.envelopes.length,
        full: page.full,
        ...(page.unreadable ? { stop: "ADN_XML_UNREADABLE" } : {}),
      }),
    };
  },
});

const textOf = (raw: Uint8Array) => new TextDecoder().decode(raw);
type Page = {
  envelopes: {
    nsu: string;
    schema: string;
    sha256: string;
    eventType: null;
    xml: Uint8Array;
  }[];
  /** There is more to ask for right away. */
  full: boolean;
  /** A record came without a legible XML: only what precedes it is taken. */
  unreadable: boolean;
};
const EMPTY: Page = { envelopes: [], full: false, unreadable: false };
/** The records of a page in the queue's order, up to the first without a legible XML. */
function pageOf(
  documents: readonly { nsu: number; documentType: string | null; xml: string | null }[],
): Page {
  const envelopes: Page["envelopes"] = [];
  let expanded = 0;
  const ordered = [...documents].sort((a, b) => a.nsu - b.nsu);
  for (const document of ordered) {
    if (envelopes.length === PAGE) break;
    if (document.xml === null) return { envelopes, full: false, unreadable: true };
    const xml = new TextEncoder().encode(document.xml);
    expanded += xml.length;
    if (expanded > MAX_EXPANDED && envelopes.length > 0) break;
    envelopes.push({
      nsu: String(document.nsu).padStart(15, "0"),
      schema: document.documentType ?? "NFSE",
      sha256: sha256HexSync(xml),
      // `tpEvento` is the NF-e's; the event's own type is read from its XML.
      eventType: null,
      xml,
    });
  }
  return {
    envelopes,
    full: ordered.length >= PAGE || envelopes.length < ordered.length,
    unreadable: false,
  };
}
