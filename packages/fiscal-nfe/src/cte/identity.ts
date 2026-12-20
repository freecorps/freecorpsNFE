import {
  accessKeyDigit,
  accessKeyStates,
  normalizeCnpj,
  validCpf,
  type CheckResult,
} from "@freecorps/fiscal-core";
import { child, dom, DS_NS, required, text } from "../xml.js";
import type { Party } from "../types.js";
import { CTE_NS } from "./parser.js";
import type { ParsedCte } from "./types.js";

/** Events only the CT-e issuer registers; 610110 and 610111 are the taker's. */
const ISSUER_EVENTS = new Set(["110111", "110110"]);
/**
 * `tpEmis` of the pinned XSD: in `TCTe` 1 normal, 2 offline contingency, 3 NFF, 4 EPEC, 7 SVC-RS
 * and 8 SVC-SP; `TCTeOS` keeps 1, 2, 7 and 8. FS-DA (5) left the 4.00 layout.
 */
const EMISSIONS: Record<string, RegExp> = { "57": /^[123478]$/, "67": /^[1278]$/ };
function validParty(party: Party): boolean {
  return party.kind === "CNPJ"
    ? normalizeCnpj(party.document) === party.document
    : validCpf(party.document);
}
/**
 * The CT-e key has the NF-e layout (cUF, AAMM, CNPJ or CPF, model, series, number, tpEmis, cCT,
 * DV), with model 57 or 67 and its own emission codes; `validateAccessKey` stays the NF-e one.
 */
function keyProblem(key: string, model: string): string | null {
  if (!/^[0-9]{6}[A-Z0-9]{12}[0-9]{26}$/.test(key)) return "CTE_KEY_FORMAT_INVALID";
  if (key[43] !== accessKeyDigit(key.slice(0, 43))) return "CTE_KEY_CHECK_DIGIT_INVALID";
  if (key.slice(20, 22) !== model) return "CTE_KEY_MODEL_MISMATCH";
  if (
    !accessKeyStates[key.slice(0, 2)] ||
    !/^(0[1-9]|1[0-2])$/.test(key.slice(4, 6)) ||
    key.slice(25, 34) === "000000000" ||
    !EMISSIONS[model]!.test(key[34]!)
  )
    return "CTE_KEY_COMPONENT_INVALID";
  // The 14 positions carry a CNPJ, or a CPF after three zeros, as in `validateAccessKey`.
  const issuer = key.slice(6, 20);
  if (normalizeCnpj(issuer) === null && !(issuer.startsWith("000") && validCpf(issuer.slice(3))))
    return "CTE_KEY_COMPONENT_INVALID";
  return null;
}
/** The 14 key positions of a participant: the CNPJ, or the CPF after three zeros. */
const issuerOfKey = (party: Party) => party.document.padStart(14, "0");

export function validateCteIdentity(xml: string, parsed: ParsedCte): CheckResult {
  const invalid = (code: string): CheckResult => ({ status: "failed", code });
  try {
    const doc = parsed.document,
      key = doc.key;
    const problem = keyProblem(key, doc.model);
    if (problem) return invalid(problem);
    const root = dom(xml).documentElement;
    if (doc.kind === "transport") {
      if (key.slice(2, 6) !== doc.issuedAt.slice(2, 4) + doc.issuedAt.slice(5, 7))
        return invalid("CTE_KEY_ISSUED_AT_MISMATCH");
      if (!validParty(doc.issuer)) return invalid("CTE_PARTICIPANT_INVALID");
      const container =
        root.localName === "CTe" || root.localName === "CTeOS"
          ? root
          : required(root, doc.model === "67" ? "CTeOS" : "CTe", CTE_NS);
      const ide = required(required(container, "infCte", CTE_NS), "ide", CTE_NS);
      const base =
        text(ide, "cUF", CTE_NS) +
        key.slice(2, 6) +
        issuerOfKey(doc.issuer) +
        doc.model +
        doc.series.padStart(3, "0") +
        doc.number.padStart(9, "0") +
        text(ide, "tpEmis", CTE_NS) +
        text(ide, "cCT", CTE_NS);
      if (base + text(ide, "cDV", CTE_NS) !== key) return invalid("CTE_KEY_FIELDS_MISMATCH");
      const protocol = doc.protocol;
      if (protocol && (protocol.key !== key || protocol.environment !== doc.environment))
        return invalid("CTE_PROTOCOL_MISMATCH");
      if (
        protocol &&
        ["100", "150"].includes(protocol.status) &&
        (!protocol.number || !protocol.digest)
      )
        return invalid("CTE_PROTOCOL_INCOMPLETE");
      if (protocol?.digest) {
        const digest = Array.from(container.getElementsByTagNameNS(DS_NS, "DigestValue"));
        if (
          digest.length !== 1 ||
          (digest[0]!.textContent ?? "").replace(/\s/g, "") !== protocol.digest.replace(/\s/g, "")
        )
          return invalid("CTE_PROTOCOL_DIGEST_MISMATCH");
      }
    } else {
      if (!validParty(doc.author)) return invalid("CTE_PARTICIPANT_INVALID");
      const receipt = doc.receipt;
      if (
        ISSUER_EVENTS.has(doc.type) &&
        (receipt === null || ["135", "136"].includes(receipt.status)) &&
        issuerOfKey(doc.author) !== key.slice(6, 20)
      )
        return invalid("CTE_EVENT_AUTHOR_NOT_ISSUER");
      const envelope = child(root, "eventoCTe", true, CTE_NS) ?? root;
      if (
        required(envelope, "infEvento", CTE_NS).getAttribute("Id") !==
        "ID" + doc.type + key + doc.sequence.padStart(3, "0")
      )
        return invalid("CTE_EVENT_ID_MISMATCH");
      // A rejection receipt may omit the event fields; a registration (135, 136) carries all of
      // them, and each one must be this event's.
      if (
        receipt &&
        ["135", "136"].includes(receipt.status) &&
        (!receipt.key ||
          !receipt.type ||
          !receipt.sequence ||
          !receipt.number ||
          !receipt.registeredAt)
      )
        return invalid("CTE_EVENT_RECEIPT_INCOMPLETE");
      if (
        receipt &&
        ((receipt.key !== null && receipt.key !== key) ||
          receipt.environment !== doc.environment ||
          (receipt.type !== null && receipt.type !== doc.type) ||
          (receipt.sequence !== null && receipt.sequence !== doc.sequence))
      )
        return invalid("CTE_EVENT_RECEIPT_MISMATCH");
    }
    return { status: "passed", code: "CTE_IDENTITY_VALID" };
  } catch {
    return invalid("CTE_IDENTITY_INVALID");
  }
}
