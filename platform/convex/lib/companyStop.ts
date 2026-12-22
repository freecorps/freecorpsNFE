import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { withdrawCapture } from "../captureRelease";
import { withdrawIssuance } from "../issuanceFiscal";
import { withdrawNfseCapture } from "../nfseCaptureRelease";
import { stopCompanyCaptures } from "./captureStop";

const REASON = "Empresa arquivada no painel";

/**
 * What archiving a company turns off (#1040), in the caller's transaction and after its access
 * check: the three fiscal releases, then every capture still running. The releases go by what is
 * recorded, not by what holds now: under a general cut they read as withdrawn, and leaving them
 * recorded would turn the archived company on when the cut ends. Repeating changes nothing.
 *
 * The releases come first, so the production capture stops by its own withdrawal and its
 * integration still gets `connection.release_withdrawn`.
 */
export async function stopCompany(
  ctx: MutationCtx,
  company: Doc<"companies">,
  membershipId: Id<"memberships">,
) {
  const by = { membershipId, reason: REASON };
  /** The version each withdrawal recorded; null where nothing was released. */
  const capture = await withdrawCapture(ctx, company, by);
  const nfseCapture = await withdrawNfseCapture(ctx, company, by);
  const issuance = await withdrawIssuance(ctx, company, by);
  const streams = await stopCompanyCaptures(ctx, company, `member:${membershipId}`);
  return { capture, nfseCapture, issuance, streams };
}
