"use node";
import type { NfeAuthority, NfeSignerKeys, NfeSoapRequest } from "@freecorps/fiscal-nfe/issuance";
import type { ActionCtx } from "../_generated/server";
import { withCertificate } from "./certificateRuntime";
import { certificateRequest } from "./certificateTransport";
import { certificateTlsPem } from "./certificateValidation";
import { NFE_AUTHORITY_ROOTS } from "./nfeIssuanceTrust";
import type { Claim } from "./operationCore";

/**
 * What the authorization (#594) and the cancellation and voiding (#595) workers share to talk to
 * the SEFAZ homologation: the company's A1 opened once per attempt from the vault, and one mTLS
 * call cut at the claim's lease, only towards the authority's fixed origin with its pinned root.
 */
export type SefazMaterial = { pfx: Buffer; password: Buffer };
/** One call: the body of an HTTP 200, or `null` (no time left in the lease, or another status). */
export type SefazCall = (request: NfeSoapRequest, ceilingMs: number) => Promise<Uint8Array | null>;

function leafPem(chain: string) {
  const match = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(chain);
  if (!match) throw new Error("CERTIFICATE_UNAVAILABLE");
  return `${match[0]}\n`;
}

/** The A1's key and leaf certificate: the XML signature of an event never carries the chain. */
export function signerKeys(material: SefazMaterial): NfeSignerKeys {
  const tls = certificateTlsPem(material.pfx, material.password);
  try {
    return {
      privateKeyPem: tls.key.toString("utf8"),
      certificatePem: leafPem(tls.cert.toString("utf8")),
    };
  } finally {
    tls.dispose();
  }
}

/**
 * The URL comes from the fixed table and the only allowed origin is the authority's; a request
 * for another origin never leaves (`certificateRequest`). Each call ends before `deadline` (the
 * lease minus a margin): an answer that arrives after it could not be recorded. A thrown error
 * proves nothing about what reached the authority.
 */
export function sefazCaller(
  material: SefazMaterial,
  authority: NfeAuthority,
  deadline: number,
): SefazCall {
  return async (request, ceilingMs) => {
    const timeoutMs = Math.min(ceilingMs, deadline - Date.now());
    if (timeoutMs < 1_000) return null;
    const reply = await certificateRequest(
      {
        url: request.url,
        headers: request.headers,
        body: request.body,
        allowedOrigins: [authority.origin],
        ca: NFE_AUTHORITY_ROOTS[authority.trust],
        timeoutMs,
        maxBytes: 2 * 1024 * 1024,
      },
      material,
    );
    return reply.status === 200 ? reply.body : null;
  };
}

/**
 * Opens the A1 pinned on the claimed operation, if the vault's NF-e policy
 * (`nfeCertificateAllowed`) still allows it, and hands `use` the material and the signer keys.
 * Returns `"CERTIFICATE_UNAVAILABLE"` when the vault refused before anything left, and
 * `"CERTIFICATE_CHANGED"` when the certificate changed during the attempt (what was persisted
 * stays; the next attempt reads it). Any other error is thrown.
 */
export async function withHomologationA1<T>(
  ctx: ActionCtx,
  claim: Claim,
  use: (material: SefazMaterial, keys: NfeSignerKeys) => Promise<T>,
): Promise<T | "CERTIFICATE_UNAVAILABLE" | "CERTIFICATE_CHANGED"> {
  let opened = false;
  try {
    return await withCertificate(ctx, claim, async (material) => {
      opened = true;
      return use(material, signerKeys(material));
    });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (!opened && error.message === "CERTIFICATE_UNAVAILABLE") return "CERTIFICATE_UNAVAILABLE";
    if (error.message === "CERTIFICATE_CHANGED") return "CERTIFICATE_CHANGED";
    throw error;
  }
}
