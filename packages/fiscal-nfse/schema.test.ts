/**
 * Prova contra os XSD oficiais da NFS-e nacional (pacotes v1.01-20260209 e da
 * produção restrita de 08/12/2026, do Portal NFS-e, em `schemas/`). Dados
 * sintéticos; nada aqui prova autorização.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import manifest from "./schemas/manifest.json" with { type: "json" };
import catalog from "./src/schemas.json" with { type: "json" };
import {
  COM_EXT_DEFAULTS,
  DPS_LAYOUTS,
  DPS_VERSAO,
  NfseError,
  PIS_COFINS_CST,
  PIS_COFINS_RETENTION,
  PIS_COFINS_UNWITHHELD,
  buildCancelEvent,
  buildDps,
  nacional,
  signDps,
  signEvent,
  validateDpsXml,
  validatePedRegEventoXml,
  type CancelEventInput,
  type DpsInput,
  type DpsLayout,
  type SchemaResult,
  type TomaExterior,
  type TomaNacional,
} from "./src/index";
import {
  PRESTADOR_CNPJ,
  campinasInput,
  exportInput,
  nationalInput,
  signerKeys,
} from "./tests/inputs";

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof NfseError ? error.code : "OTHER";
  }
  return null;
};
const elements = (result: SchemaResult) =>
  result.valid ? [] : result.issues.map((i) => i.element);

/**
 * Equivalente sintético da DPS rejeitada na prova real de 09/10/2026 (L9999):
 * exportação pelo canal campinas-adn, tomador nos EUA sem NIF, valor em USD,
 * série 20001, cTribMun, cNBS e IBSCBS. Nenhum dado do tomador real.
 */
const rejectedEquivalent: DpsInput = {
  ...campinasInput,
  dhEmi: "2026-10-09T10:00:00-03:00",
  dCompet: "2026-10-09",
  serie: 20001,
  nDPS: 1,
  toma: {
    tipo: "semNIF",
    cNaoNIF: 2,
    xNome: "Synthetic Buyer Inc.",
    cPais: "US",
    cEndPost: "10001",
    xCidade: "New York",
    xEstProvReg: "NY",
    xLgr: "Synthetic Avenue",
    nro: "100",
    xBairro: "N/A",
    email: "billing@buyer.example",
  },
  serv: {
    ...campinasInput.serv,
    xDescServ: "Licenciamento de software (exportação sintética)",
    comExt: { ...COM_EXT_DEFAULTS, tpMoeda: "220", vServMoeda: "100.00" },
  },
  valores: {
    vServ: "541.23",
    tribISSQN: 3,
    cPaisResult: "US",
    tpRetISSQN: 1,
    vTotTribFed: "0.00",
    vTotTribEst: "0.00",
    vTotTribMun: "0.00",
  },
};

const cancelInput: CancelEventInput = {
  tpAmb: 2,
  verAplic: "freecorpsNFE/1",
  dhEvento: "2026-10-09T11:00:00-03:00",
  cnpjAutor: PRESTADOR_CNPJ,
  chNFSe: "3".repeat(50),
  cMotivo: "1",
  xMotivo: "Erro na emissão da nota sintética",
};

describe("XSD oficial incorporado", () => {
  it("os originais conferem com o manifesto, byte a byte", () => {
    expect(manifest.sources).toEqual([
      expect.objectContaining({
        id: "nfse-1.01-20260209",
        archiveSha256: "e7935cbd9470527c6cc32984c1b2263e614183bf0139ce2733eaaed2de9a8072",
      }),
      expect.objectContaining({
        id: "nfse-1.02-prodrest-20261208",
        archiveSha256: "1674752917cda3f7d7ba318c4550e2dd9a1c5af93009680f24f42616db4529e3",
      }),
    ]);
    expect(manifest.sources.map((source) => source.id)).toEqual([...DPS_LAYOUTS]);
    for (const file of manifest.files) {
      const raw = readFileSync(new URL(`./schemas/${file.path}`, import.meta.url));
      expect(sha256(raw), file.path).toBe(file.sha256);
    }
  });
});

describe("DPS no XSD oficial", () => {
  const destinatario: TomaNacional = {
    ...(campinasInput.toma as TomaNacional),
    xNome: "Destinatário Sintético",
  };
  const fixtures: Record<string, DpsInput> = {
    nacional: nationalInput,
    // Não optante na Sefin com o grupo exigido pelo Ato Conjunto 4/2026 (#338): sem cTribMun,
    // IM nem pAliq de Campinas, com o IBSCBS no fim de infDPS.
    "sefin, não optante com IBSCBS": {
      ...nationalInput,
      dhEmi: "2026-10-15T10:00:00-03:00",
      dCompet: "2026-10-15",
      prest: {
        cnpj: PRESTADOR_CNPJ,
        email: "fiscal@prestador.example",
        opSimpNac: 1,
        regEspTrib: 0,
      },
      valores: { ...nationalInput.valores, pAliq: "2.5", vTotTribMun: "1.69" },
      ibsCbs: { finNFSe: 0, cIndOp: "100501", indDest: 0, cst: "000", cClassTrib: "000001" },
    },
    campinas: campinasInput,
    "campinas com IM do prestador": {
      ...campinasInput,
      prest: { ...campinasInput.prest, im: "123456789012345" },
    },
    "campinas com destinatário (indDest 1)": {
      ...campinasInput,
      dest: destinatario,
      ibsCbs: { ...campinasInput.ibsCbs!, indDest: 1 },
    },
    exportação: exportInput,
    "exportação sem NIF": {
      ...exportInput,
      toma: { ...(exportInput.toma as TomaExterior), tipo: "semNIF", nif: undefined, cNaoNIF: 1 },
    },
    substituição: { ...exportInput, subst: { chSubstda: "3".repeat(50), cMotivo: "01" } },
    "substituição 99": {
      ...nationalInput,
      subst: { chSubstda: "3".repeat(50), cMotivo: "99", xMotivo: "Correção sintética" },
    },
    "exportação equivalente à rejeitada em 09/10": rejectedEquivalent,
    "complemento do endereço (xCpl), nacional": {
      ...nationalInput,
      toma: { ...(nationalInput.toma as TomaNacional), xCpl: "c".repeat(156) },
    },
    "complemento do endereço (xCpl), exportação": {
      ...exportInput,
      toma: { ...(exportInput.toma as TomaExterior), xCpl: "Suite 400" },
    },
    "tribFed com CST e tipo de retenção, nacional": {
      ...nationalInput,
      valores: { ...nationalInput.valores, piscofins: { cst: "00", tpRetPisCofins: "2" } },
    },
    "tribFed só com CST, exportação": {
      ...exportInput,
      valores: { ...exportInput.valores, piscofins: { cst: "99" } },
    },
  };

  const NT009 = "nfse-1.02-prodrest-20261208" as const;
  // Uma lista só: cada fixture passa no XSD de produção e no da NT 009; a falha traz o nome dela.
  it("toda fixture de DPS passa no XSD de produção e no da NT 009 em produção restrita", () => {
    const refused = Object.entries(fixtures).flatMap(([name, input]) => {
      const failures: string[] = [];
      if (validateDpsXml(buildDps(input).xml).valid !== true) failures.push(`${name}: produção`);
      const built = buildDps({ ...input, layout: NT009 });
      if (validateDpsXml(built.xml, NT009).valid !== true) failures.push(`${name}: NT 009`);
      return failures;
    });
    expect(refused).toEqual([]);
  });

  it("valida as assinaturas aceitas por leiaute e rejeita a troca de XSD", () => {
    const production = buildDps(nationalInput);
    const restricted = buildDps({ ...nationalInput, layout: NT009 });
    for (const policy of ["rsa-sha256", "rsa-sha1"] as const)
      expect(validateDpsXml(signDps(production, signerKeys(), policy))).toEqual({ valid: true });
    expect(validateDpsXml(signDps(restricted, signerKeys(), "rsa-sha256"), NT009)).toEqual({
      valid: true,
    });
    expect(validateDpsXml(restricted.xml).valid).toBe(false);
    expect(validateDpsXml(production.xml, NT009).valid).toBe(false);
  });

  it("as tabelas de CST e de retenção do PIS/COFINS são as enumerações dos dois XSD", () => {
    const enumeration = (layout: DpsLayout, type: string) => {
      const xsd = (catalog as Record<string, string>)[
        `${layout}/tiposSimples_v${DPS_VERSAO[layout]}.xsd`
      ]!;
      const start = xsd.indexOf(`<xs:simpleType name="${type}"`);
      const block = xsd.slice(start, xsd.indexOf("</xs:simpleType>", start));
      return [...block.matchAll(/<xs:enumeration value="([^"]*)"/g)].map((m) => m[1]!);
    };
    // Integer-like keys ("49") come before "00" in `Object.keys`: compare as sorted sets.
    const sorted = (codes: string[]) => [...codes].sort((a, b) => a.localeCompare(b));
    for (const layout of DPS_LAYOUTS) {
      expect(sorted(Object.keys(PIS_COFINS_CST)), layout).toEqual(
        sorted(enumeration(layout, "TSTipoCST")),
      );
      expect(sorted(Object.keys(PIS_COFINS_RETENTION)), layout).toEqual(
        sorted(enumeration(layout, "TSTipoRetPISCofins")),
      );
    }
    for (const code of PIS_COFINS_UNWITHHELD)
      expect(PIS_COFINS_RETENTION[code]).toMatch(/^PIS\/COFINS(\/CSLL)? Não Retidos$/);
  });

  it("a restrita só admite a versão 1.02, na DPS e no pedido de evento", () => {
    const dps = buildDps({ ...nationalInput, layout: NT009 }).xml;
    const event = buildCancelEvent({ ...cancelInput, layout: NT009 }).xml;
    expect(dps).toMatch(/^<DPS [^>]*versao="1\.02">/);
    expect(event).toMatch(/^<pedRegEvento [^>]*versao="1\.02">/);
    expect(validatePedRegEventoXml(event, NT009)).toEqual({ valid: true });
    for (const old of ["1.00", "1.01"]) {
      const downgraded = (xml: string) => xml.replace('versao="1.02"', `versao="${old}"`);
      expect(elements(validateDpsXml(downgraded(dps), NT009))).toContain("DPS");
      expect(elements(validatePedRegEventoXml(downgraded(event), NT009))).toContain("pedRegEvento");
    }
    // Produção e Campinas não mudam: DPS 1.01 e pedido de evento 1.00.
    expect(buildDps(nationalInput).xml).toMatch(/^<DPS [^>]*versao="1\.01">/);
    expect(buildCancelEvent(cancelInput).xml).toMatch(/^<pedRegEvento [^>]*versao="1\.00">/);
  });

  it("o leiaute de produção na produção restrita reproduz a recusa E1235 de 02/11/2026", () => {
    const result = validateDpsXml(buildDps(nationalInput).xml, NT009);
    expect(elements(result)).toEqual(["DPS", "cLocEmi"]);
    expect(result.valid ? "" : result.issues[1]!.message).toMatch(/cMotivoEmisTI, finNFSe/);
  });

  it("restrita: indDest e dest depois de toma, vFatura no lugar de vServMoeda", () => {
    const withDest = buildDps({
      ...campinasInput,
      layout: NT009,
      dest: { ...(campinasInput.toma as TomaNacional), xNome: "Destinatário Sintético" },
      ibsCbs: { ...campinasInput.ibsCbs!, indDest: 1 },
    }).xml;
    expect(validateDpsXml(withDest, NT009)).toEqual({ valid: true });
    expect(withDest).toMatch(/<\/toma><indDest>1<\/indDest><dest>.*<\/dest><serv>/);
    expect(withDest).toMatch(/<IBSCBS><cIndOp>[^<]+<\/cIndOp><valores>/);
    // Obrigatório no leiaute: sem o grupo IBSCBS, o destinatário é o tomador.
    expect(buildDps({ ...nationalInput, layout: NT009 }).xml).toContain(
      "</toma><indDest>0</indDest><serv>",
    );
    const exported = buildDps({ ...exportInput, layout: NT009 }).xml;
    expect(validateDpsXml(exported, NT009)).toEqual({ valid: true });
    expect(exported).toMatch(/<tpMoeda>\d{3}<\/tpMoeda><vFatura>[\d.]+<\/vFatura><mecAFComexP>/);
    expect(exported).not.toContain("<vServMoeda>");
    // O leiaute de produção não muda: indDest segue no IBSCBS, vServMoeda no comExt.
    expect(buildDps(exportInput).xml).toContain("<vServMoeda>");
    expect(buildDps(nationalInput).xml).not.toContain("<indDest>");
  });

  it("o que só o XSD pega vira DPS_SCHEMA_INVALID na montagem, com o elemento", () => {
    const longa = { ...nationalInput.serv, xDescServ: "a".repeat(2001) };
    let error: unknown;
    try {
      buildDps({ ...nationalInput, serv: longa });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(NfseError);
    expect((error as NfseError).code).toBe("DPS_SCHEMA_INVALID");
    expect((error as NfseError).message).toMatch(/xDescServ/);
    // TSString: sem espaço nas pontas.
    const toma = { ...(nationalInput.toma as TomaNacional), xBairro: " Centro" };
    expect(code(() => buildDps({ ...nationalInput, toma }))).toBe("DPS_SCHEMA_INVALID");
  });

  it("nacional.issue não transmite DPS fora do XSD", async () => {
    let calls = 0;
    const outcome = await nacional.issue(
      { dps: { ...nationalInput, serv: { ...nationalInput.serv, xDescServ: "a".repeat(2001) } } },
      {
        signer: signerKeys(),
        target: { id: "sefin-nacional", environment: "producao-restrita" },
        transport: async () => {
          calls++;
          return { status: 500, body: "" };
        },
      },
    );
    expect(outcome).toMatchObject({ kind: "definitive", code: "DPS_SCHEMA_INVALID", sent: false });
    expect(calls).toBe(0);
  });
});

describe("pedido de registro de evento no XSD oficial", () => {
  it("cancelamento passa sem assinatura e assinado", () => {
    const built = buildCancelEvent(cancelInput);
    expect(validatePedRegEventoXml(built.xml)).toEqual({ valid: true });
    for (const policy of ["rsa-sha256", "rsa-sha1"] as const)
      expect(validatePedRegEventoXml(signEvent(built, signerKeys(), policy))).toEqual({
        valid: true,
      });
  });
});
