import { readFileSync } from "node:fs";
import { SignedXml } from "xml-crypto";
import { accessKeyDigit } from "../../packages/fiscal-core/src/accessKey";
import { corpusRoot, fixture } from "./nfe-corpus";

const KEY = "35260911222333000181550010000000691123456787";

/**
 * `invoice-authorized` as note number `n` of the same issuer: new access key, signed again with
 * the synthetic certificate. Distinct notes of one company, for batches and concurrent imports.
 */
export function nfeNumber(n: number) {
  const xml = fixture("invoice-authorized").toString("utf8");
  const base = `${KEY.slice(0, 25)}${String(n).padStart(9, "0")}${KEY.slice(34, 43)}`;
  const key = base + accessKeyDigit(base);
  const nfe = xml
    .match(/<NFe [\s\S]*<\/NFe>/)![0]
    .replace(/<Signature[\s\S]*<\/Signature>/, "")
    .replaceAll(KEY, key)
    .replace("<nNF>69</nNF>", `<nNF>${n}</nNF>`)
    .replace(`<cDV>${KEY.at(-1)}</cDV>`, `<cDV>${key.at(-1)}</cDV>`);
  const ds = "http://www.w3.org/2000/09/xmldsig#",
    c14n = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";
  const signer = new SignedXml({
    privateKey: readFileSync(new URL("synthetic-signing-key.pem", corpusRoot), "utf8"),
    publicCert: readFileSync(new URL("synthetic-certificate.pem", corpusRoot), "utf8"),
    signatureAlgorithm: ds + "rsa-sha1",
    canonicalizationAlgorithm: c14n,
  });
  signer.addReference({
    xpath: "//*[local-name()='infNFe']",
    transforms: [ds + "enveloped-signature", c14n],
    digestAlgorithm: ds + "sha1",
  });
  signer.computeSignature(nfe, {
    location: { reference: "//*[local-name()='NFe']", action: "append" },
  });
  const signed = signer.getSignedXml();
  const digest = /<DigestValue>([^<]+)<\/DigestValue>/.exec(signed)![1]!;
  return Buffer.from(
    xml
      .replace(/<NFe [\s\S]*<\/NFe>/, signed)
      .replaceAll(KEY, key)
      .replace(/<digVal>[^<]+<\/digVal>/, `<digVal>${digest}</digVal>`),
  );
}
