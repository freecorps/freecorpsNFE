"use node";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import type { NfeSignerKeys } from "@freecorps/fiscal-nfe/issuance";
import forge from "node-forge";

/** Only for `"use node"` actions of the simulated NF-e sandbox (`nfeIssuanceWorker`, `nfeEventWorker`). */
let syntheticKeys: NfeSignerKeys | null = null;
/**
 * Self-signed key of the sandbox, generated once per process: the simulated NFe carries a real
 * XMLDSig (so the import's signature check runs on it) but no company certificate, and so no
 * fiscal value. It never signs anything outside the simulated transport.
 */
export function syntheticSigner(): NfeSignerKeys {
  if (syntheticKeys) return syntheticKeys;
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateKeyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
  cert.serialNumber = `01${randomBytes(12).toString("hex")}`;
  cert.validity.notBefore = new Date(Date.UTC(2026, 0, 1));
  cert.validity.notAfter = new Date(Date.UTC(2036, 0, 1));
  const subject = [{ name: "commonName", value: "freecorpsNFE sandbox, sem validade fiscal" }];
  cert.setSubject(subject);
  cert.setIssuer(subject);
  cert.setExtensions([
    { name: "basicConstraints", cA: false },
    { name: "keyUsage", digitalSignature: true },
  ]);
  cert.sign(forge.pki.privateKeyFromPem(privateKeyPem), forge.md.sha256.create());
  syntheticKeys = { privateKeyPem, certificatePem: forge.pki.certificateToPem(cert) };
  return syntheticKeys;
}
