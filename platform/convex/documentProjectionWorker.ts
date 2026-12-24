"use node";
import { sha256HexSync } from "./lib/sha256Node";
import { v } from "convex/values";
import {
  deriveFiscalSituation,
  fiscalEvidenceIdentity,
  processNfe,
  replacedInterpretations,
  type ProcessedNfe,
} from "@freecorps/fiscal-nfe";
import {
  cteEvidenceIdentity,
  deriveCteSituation,
  processCte,
  type ProcessedCte,
} from "@freecorps/fiscal-nfe/cte";
import {
  deriveNfseSituation,
  nfseEvidence,
  nfseEvidenceIdentity,
  type NfseEvidence,
} from "@freecorps/fiscal-nfse";
import type { DocumentModel } from "@freecorps/contracts";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { evidenceSnapshot, versionContent } from "./documentContentNode";
import { bucketUnavailable } from "./lib/coldObjects";
import { originalSourceOf, readOriginal } from "./lib/documentOriginalRead";

/** Counts distinct interpretations, never reimport/reprocess history rows. */
export const MAX_FISCAL_VERSIONS = 256;
function compact(value: ProcessedNfe): ProcessedNfe {
  return {
    ...value,
    normalized: null,
    parsing: value.parsing
      ? {
          ...value.parsing,
          document:
            value.parsing.document.kind === "invoice"
              ? { ...value.parsing.document, products: [], totals: [] }
              : value.parsing.document,
        }
      : null,
  };
}
type Evidence = ProcessedNfe | ProcessedCte | NfseEvidence;
/** CT-e 57 and CT-e OS 67 (#560) have their own parser and situation rule (`cte-status/1`). */
const isCte = (model: DocumentModel) => model === "57" || model === "67";
/**
 * The national NFS-e (ADR 0018) too (`nfse-status/1`); only it reaches here as `nfse`, since the
 * ABRASF NFS-e has no projection (`documentProjection.projectsSituation`).
 */
const isNfse = (model: DocumentModel) => model === "nfse";
/** The interpretation of an original by the current code, with its snapshot and fingerprint. */
function interpret(
  model: DocumentModel,
  bytes: Uint8Array,
  options: {
    source: Doc<"documentArtifacts">["source"];
    evaluatedAt: string;
    originalSha256: string;
  },
) {
  if (isNfse(model)) {
    const processed = nfseEvidence(bytes, options.originalSha256);
    return {
      processed,
      snapshot: JSON.stringify(processed),
      fingerprint: sha256HexSync(nfseEvidenceIdentity(processed)),
    };
  }
  if (isCte(model)) {
    const processed = processCte(bytes, options);
    return {
      processed,
      snapshot: JSON.stringify({ ...processed, normalized: null }),
      fingerprint: sha256HexSync(cteEvidenceIdentity(processed)),
    };
  }
  const processed = processNfe(bytes, options);
  return {
    processed,
    snapshot: JSON.stringify(compact(processed)),
    fingerprint: sha256HexSync(fiscalEvidenceIdentity(processed)),
  };
}
async function original(
  ctx: ActionCtx,
  artifact: Doc<"documentArtifacts"> | undefined,
  version: Doc<"documentVersions">,
  model: DocumentModel,
) {
  // Hot or cold (ADR 0010, decision 8): a cold object is checked by `readOriginal`.
  const source = artifact ? originalSourceOf(artifact) : null;
  const bytes = source ? await readOriginal(ctx.storage, source) : null;
  if (!artifact || !bytes) throw new Error("ORIGINAL_UNAVAILABLE");
  if (sha256HexSync(bytes) !== artifact.sha256) throw new Error("ORIGINAL_HASH_MISMATCH");
  // The NFS-e reading evaluates no signature, so it has no evaluation date to keep.
  const evaluatedAt = isNfse(model)
    ? ""
    : (
        JSON.parse((await versionContent(ctx.storage, version)).result) as {
          signature: { evaluatedAt: string };
        }
      ).signature.evaluatedAt;
  return interpret(model, bytes, {
    source: artifact.source,
    evaluatedAt,
    originalSha256: artifact.sha256,
  });
}
const identity = { documentId: v.id("fiscalDocuments"), generation: v.number() };
/**
 * Both steps end `unavailable` on what they cannot read, except when a cold read is `UNAVAILABLE`
 * (`bucketUnavailable`): that error ends the job as failed, and `documentProjection.recover`
 * starts over once.
 */
export const rebuild = internalAction({
  args: { ...identity, originals: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const target = { documentId: args.documentId, generation: args.generation };
    const variants = new Map<string, Map<string, Evidence>>();
    let model: DocumentModel = "55";
    // One stored version per original, to reread its bytes when interpretations differ.
    const sources = new Map<
      string,
      { version: Doc<"documentVersions">; artifact: Doc<"documentArtifacts"> | undefined }
    >();
    let count = 0,
      cursor: string | null = null;
    const add = (snapshot: string, fingerprint: string) => {
      const evidence = JSON.parse(snapshot) as Evidence;
      const id = evidence.metadata!.originalSha256;
      const group = variants.get(id) ?? new Map<string, Evidence>();
      if (!group.has(fingerprint)) count++;
      group.set(fingerprint, evidence);
      variants.set(id, group);
    };
    try {
      while (true) {
        const batch: {
          rows: Doc<"documentFiscalEvidence">[];
          model: DocumentModel;
          verifyOriginals: boolean;
          versions: Doc<"documentVersions">[];
          artifacts: Doc<"documentArtifacts">[];
          cursor: string;
          done: boolean;
        } | null = await ctx.runQuery(internal.documentProjection.evidencePage, {
          ...target,
          paginationOpts: {
            cursor,
            numItems: Math.min(10, MAX_FISCAL_VERSIONS + 1 - count),
            maximumRowsRead: 10,
            maximumBytesRead: 1_500_000,
          },
        });
        if (!batch) return null;
        model = batch.model;
        for (const row of batch.rows) {
          const version = batch.versions.find((v) => v._id === row.versionId);
          add(await evidenceSnapshot(ctx.storage, row, version), row.fingerprint);
          if (version && !sources.has(row.originalSha256))
            sources.set(row.originalSha256, {
              version,
              artifact: batch.artifacts.find((a) => a._id === version.artifactId),
            });
          if ((args.originals || batch.verifyOriginals) && count <= MAX_FISCAL_VERSIONS) {
            const current = await original(
              ctx,
              batch.artifacts.find((a) => a._id === version!.artifactId),
              version!,
              model,
            );
            add(current.snapshot, current.fingerprint);
          }
          if (count > MAX_FISCAL_VERSIONS) {
            await ctx.runMutation(internal.documentProjection.finish, {
              ...target,
              state: "limit-exceeded",
              situation: null,
            });
            return null;
          }
        }
        if (batch.done) break;
        cursor = batch.cursor;
      }
      // nfe-status/2 (#395): the interpretation of the current code, from the preserved bytes,
      // replaces a variant that an older schema catalog refused only at the XSD step. Compact
      // snapshots lack items and totals, so the full current interpretation does the comparison;
      // both rows stay in documentFiscalEvidence and in the version history.
      // The CT-e has one pinned catalog, and the NFS-e reading checks no schema: none of their
      // interpretations replaces another.
      for (const [id, group] of isCte(model) || isNfse(model) ? [] : variants) {
        const source = group.size > 1 ? sources.get(id) : undefined;
        if (!source) continue;
        const current = await original(ctx, source.artifact, source.version, model).catch(
          (error: unknown) => {
            if (bucketUnavailable(error)) throw error;
            return null;
          },
        );
        if (!current || !group.has(current.fingerprint)) continue;
        const others = [...group].map(([fingerprint, evidence]) => ({
          fingerprint,
          evidence: evidence as ProcessedNfe,
        }));
        for (const fingerprint of replacedInterpretations(
          current.processed as ProcessedNfe,
          others,
          sha256HexSync,
        ))
          group.delete(fingerprint);
      }
      // Full fingerprints retain disagreements in fields omitted from compact snapshots.
      const disagreements = [...variants]
        .filter(([, group]) => group.size > 1)
        .map(([id]) => `PROCESSING_DISAGREEMENT:${id}`);
      const single = [...variants.values()]
        .filter((group) => group.size === 1)
        .map((group) => group.values().next().value!);
      const situation = isNfse(model)
        ? deriveNfseSituation(single as NfseEvidence[])
        : isCte(model)
          ? deriveCteSituation(single as ProcessedCte[])
          : deriveFiscalSituation(single as ProcessedNfe[]);
      situation.conflicts = [...new Set([...situation.conflicts, ...disagreements])].sort();
      if (situation.conflicts.length) situation.reportedStatus = "conflict";
      await ctx.runMutation(internal.documentProjection.finish, {
        ...target,
        state: "ready",
        situation,
      });
    } catch (error) {
      if (bucketUnavailable(error)) throw error;
      await ctx.runMutation(internal.documentProjection.finish, {
        ...target,
        state: "unavailable",
        situation: null,
      });
    }
    return null;
  },
});
/** One bounded history page per job; upgrades never rewrite original processing output. */
export const backfill = internalAction({
  args: { ...identity, cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const target = { documentId: args.documentId, generation: args.generation };
    try {
      const batch = await ctx.runQuery(internal.documentProjection.page, {
        ...target,
        paginationOpts: {
          cursor: args.cursor,
          numItems: 10,
          maximumRowsRead: 10,
          maximumBytesRead: 1_500_000,
        },
      });
      if (!batch) return null;
      for (const version of batch.versions) {
        const { fiscalEvidence } = await versionContent(ctx.storage, version);
        const evidence =
          fiscalEvidence && version.fiscalFingerprint
            ? { snapshot: fiscalEvidence, fingerprint: version.fiscalFingerprint }
            : await original(
                ctx,
                batch.artifacts.find((a) => a._id === version.artifactId),
                version,
                batch.model,
              );
        await ctx.runMutation(internal.documentProjection.record, {
          versionId: version._id,
          snapshot: evidence.snapshot,
          fingerprint: evidence.fingerprint,
        });
      }
      await ctx.runMutation(internal.documentProjection.backfilled, {
        ...target,
        ...(batch.done ? {} : { cursor: batch.cursor }),
      });
    } catch (error) {
      if (bucketUnavailable(error)) throw error;
      await ctx.runMutation(internal.documentProjection.finish, {
        ...target,
        state: "unavailable",
        situation: null,
      });
    }
    return null;
  },
});
