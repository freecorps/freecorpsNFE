import { accessKeyDigit, decimal } from "@freecorps/fiscal-core";
import { NFE_NS, decodeXml, dom, fail } from "../xml.js";
import { danfeSituation, type DanfeEvidence, type DanfeStatus } from "./situation.js";

export type { DanfeEvidence, DanfeStatus };

/**
 * Leitura do XML original da NF-e modelo 55 para o DANFE. Nada aqui altera o XML: o leitor
 * extrai texto e confere a forma dos valores; a situação vem de `danfeSituation`.
 */

export interface DanfeParty {
  name: string;
  document: string | null;
  /** `document` é o `idEstrangeiro`: texto livre, que não leva máscara nem rótulo de CNPJ ou CPF. */
  foreign: boolean;
  ie: string | null;
  street: string;
  district: string;
  city: string;
  uf: string;
  cep: string | null;
  phone: string | null;
}

/** Parcela monofásica de um item: base, alíquota e valor de um subgrupo do `gIBSCBSMono`. */
export interface DanfeMonophase {
  label: string;
  base: string | null;
  rate: string | null;
  value: string | null;
  /** Ad rem: a base é quantidade e a alíquota é valor por unidade, não percentual. */
  adRem: boolean;
}

export interface DanfeItem {
  number: string;
  code: string;
  description: string;
  extra: string | null;
  ncm: string;
  /** Tag que traz o código de situação tributária do ICMS: CSOSN nos grupos do Simples. */
  cstLabel: "CST" | "CSOSN";
  cst: string;
  cfop: string;
  unit: string;
  quantity: string;
  unitValue: string;
  total: string;
  icms: { base: string | null; rate: string | null; value: string | null };
  ipi: { base: string | null; rate: string | null; value: string | null } | null;
  /** Grupo UB (IBS/CBS) do item, quando existe; alíquotas já escolhidas pela regra do gRed. */
  ibsCbs: {
    cst: string;
    classTrib: string;
    base: string | null;
    rateUf: string | null;
    valueUf: string | null;
    rateMun: string | null;
    valueMun: string | null;
    rateCbs: string | null;
    valueCbs: string | null;
    /** Preenchido quando o item tem `gIBSCBSMono`: toma o lugar das alíquotas gerais. */
    monophase: DanfeMonophase[] | null;
  } | null;
  is: {
    base: string | null;
    rate: string | null;
    /** `vIS`: o total, com a parcela percentual e a parcela por unidade. */
    value: string | null;
    /** Alíquota por unidade de medida, com a unidade e a quantidade tributáveis. */
    specific: { unit: string | null; quantity: string | null; rate: string | null } | null;
  } | null;
}

export interface DanfeData {
  key: string;
  tpAmb: "1" | "2";
  tpEmis: string;
  tpNF: string;
  series: string;
  number: string;
  natOp: string;
  issuedAt: string;
  movedAt: string | null;
  crt: string | null;
  emitter: DanfeParty & { ieSt: string | null; im: string | null };
  recipient: DanfeParty | null;
  status: DanfeStatus;
  invoice: {
    number: string | null;
    original: string | null;
    discount: string | null;
    net: string | null;
  } | null;
  installments: Array<{ number: string; due: string; value: string }>;
  totals: Record<string, string | null>;
  /** Quadro "TOTAL DOS PRODUTOS E TOTAL DA NOTA", já com a regra da data de emissão aplicada. */
  invoiceTotals: Record<InvoiceTotal, string | null>;
  /** Itens e quadro de totais trazem os valores finais da NT 2026.012, e não `vUnCom` e `vProd`. */
  finalPrices: boolean;
  /** `vNFTot` declarado; `null` também na nota anterior à regra, que não o imprime. */
  vNFTot: string | null;
  ibsCbsTotals: Record<string, string | null> | null;
  hasMonophase: boolean;
  issqn: {
    im: string | null;
    services: string | null;
    base: string | null;
    value: string | null;
  } | null;
  transport: {
    modFrete: string;
    carrier: {
      name: string;
      document: string | null;
      ie: string | null;
      address: string;
      city: string;
      uf: string;
    } | null;
    vehicle: { plate: string; uf: string; rntc: string | null } | null;
    volumes: Array<
      Record<"quantity" | "species" | "brand" | "numbering" | "gross" | "net", string | null>
    >;
  };
  items: DanfeItem[];
  additional: { fisco: string | null; complementary: string | null };
}

type Node = Element;

function kids(node: Node | null, name: string): Node[] {
  if (!node) return [];
  return Array.from(node.childNodes).filter(
    (n): n is Element =>
      n.nodeType === 1 &&
      (n as Element).namespaceURI === NFE_NS &&
      (n as Element).localName === name,
  );
}
const one = (node: Node | null, name: string) => kids(node, name)[0] ?? null;
/** Caminho de filhos diretos: `at(det, "imposto", "ICMS")`. */
function at(node: Node | null, ...path: string[]): Node | null {
  let current = node;
  for (const name of path) current = one(current, name);
  return current;
}
function read(node: Node | null, ...path: string[]): string | null {
  const found = at(node, ...path);
  const value = found?.textContent?.trim();
  return value ? value : null;
}
/** Valor decimal: precisa ser texto decimal exato; o erro aponta o campo. */
function amount(node: Node | null, ...path: string[]): string | null {
  const value = read(node, ...path);
  if (value === null) return null;
  try {
    decimal(value);
  } catch {
    return fail("DANFE_XML_INVALID", path.at(-1));
  }
  return value;
}
const firstElement = (node: Node | null) =>
  (node && (Array.from(node.childNodes).find((n) => n.nodeType === 1) as Element | undefined)) ??
  null;

function party(node: Node | null, address: string): DanfeParty | null {
  if (!node) return null;
  const ender = one(node, address);
  const street = [read(ender, "xLgr"), read(ender, "nro"), read(ender, "xCpl")]
    .filter(Boolean)
    .join(", ");
  const taxId = read(node, "CNPJ") ?? read(node, "CPF");
  return {
    name: read(node, "xNome") ?? "",
    document: taxId ?? read(node, "idEstrangeiro"),
    foreign: taxId === null && one(node, "idEstrangeiro") !== null,
    ie: read(node, "IE"),
    street,
    district: read(ender, "xBairro") ?? "",
    city: read(ender, "xMun") ?? "",
    uf: read(ender, "UF") ?? "",
    cep: read(ender, "CEP"),
    phone: read(ender, "fone"),
  };
}

/** Raiz do documento auxiliar: aceita `NFe` ou `nfeProc`. */
function parse(xml: string | Uint8Array) {
  const bytes = typeof xml === "string" ? new TextEncoder().encode(xml) : xml;
  return dom(decodeXml(bytes)).documentElement as Element;
}

/** Alíquota do IBS/CBS: a efetiva do gRed quando ele existe (NT 2026.010, 4.3). */
const rtcRate = (group: Node | null, rate: string) =>
  amount(group, "gRed", "pAliqEfet") ?? amount(group, rate);

/**
 * Primeiro dia da NT 2026.010 v1.10, pelo `dhEmi` do XML. A NT dá só o prazo ("Até 01/2027",
 * p. 3) e não trata da nota já emitida: a de antes sai sempre com a regra da v1.00, também quando
 * o PDF é refeito depois.
 */
const NT_2026_010_V110 = "2027-01-01";

/** Subgrupos do `gIBSCBSMono` do item, na ordem CBS e IBS das demais faixas. */
function monophase(group: Node): DanfeMonophase[] {
  return (["CBS", "IBS"] as const).flatMap((tax) => {
    const specific = one(group, `g${tax}MonoAdRem`);
    const source = specific ?? one(group, `g${tax}MonoAdValorem`);
    const adRem = specific !== null;
    const rows: DanfeMonophase[] = [];
    const push = (
      label: string,
      node: Node | null,
      base: string | null,
      rate: string | null,
      value: string,
    ) => {
      if (node)
        rows.push({
          label,
          base: base && amount(node, base),
          rate: rate && amount(node, rate),
          value: amount(node, value),
          adRem,
        });
    };
    const standard = one(source, "gMonoPadrao");
    const withheld = one(source, "gMonoReten");
    if (adRem) {
      push(`${tax} MONO`, standard, "qBCMono", `adRem${tax}`, `v${tax}Mono`);
      push(
        `${tax} MONO RETENÇÃO`,
        withheld,
        "qBCMonoReten",
        `adRem${tax}Reten`,
        `v${tax}MonoReten`,
      );
    } else {
      if (tax === "CBS") push("CBS MONO", standard, "vBCMono", "pAliqMonoCBS", "vCBSMono");
      else {
        push("IBS UF MONO", standard, "vBCMono", "pAliqMonoUF", "vIBSMonoUF");
        push("IBS MUN MONO", standard, null, "pAliqMonoMun", "vIBSMonoMun");
      }
      push(`${tax} MONO RETENÇÃO`, withheld, "vBCMonoReten", "pAliqMonoReten", `v${tax}MonoReten`);
    }
    push(`${tax} MONO RETIDA ANTES`, one(source, "gMonoRet"), null, null, `v${tax}MonoRet`);
    const blend = one(source, "gpBioDiferenca");
    if (blend)
      rows.push({
        label: `${tax} DIF. BIOCOMB.`,
        base: amount(blend, "qBCBioComb"),
        rate: null,
        value: amount(blend, `v${tax}Diferenca`),
        adRem: true,
      });
    // O total soma só a parcela padrão e a sujeita à retenção (NT 2025.002 v1.62, UB105a-10 e
    // UB105b-10): com uma delas como única linha ele é o mesmo valor, e fica de fora.
    if (rows.length !== 1 || !(standard ?? withheld))
      push(`${tax} MONO TOTAL`, group, null, null, `vTot${tax}MonoItem`);
    return rows;
  });
}

function selectiveTax(is: Node, v110: boolean): DanfeItem["is"] {
  // A NT 2026.013, item 2, põe os valores em `gIS`; no XSD fixado eles são filhos do `IS`.
  const group = (v110 && one(is, "gIS")) || is;
  const specific = {
    unit: read(group, "uTrib"),
    quantity: amount(group, "qTrib"),
    rate: amount(group, "adRemIS"),
  };
  return {
    base: amount(group, "vBCIS"),
    rate: amount(group, "pIS"),
    value: amount(group, "vIS"),
    specific: v110 && (specific.rate ?? specific.quantity) !== null ? specific : null,
  };
}

const CHARGES = ["vFrete", "vSeg", "vDesc", "vOutro"] as const;
type InvoiceTotal = "vProd" | (typeof CHARGES)[number] | "vNF";
const isZero = (value: string | null) => value === null || decimal(value).coefficient === "0";

/**
 * Valores finais (com IBS, CBS e IS) dos campos da NT 2026.012, ou `null` quando falta algum: uma
 * coluna com preço final num item e `vUnCom` em outro, ou um total que não soma os itens, não
 * diria ao leitor o que está vendo. Nada é calculado.
 */
function finalPrices(dets: Node[], total: Node | null) {
  const complete = (node: Node | null, declared: Node | null, suffix: string) =>
    CHARGES.every(
      (field) => isZero(amount(declared, field)) || amount(node, field + suffix) !== null,
    );
  const items = dets.map((det) => {
    const prod = one(det, "prod");
    const unitValue = amount(prod, "vUnComFinal");
    const value = amount(prod, "vProdFinal");
    return unitValue !== null && value !== null && complete(prod, prod, "Final")
      ? { unitValue, total: value }
      : null;
  });
  const products = amount(total, "vProdFinalTot");
  const icmsTot = one(total, "ICMSTot");
  if (products === null || items.includes(null) || !complete(total, icmsTot, "FinalTot"))
    return null;
  const charge = (field: (typeof CHARGES)[number]) =>
    amount(total, `${field}FinalTot`) ?? amount(icmsTot, field);
  return {
    items: items as Array<{ unitValue: string; total: string }>,
    totals: {
      vProd: products,
      vFrete: charge("vFrete"),
      vSeg: charge("vSeg"),
      vDesc: charge("vDesc"),
      vOutro: charge("vOutro"),
    },
  };
}

function item(det: Node, v110: boolean): DanfeItem {
  const prod = one(det, "prod");
  const tax = one(det, "imposto");
  const icms = firstElement(one(tax, "ICMS"));
  const ipiTrib = at(tax, "IPI", "IPITrib");
  const ibsCbs = one(tax, "IBSCBS");
  const gIbsCbs = one(ibsCbs, "gIBSCBS");
  const mono = v110 ? one(ibsCbs, "gIBSCBSMono") : null;
  const is = one(tax, "IS");
  const orig = read(icms, "orig") ?? "";
  const csosn = read(icms, "CSOSN");
  return {
    number: det.getAttribute("nItem") ?? "",
    code: read(prod, "cProd") ?? "",
    description: read(prod, "xProd") ?? "",
    extra: read(det, "infAdProd"),
    ncm: read(prod, "NCM") ?? "",
    cstLabel: csosn === null ? "CST" : "CSOSN",
    cst: orig + (csosn ?? read(icms, "CST") ?? ""),
    cfop: read(prod, "CFOP") ?? "",
    unit: read(prod, "uCom") ?? "",
    quantity: amount(prod, "qCom") ?? "",
    unitValue: amount(prod, "vUnCom") ?? "",
    total: amount(prod, "vProd") ?? "",
    icms: { base: amount(icms, "vBC"), rate: amount(icms, "pICMS"), value: amount(icms, "vICMS") },
    ipi: ipiTrib
      ? {
          base: amount(ipiTrib, "vBC"),
          rate: amount(ipiTrib, "pIPI"),
          value: amount(ipiTrib, "vIPI"),
        }
      : null,
    ibsCbs: ibsCbs
      ? {
          cst: read(ibsCbs, "CST") ?? "",
          classTrib: read(ibsCbs, "cClassTrib") ?? "",
          base: amount(gIbsCbs, "vBC"),
          rateUf: rtcRate(one(gIbsCbs, "gIBSUF"), "pIBSUF"),
          valueUf: amount(gIbsCbs, "gIBSUF", "vIBSUF"),
          rateMun: rtcRate(one(gIbsCbs, "gIBSMun"), "pIBSMun"),
          valueMun: amount(gIbsCbs, "gIBSMun", "vIBSMun"),
          rateCbs: rtcRate(one(gIbsCbs, "gCBS"), "pCBS"),
          valueCbs: amount(gIbsCbs, "gCBS", "vCBS"),
          monophase: mono && monophase(mono),
        }
      : null,
    is: is && selectiveTax(is, v110),
  };
}

/** Lê do XML original tudo o que o DANFE mostra e decide a situação pelas evidências. */
export function readNfeForDanfe(xml: string | Uint8Array, evidence: DanfeEvidence = {}): DanfeData {
  const root = parse(xml);
  if (root.namespaceURI !== NFE_NS || !["NFe", "nfeProc"].includes(root.localName ?? ""))
    return fail("DANFE_XML_INVALID", "NFe");
  const nfe = root.localName === "NFe" ? root : one(root, "NFe");
  const inf = one(nfe, "infNFe");
  if (!inf) return fail("DANFE_XML_INVALID", "infNFe");
  const key = /^NFe([0-9]{6}[A-Z0-9]{12}[0-9]{26})$/.exec(inf.getAttribute("Id") ?? "")?.[1];
  if (!key || accessKeyDigit(key.slice(0, 43)) !== key[43]) return fail("DANFE_XML_INVALID", "Id");
  const ide = one(inf, "ide");
  if (read(ide, "mod") !== "55") return fail("DANFE_MODEL_UNSUPPORTED", "mod");
  const tpAmb = read(ide, "tpAmb");
  if (tpAmb !== "1" && tpAmb !== "2") return fail("DANFE_XML_INVALID", "tpAmb");
  const emit = one(inf, "emit");
  const emitter = party(emit, "enderEmit") ?? fail("DANFE_XML_INVALID", "emit");
  const icmsTot = at(inf, "total", "ICMSTot");
  const ibsCbsTot = at(inf, "total", "IBSCBSTot");
  const isTot = at(inf, "total", "ISTot");
  const mono = one(ibsCbsTot, "gMono");
  const issqnTot = at(inf, "total", "ISSQNtot");
  const cobr = one(inf, "cobr");
  const transp = one(inf, "transp");
  const carrier = one(transp, "transporta");
  const vehicle = one(transp, "veicTransp");

  const totals: Record<string, string | null> = {};
  for (const field of [
    "vBC",
    "vICMS",
    "vBCST",
    "vST",
    "vIPI",
    "vFCP",
    "vFCPST",
    "vICMSUFDest",
    "vFCPUFDest",
    "qBCMono",
    "vICMSMono",
    "qBCMonoReten",
    "vICMSMonoReten",
    "vProd",
    "vFrete",
    "vSeg",
    "vDesc",
    "vOutro",
    "vNF",
  ])
    totals[field] = amount(icmsTot, field);

  const issuedAt = read(ide, "dhEmi") ?? "";
  const v110 = issuedAt.slice(0, 10) >= NT_2026_010_V110;
  const dets = kids(inf, "det");
  const total = one(inf, "total");
  const final = v110 ? finalPrices(dets, total) : null;
  const vNFTot = v110 ? amount(total, "vNFTot") : null;

  return {
    key,
    tpAmb,
    tpEmis: read(ide, "tpEmis") ?? "1",
    tpNF: read(ide, "tpNF") ?? "",
    series: read(ide, "serie") ?? "",
    number: read(ide, "nNF") ?? "",
    natOp: read(ide, "natOp") ?? "",
    issuedAt,
    movedAt: read(ide, "dhSaiEnt"),
    crt: read(emit, "CRT"),
    emitter: { ...emitter, ieSt: read(emit, "IEST"), im: read(emit, "IM") },
    recipient: party(one(inf, "dest"), "enderDest"),
    status: danfeSituation(xml, evidence),
    invoice: one(cobr, "fat")
      ? {
          number: read(cobr, "fat", "nFat"),
          original: amount(cobr, "fat", "vOrig"),
          discount: amount(cobr, "fat", "vDesc"),
          net: amount(cobr, "fat", "vLiq"),
        }
      : null,
    installments: kids(cobr, "dup").map((dup) => ({
      number: read(dup, "nDup") ?? "",
      due: read(dup, "dVenc") ?? "",
      value: amount(dup, "vDup") ?? "",
    })),
    totals,
    invoiceTotals: {
      vProd: totals.vProd ?? null,
      vFrete: totals.vFrete ?? null,
      vSeg: totals.vSeg ?? null,
      vDesc: totals.vDesc ?? null,
      vOutro: totals.vOutro ?? null,
      ...final?.totals,
      vNF: vNFTot ?? totals.vNF ?? null,
    },
    finalPrices: final !== null,
    vNFTot,
    ibsCbsTotals:
      ibsCbsTot || isTot
        ? {
            vCBS: amount(ibsCbsTot, "gCBS", "vCBS"),
            vIBSUF: amount(ibsCbsTot, "gIBS", "gIBSUF", "vIBSUF"),
            vIBSMun: amount(ibsCbsTot, "gIBS", "gIBSMun", "vIBSMun"),
            vIS: amount(isTot, "vIS"),
            vIBSMono: amount(mono, "vIBSMono"),
            vCBSMono: amount(mono, "vCBSMono"),
            vIBSMonoReten: amount(mono, "vIBSMonoReten"),
            vCBSMonoReten: amount(mono, "vCBSMonoReten"),
          }
        : null,
    hasMonophase: mono !== null,
    issqn: issqnTot
      ? {
          im: read(emit, "IM"),
          services: amount(issqnTot, "vServ"),
          base: amount(issqnTot, "vBC"),
          value: amount(issqnTot, "vISS"),
        }
      : null,
    transport: {
      modFrete: read(transp, "modFrete") ?? "",
      carrier: carrier
        ? {
            name: read(carrier, "xNome") ?? "",
            document: read(carrier, "CNPJ") ?? read(carrier, "CPF"),
            ie: read(carrier, "IE"),
            address: read(carrier, "xEnder") ?? "",
            city: read(carrier, "xMun") ?? "",
            uf: read(carrier, "UF") ?? "",
          }
        : null,
      vehicle: vehicle
        ? {
            plate: read(vehicle, "placa") ?? "",
            uf: read(vehicle, "UF") ?? "",
            rntc: read(vehicle, "RNTC"),
          }
        : null,
      volumes: kids(transp, "vol").map((vol) => ({
        quantity: read(vol, "qVol"),
        species: read(vol, "esp"),
        brand: read(vol, "marca"),
        numbering: read(vol, "nVol"),
        gross: amount(vol, "pesoB"),
        net: amount(vol, "pesoL"),
      })),
    },
    items: dets.map((det, index) => ({ ...item(det, v110), ...final?.items[index] })),
    additional: {
      fisco: read(inf, "infAdic", "infAdFisco"),
      complementary: read(inf, "infAdic", "infCpl"),
    },
  };
}
