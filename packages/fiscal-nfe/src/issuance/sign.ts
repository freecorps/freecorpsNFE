/**
 * Assinatura XMLDSig enveloped do `infNFe`, com o perfil que `verifyNfeSignature` aceita
 * (C14N, RSA-SHA1, SHA-1, uma Reference para `#NFe<chave>`) e o `Signature` como último filho de
 * `NFe`. O mesmo perfil `rsa-sha1` do assinador da DPS em `packages/fiscal-nfse/src/signer.ts`;
 * a cópia fica aqui porque aquele confere o namespace e a raiz da NFS-e.
 *
 * O pacote não abre PFX: recebe chave e certificado PEM já carregados pelo cofre. Nenhuma
 * mensagem de erro inclui material de chave.
 */
import { SignedXml } from "xml-crypto";
import { DS_NS, fail } from "../xml.js";

const C14N = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";

export interface NfeSignerKeys {
  privateKeyPem: string;
  certificatePem: string;
}

/** Assina o `NFe` montado por `buildNfe`. Recusa XML com outra forma antes de tocar na chave. */
export function signNfe(xml: string, accessKey: string, keys: NfeSignerKeys): string {
  const prefix = `<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe${accessKey}" versao="4.00">`;
  if (
    typeof xml !== "string" ||
    !xml.startsWith(prefix) ||
    !xml.endsWith("</infNFe></NFe>") ||
    xml.indexOf("<infNFe", 1) !== xml.lastIndexOf("<infNFe") ||
    xml.includes("<Signature")
  )
    fail("NFE_ISSUE_SIGNATURE_TARGET_INVALID");
  // Caminho absoluto: o único infNFe, filho da raiz NFe (namespace padrão, daí local-name).
  const xpath = "/*[local-name(.)='NFe']/*[local-name(.)='infNFe']";
  try {
    const signer = new SignedXml({
      privateKey: keys.privateKeyPem,
      publicCert: keys.certificatePem, // vira KeyInfo/X509Data/X509Certificate
      signatureAlgorithm: DS_NS + "rsa-sha1",
      canonicalizationAlgorithm: C14N,
    });
    signer.addReference({
      xpath,
      transforms: [DS_NS + "enveloped-signature", C14N],
      digestAlgorithm: DS_NS + "sha1",
      uri: "NFe" + accessKey, // renderizado como URI="#NFe<chave>"
    });
    signer.computeSignature(xml, { location: { reference: xpath, action: "after" } });
    return signer.getSignedXml();
  } catch {
    // A mensagem original pode citar a chave; não a propague.
    return fail("NFE_ISSUE_SIGNATURE_FAILED");
  }
}
