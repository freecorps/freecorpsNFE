import policy from "./schema-policy.json" with { type: "json" };
import { createHash } from "node:crypto";
import { decimal } from "@freecorps/fiscal-core";
import {
  assertUniqueIds,
  checkXml,
  children as anyChildren,
  child as anyChild,
  decodeXml,
  descendants,
  DS_NS,
  dom,
  fail,
  value as anyValue,
} from "../xml.js";
import { undeclaredRepresentation } from "../parser.js";
import type { DeclaredTaxField, Party, Source } from "../types.js";
import {
  CTE_PARSER_VERSION,
  type CteDocument,
  type CteEventReceipt,
  type CteModel,
  type CtePlace,
  type CteProtocol,
  type CteTaker,
  type CteTransport,
  type ParsedCte,
} from "./types.js";

export const CTE_NS = "http://www.portalfiscal.inf.br/cte";
const children = (node: Element, local?: string) => anyChildren(node, local, CTE_NS);
const child = (node: Element, local: string, optional = false) =>
  anyChild(node, local, optional, CTE_NS);
const required = (node: Element, local: string) => child(node, local)!;
const value = (node: Element, local: string, optional = false) =>
  anyValue(node, local, optional, CTE_NS);
const text = (node: Element, local: string) => value(node, local)!;

/**
 * Accepted event types: the detail element inside `detEvento` and its schema in the pinned
 * package. Cancellation and correction are the issuer's; 610110 and 610111 are the taker's
 * statement of a service in disagreement and its withdrawal. The decision for every other type is
 * in docs/plataforma/CTE-SCHEMAS.md.
 */
export const CTE_EVENTS = {
  "110111": { element: "evCancCTe", schema: "evCancCTe_v4.00.xsd" },
  "110110": { element: "evCCeCTe", schema: "evCCeCTe_v4.00.xsd" },
  "610110": { element: "evPrestDesacordo", schema: "evPrestDesacordo_v4.00.xsd" },
  "610111": { element: "evCancPrestDesacordo", schema: "evCancPrestDesacordo_v4.00.xsd" },
} as const;
export type CteEventType = keyof typeof CTE_EVENTS;
export function supportedCteEvent(type: string): type is CteEventType {
  return Object.hasOwn(CTE_EVENTS, type);
}
/**
 * The `infModal` child each `ide/modal` code expects, per model, and the schema that validates
 * it, as the manual splits the layout. The pinned package has one modal schema for the CT-e OS,
 * the rodoviário: its other modals (02 to 04) have no schema to check and stay unvalidated.
 */
export const CTE_MODALS: Record<CteModel, Record<string, { element: string; schema: string }>> = {
  "57": {
    "01": { element: "rodo", schema: "cteModalRodoviario_v4.00.xsd" },
    "02": { element: "aereo", schema: "cteModalAereo_v4.00.xsd" },
    "03": { element: "aquav", schema: "cteModalAquaviario_v4.00.xsd" },
    "04": { element: "ferrov", schema: "cteModalFerroviario_v4.00.xsd" },
    "05": { element: "duto", schema: "cteModalDutoviario_v4.00.xsd" },
    "06": { element: "multimodal", schema: "cteMultiModal_v4.00.xsd" },
  },
  "67": {
    "01": { element: "rodoOS", schema: "cteModalRodoviarioOS_v4.00.xsd" },
  },
};
export const CTE_SCHEMA_PACKAGE = "cte-4.00-nt2026005";

const decimalFields: Record<string, { scale: number; xsdType: string }> = policy.decimalFields;
type Supported = (node: Element, names: string[], path: string) => void;
function checked(result: string, pattern: RegExp, field: string): string {
  if (!pattern.test(result)) return fail("XML_FIELD_INVALID", field);
  return result;
}
function environment(node: Element): "1" | "2" {
  const result = text(node, "tpAmb");
  if (result !== "1" && result !== "2") return fail("XML_FIELD_INVALID", "tpAmb");
  return result;
}
function decimalText(result: string, name: string): string {
  try {
    decimal(result);
  } catch {
    return fail("XML_DECIMAL_INVALID", name);
  }
  if (result.startsWith("-")) return fail("XML_DECIMAL_INVALID", name);
  return result;
}
function decimalField(node: Element, name: string): string {
  return decimalText(text(node, name), name);
}
function optionalDecimal(node: Element | null, name: string): string | null {
  return node && child(node, name, true) ? decimalField(node, name) : null;
}
function dateField(node: Element, name: string): string {
  const result = text(node, name);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(result) ||
    !Number.isFinite(Date.parse(result))
  )
    return fail("XML_FIELD_INVALID", name);
  const [year, month, day] = result.slice(0, 10).split("-").map(Number);
  const calendar = new Date(Date.UTC(year!, month! - 1, day!));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() + 1 !== month ||
    calendar.getUTCDate() !== day
  )
    return fail("XML_FIELD_INVALID", name);
  return result;
}
/** CNPJ or CPF of a participant. A foreign one (`TCnpjOpc` empty) keeps the empty text. */
function party(node: Element): Party {
  const cnpj = child(node, "CNPJ", true),
    cpf = child(node, "CPF", true);
  if ((!cnpj && !cpf) || (cnpj && cpf)) return fail("XML_FIELD_INVALID", "participant");
  return {
    kind: cnpj ? "CNPJ" : "CPF",
    document: cnpj ? (cnpj.textContent ?? "") : text(node, "CPF"),
    name: value(node, "xNome", true),
    stateRegistration: value(node, "IE", true),
  };
}
const PARTY_FIELDS = ["CNPJ", "CPF", "IE", "xNome", "xFant", "fone", "email", "ISUF"];
function place(ide: Element, suffix: "Ini" | "Fim"): CtePlace | null {
  const code = value(ide, "cMun" + suffix, true);
  if (code === null) return null;
  return {
    municipalityCode: checked(code, /^\d{7}$/, "cMun" + suffix),
    municipality: text(ide, "xMun" + suffix),
    state: checked(text(ide, "UF" + suffix), /^[A-Z]{2}$/, "UF" + suffix),
  };
}
/** Every leaf of `imp`, with its path; the policy types the decimal ones from the pinned XSD. */
function fields(node: Element): DeclaredTaxField[] {
  const result: DeclaredTaxField[] = [];
  const walk = (element: Element, prefix: string) => {
    const elements = children(element);
    const totals = new Map<string, number>(),
      counts = new Map<string, number>();
    for (const item of elements) totals.set(item.localName, (totals.get(item.localName) ?? 0) + 1);
    for (const item of elements) {
      const name = item.localName;
      const index = counts.get(name) ?? 0;
      counts.set(name, index + 1);
      const path = prefix + name + (totals.get(name)! > 1 ? `[${index}]` : "");
      if (children(item).length) walk(item, path + ".");
      else {
        const declared = item.textContent ?? "";
        const representation = decimalFields["imp." + path.replace(/\[\d+\]/g, "")]
          ? "decimal"
          : undeclaredRepresentation(name);
        if (representation === "decimal") decimalText(declared, "imp");
        result.push({ path, value: declared, representation });
      }
    }
  };
  walk(node, "");
  return result;
}
function protocol(node: Element): CteProtocol {
  return {
    key: text(node, "chCTe"),
    environment: environment(node),
    status: text(node, "cStat"),
    number: value(node, "nProt", true),
    receivedAt: dateField(node, "dhRecbto"),
    digest: value(node, "digVal", true),
  };
}
function receipt(node: Element): CteEventReceipt {
  return {
    key: value(node, "chCTe", true),
    environment: environment(node),
    type: value(node, "tpEvento", true),
    sequence: value(node, "nSeqEvento", true),
    status: text(node, "cStat"),
    number: value(node, "nProt", true),
    registeredAt: child(node, "dhRegEvento", true) ? dateField(node, "dhRegEvento") : null,
  };
}

/** Parse a CT-e, a CT-e OS or one of their events; original bytes remain the complete source. */
export function parseCteModel(bytes: Uint8Array, source: Source = "imported-xml"): ParsedCte {
  checkSource(source);
  return parseXml(decodeXml(bytes), source, createHash("sha256").update(bytes).digest("hex"));
}
/** Same as `parseDerivedNfe`: XML re-serialized from bytes that already passed `parseCteModel`. */
export function parseDerivedCte(xml: string, source: Source, originalSha256: string): ParsedCte {
  checkSource(source);
  return parseXml(checkXml(xml), source, originalSha256);
}
function checkSource(source: Source) {
  if (!["imported-xml", "distribution-xml", "synthetic"].includes(source))
    fail("XML_SOURCE_INVALID");
}

function transport(
  root: Element,
  model: CteModel,
  supported: Supported,
): { document: CteTransport; schema: string } {
  const os = model === "67";
  const containerName = os ? "CTeOS" : "CTe",
    procName = os ? "cteOSProc" : "cteProc";
  const container = root.localName === containerName ? root : required(root, containerName);
  const info = required(container, "infCte"),
    ide = required(info, "ide");
  // `CTe` carries no version; `CTeOS` and both proc envelopes do.
  if (
    info.getAttribute("versao") !== "4.00" ||
    (os && container.getAttribute("versao") !== "4.00") ||
    (root.localName === procName && root.getAttribute("versao") !== "4.00")
  )
    return fail("XML_SCHEMA_UNSUPPORTED");
  if (text(ide, "mod") !== model) return fail("XML_MODEL_UNSUPPORTED");
  const key = checked(
    info.getAttribute("Id") ?? "",
    /^CTe[0-9]{6}[A-Z0-9]{12}[0-9]{26}$/,
    "Id",
  ).slice(3);
  const emit = required(info, "emit"),
    prest = required(info, "vPrest"),
    imp = required(info, "imp"),
    ibsCbs = child(imp, "IBSCBS", true),
    norm = child(info, "infCTeNorm", true);
  const parties = os
    ? { sender: null, shipper: null, receiver: null, recipient: null }
    : {
        sender: child(info, "rem", true),
        shipper: child(info, "exped", true),
        receiver: child(info, "receb", true),
        recipient: child(info, "dest", true),
      };
  for (const [name, address, node] of [
    ["rem", "enderReme", parties.sender],
    ["exped", "enderExped", parties.shipper],
    ["receb", "enderReceb", parties.receiver],
    ["dest", "enderDest", parties.recipient],
  ] as const)
    if (node) supported(node, [...PARTY_FIELDS, address], "infCte." + name);
  let taker: CteTaker;
  if (os) {
    const toma = child(info, "toma", true);
    if (toma) supported(toma, [...PARTY_FIELDS, "enderToma"], "infCte.toma");
    taker = { role: null, party: toma ? party(toma) : null };
  } else {
    const toma3 = child(ide, "toma3", true),
      toma4 = child(ide, "toma4", true);
    if (!toma3 === !toma4) return fail("XML_FIELD_INVALID", "toma");
    if (toma4) {
      supported(toma4, ["toma", ...PARTY_FIELDS, "enderToma"], "infCte.ide.toma4");
      checked(text(toma4, "toma"), /^4$/, "toma");
      taker = { role: "4", party: party(toma4) };
    } else {
      const role = checked(text(toma3!, "toma"), /^[0-3]$/, "toma") as "0" | "1" | "2" | "3";
      const pointed = [parties.sender, parties.shipper, parties.receiver, parties.recipient][
        Number(role)
      ];
      taker = { role, party: pointed ? party(pointed) : null };
    }
  }
  const nfeKeys: string[] = [];
  const infDoc = norm ? child(norm, "infDoc", true) : null;
  if (infDoc) {
    // Paper notes (`infNF`), other documents and DC-e stay in the XML, listed as unread.
    supported(infDoc, ["infNFe"], "infCte.infCTeNorm.infDoc");
    for (const nfe of children(infDoc, "infNFe")) {
      supported(nfe, ["chave"], "infCte.infCTeNorm.infDoc.infNFe");
      nfeKeys.push(checked(text(nfe, "chave"), /^[0-9]{6}[A-Z0-9]{12}[0-9]{26}$/, "chave"));
    }
  }
  const complementedKeys = children(info, "infCteComp").map((item) =>
    checked(text(item, "chCTe"), /^[0-9]{6}[A-Z0-9]{12}[0-9]{26}$/, "chCTe"),
  );
  const protocolRoot = root.localName === procName ? child(root, "protCTe", true) : null;
  const ibsGroup = ibsCbs ? child(ibsCbs, "gIBSCBS", true) : null,
    simple = ibsCbs ? child(ibsCbs, "gTribSN", true) : null;
  supported(container, ["infCte", "infCTeSupl"], containerName);
  if (root.localName === procName) supported(root, [containerName, "protCTe"], procName);
  if (protocolRoot)
    supported(
      required(protocolRoot, "infProt"),
      ["tpAmb", "verAplic", "chCTe", "dhRecbto", "nProt", "digVal", "cStat", "xMotivo"],
      "protCTe.infProt",
    );
  supported(
    info,
    os
      ? ["ide", "emit", "toma", "vPrest", "imp", "infCTeNorm", "infCteComp"]
      : [
          "ide",
          "emit",
          "rem",
          "exped",
          "receb",
          "dest",
          "vPrest",
          "imp",
          "infCTeNorm",
          "infCteComp",
        ],
    "infCte",
  );
  supported(
    ide,
    [
      "cUF",
      "cCT",
      "CFOP",
      "natOp",
      "mod",
      "serie",
      "nCT",
      "dhEmi",
      "tpImp",
      "tpEmis",
      "cDV",
      "tpAmb",
      "tpCTe",
      "procEmi",
      "verProc",
      "modal",
      "tpServ",
      "cMunIni",
      "xMunIni",
      "UFIni",
      "cMunFim",
      "xMunFim",
      "UFFim",
      ...(os ? [] : ["toma3", "toma4"]),
    ],
    "infCte.ide",
  );
  supported(emit, ["CNPJ", "CPF", "IE", "xNome", "xFant", "enderEmit", "CRT"], "infCte.emit");
  supported(prest, ["vTPrest", "vTPrestLiq", "vRec", "Comp"], "infCte.vPrest");
  if (norm) supported(norm, ["infDoc", "infModal"], "infCte.infCTeNorm");
  const document: CteTransport = {
    kind: "transport",
    model,
    key,
    environment: environment(ide),
    number: checked(text(ide, "nCT"), /^[1-9]\d{0,8}$/, "nCT"),
    series: checked(text(ide, "serie"), /^\d{1,3}$/, "serie"),
    issuedAt: dateField(ide, "dhEmi"),
    cfop: checked(text(ide, "CFOP"), /^\d{4}$/, "CFOP"),
    operation: text(ide, "natOp"),
    purpose: checked(text(ide, "tpCTe"), /^\d$/, "tpCTe"),
    modal: checked(text(ide, "modal"), /^\d{2}$/, "modal"),
    serviceType: checked(text(ide, "tpServ"), /^\d$/, "tpServ"),
    start: place(ide, "Ini"),
    end: place(ide, "Fim"),
    issuer: party(emit),
    sender: parties.sender ? party(parties.sender) : null,
    shipper: parties.shipper ? party(parties.shipper) : null,
    receiver: parties.receiver ? party(parties.receiver) : null,
    recipient: parties.recipient ? party(parties.recipient) : null,
    taker,
    values: {
      total: decimalField(prest, "vTPrest"),
      net: optionalDecimal(prest, "vTPrestLiq"),
      receivable: decimalField(prest, "vRec"),
      components: children(prest, "Comp").map((comp) => {
        supported(comp, ["xNome", "vComp"], "infCte.vPrest.Comp");
        return { name: text(comp, "xNome"), value: decimalField(comp, "vComp") };
      }),
    },
    taxes: fields(imp),
    ibsCbs: ibsCbs
      ? {
          cst: checked(text(ibsCbs, "CST"), /^\d{3}$/, "CST"),
          classification: checked(text(ibsCbs, "cClassTrib"), /^\d{6}$/, "cClassTrib"),
          base: optionalDecimal(ibsGroup, "vBC"),
          ibsState: optionalDecimal(ibsGroup && child(ibsGroup, "gIBSUF", true), "vIBSUF"),
          ibsMunicipality: optionalDecimal(ibsGroup && child(ibsGroup, "gIBSMun", true), "vIBSMun"),
          ibs: optionalDecimal(ibsGroup, "vIBS"),
          cbs: optionalDecimal(ibsGroup && child(ibsGroup, "gCBS", true), "vCBS"),
          simpleNational: simple
            ? {
                ibs: optionalDecimal(child(simple, "gIBSSN", true), "vIBSSN"),
                cbs: optionalDecimal(child(simple, "gCBSSN", true), "vCBSSN"),
              }
            : null,
        }
      : null,
    documentTotal: optionalDecimal(imp, "vTotDFe"),
    nfeKeys,
    complementedKeys,
    protocol: protocolRoot ? protocol(required(protocolRoot, "infProt")) : null,
  };
  return { document, schema: root.localName };
}

function event(root: Element, supported: Supported): { document: CteDocument; schema: string } {
  const envelope = root.localName === "eventoCTe" ? root : required(root, "eventoCTe");
  if (root.getAttribute("versao") !== "4.00" || envelope.getAttribute("versao") !== "4.00")
    return fail("XML_SCHEMA_UNSUPPORTED");
  const info = required(envelope, "infEvento"),
    detail = required(info, "detEvento");
  const type = text(info, "tpEvento");
  if (!supportedCteEvent(type) || detail.getAttribute("versaoEvento") !== "4.00")
    return fail("XML_EVENT_UNSUPPORTED");
  const key = checked(text(info, "chCTe"), /^[0-9]{6}[A-Z0-9]{12}[0-9]{26}$/, "chCTe");
  const model = key.slice(20, 22);
  if (model !== "57" && model !== "67") return fail("XML_MODEL_UNSUPPORTED");
  const body = required(detail, CTE_EVENTS[type].element);
  const reply = root.localName === "procEventoCTe" ? child(root, "retEventoCTe", true) : null;
  const document: CteDocument = {
    kind: "event",
    model,
    key,
    environment: environment(info),
    author: party(info),
    type,
    sequence: checked(text(info, "nSeqEvento"), /^[1-9]\d{0,2}$/, "nSeqEvento"),
    occurredAt: dateField(info, "dhEvento"),
    description: text(body, "descEvento"),
    cancellation:
      type === "110111"
        ? { protocolNumber: text(body, "nProt"), reason: text(body, "xJust") }
        : null,
    correction:
      type === "110110"
        ? {
            items: children(body, "infCorrecao").map((item) => {
              supported(
                item,
                ["grupoAlterado", "campoAlterado", "valorAlterado", "nroItemAlterado"],
                "detEvento.evCCeCTe.infCorrecao",
              );
              return {
                group: text(item, "grupoAlterado"),
                field: text(item, "campoAlterado"),
                value: text(item, "valorAlterado"),
                item: value(item, "nroItemAlterado", true),
              };
            }),
            conditions: text(body, "xCondUso"),
          }
        : null,
    disagreement: type === "610110" ? { observation: text(body, "xObs") } : null,
    disagreementCancellation:
      type === "610111" ? { protocolNumber: text(body, "nProtEvPrestDes") } : null,
    receipt: reply ? receipt(required(reply, "infEvento")) : null,
  };
  supported(
    info,
    ["cOrgao", "tpAmb", "CNPJ", "CPF", "chCTe", "dhEvento", "tpEvento", "nSeqEvento", "detEvento"],
    "infEvento",
  );
  supported(detail, [CTE_EVENTS[type].element], "infEvento.detEvento");
  supported(
    body,
    [
      "descEvento",
      ...(type === "110111" ? ["nProt", "xJust"] : []),
      ...(type === "110110" ? ["infCorrecao", "xCondUso"] : []),
      ...(type === "610110" ? ["indDesacordoOper", "xObs"] : []),
      ...(type === "610111" ? ["nProtEvPrestDes"] : []),
    ],
    "infEvento.detEvento." + CTE_EVENTS[type].element,
  );
  supported(envelope, ["infEvento"], "eventoCTe");
  if (root.localName === "procEventoCTe")
    supported(root, ["eventoCTe", "retEventoCTe"], "procEventoCTe");
  if (reply)
    supported(
      required(reply, "infEvento"),
      [
        "tpAmb",
        "verAplic",
        "cOrgao",
        "cStat",
        "xMotivo",
        "chCTe",
        "tpEvento",
        "xEvento",
        "nSeqEvento",
        "dhRegEvento",
        "nProt",
      ],
      "retEventoCTe.infEvento",
    );
  return { document, schema: root.localName };
}

function parseXml(xml: string, source: Source, originalSha256: string): ParsedCte {
  const root = dom(xml).documentElement;
  if (root.namespaceURI !== CTE_NS) return fail("XML_NAMESPACE_UNSUPPORTED");
  assertUniqueIds(root);
  const unsupported = new Set<string>();
  const supported: Supported = (node, names, path) => {
    for (const item of Array.from(node.childNodes).filter((n): n is Element => n.nodeType === 1)) {
      if (item.namespaceURI === DS_NS) continue;
      if (item.namespaceURI !== CTE_NS || !names.includes(item.localName))
        unsupported.add(path + "." + item.localName.slice(0, 80));
    }
  };
  const name = root.localName;
  const parsed =
    name === "CTe" || name === "cteProc"
      ? transport(root, "57", supported)
      : name === "CTeOS" || name === "cteOSProc"
        ? transport(root, "67", supported)
        : name === "eventoCTe" || name === "procEventoCTe"
          ? event(root, supported)
          : fail("XML_SCHEMA_UNSUPPORTED");
  for (const element of descendants(root))
    if (element.namespaceURI !== CTE_NS && element.namespaceURI !== DS_NS)
      unsupported.add("foreign-namespace");
  return {
    metadata: {
      model: parsed.document.model,
      source,
      originalSha256,
      versions: {
        parser: CTE_PARSER_VERSION,
        normalizer: null,
        schema: {
          id: parsed.schema,
          version: "4.00",
          package: CTE_SCHEMA_PACKAGE,
          catalogSha256: policy.catalogSha256,
        },
      },
      unsupportedFields: [...unsupported].sort(),
    },
    document: parsed.document,
  };
}
