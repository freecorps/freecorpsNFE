import { describe, expect, it, vi } from "vite-plus/test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  platformTest,
  softwareLicense,
  usePlatformEnvironment,
  type ProfileFields,
} from "../../tests/helpers/platform";
import type { IssuanceInput } from "./lib/issuanceValues";
// Same source module the platform resolves under test (vite.config.ts aliases the
// workspace packages to src), so the XSD catalog is registered once.
import { COM_EXT_DEFAULTS, buildDps, validateDpsXml } from "../../packages/fiscal-nfse/src/index";
import { approxTaxAmount, dpsInputOf, type FrozenSnapshot } from "./lib/issuanceDps";
import { COM_EXT_CHOICES, COM_EXT_DEFAULT_CODES, COM_EXT_FIELDS } from "./lib/nfseProfileRules";
import {
  PRODREST,
  fixture,
  type Fixture,
  domestic,
  exported,
  code,
  request,
  view,
  drive,
  xmlOf,
  campinasProfile,
  campinasTaker,
} from "../../tests/helpers/issuance";

/**
 * What the DPS carries: the IBSCBS group, a taker abroad, the provider's e-mail and first number.
 * Every company, CNPJ, CPF and taker is synthetic; nothing here reaches a tax authority, so
 * nothing here proves an authorization.
 */
const NOW = Date.UTC(2026, 9, 8, 15); // Thursday, 08/10/2026 12:00 in Brasília

usePlatformEnvironment({
  siteUrl: "http://localhost:5199",
  convexSiteUrl: "http://127.0.0.1:3257",
  secret: "synthetic-issuance",
  now: NOW,
});

/**
 * Group IBSCBS by regime, subitem and taxable event (Ato Conjunto RFB/CGIBS 4/2026, #338), on
 * any target. The classification codes are synthetic, the ones of the legacy homolog test.
 */
describe("grupo IBSCBS pelo Ato Conjunto 4/2026", () => {
  const IBS_CBS = { cIndOp: "100501", cst: "000", cClassTrib: "000001" };
  /** Subitem 17.01: alínea "d", from 01/10/2026 for the non-opting provider. */
  const consulting = {
    code: "consultoria",
    label: "Consultoria empresarial",
    cnae: "7020400",
    lc116Item: "17.01",
    cTribNac: "170101",
    nbs: "115011000",
  };
  const classified = (overrides: ProfileFields = {}): ProfileFields => ({
    activities: [
      { ...softwareLicense, ibsCbs: IBS_CBS },
      { ...consulting, ibsCbs: IBS_CBS },
    ],
    ...overrides,
  });
  const GROUP =
    /<IBSCBS><finNFSe>0<\/finNFSe><cIndOp>100501<\/cIndOp><indDest>0<\/indDest><valores><trib><gIBSCBS><CST>000<\/CST><cClassTrib>000001<\/cClassTrib><\/gIBSCBS><\/trib><\/valores><\/IBSCBS><\/infDPS>/;
  /** The Sefin (tpAmb 2) gets the NT 009 shape: finNFSe left for infDPS, CST and cClassTrib in trib. */
  // Sefin restrita (pacote de 24/11/2026): indDest sai do grupo e vai depois de toma.
  const SEFIN_GROUP =
    /<\/toma><indDest>0<\/indDest><serv>.*<IBSCBS><cIndOp>100501<\/cIndOp><valores><trib><CST>000<\/CST><cClassTrib>000001<\/cClassTrib><\/trib><\/valores><\/IBSCBS><\/infDPS>/;
  type Frozen = { ibsCbsGroup?: { required: boolean; ruleId: string }; dCompet: string };
  const frozenOf = (f: Fixture, id: string) =>
    f.t.run(async (ctx) => {
      const row = await ctx.db.get("issuances", id as Id<"issuances">);
      return JSON.parse(row!.snapshot) as Frozen;
    });
  /** Accepts, runs on the simulator and returns the DPS (checked against the XSD) and decision. */
  async function issued(f: Fixture, key: string, input: IssuanceInput) {
    const accepted = await request(f, key, input);
    await drive(f.t, accepted.issuance.operationId);
    const done = await view(f, accepted.issuance.id);
    expect(done.state).toBe("authorized");
    const [dps] = await xmlOf(f.t, done.id, "dps");
    expect(validateDpsXml(dps!, done.target === "campinas-adn" ? undefined : PRODREST)).toEqual({
      valid: true,
    });
    return {
      target: done.target,
      dps: dps!,
      group: (await frozenOf(f, done.id)).ibsCbsGroup,
    };
  }
  const sequences = (f: Fixture) => f.t.run((ctx) => ctx.db.query("dpsSequences").collect());

  it('não optante na Sefin, alínea "d": o grupo segue o fato gerador (dCompet) desde 01/10/2026', async () => {
    const f = await fixture(platformTest(), { profile: classified() });
    // Issued on 01/10 for September: the taxable event is before the obligation.
    const september = await issued(
      f,
      "setembro",
      domestic({ activityCode: "consultoria", competence: "2026-09", issueDate: "2026-10-01" }),
    );
    expect(september.target).toBe("sefin-nacional");
    expect(september.dps).toContain("<dCompet>2026-09-30</dCompet>");
    expect(september.dps).not.toContain("<IBSCBS>");
    expect(september.group).toEqual({ required: false, ruleId: "ato4-iii-d" });
    const october = await issued(
      f,
      "outubro",
      domestic({ activityCode: "consultoria", competence: "2026-10", issueDate: "2026-10-01" }),
    );
    expect(october.dps).toContain("<dCompet>2026-10-01</dCompet>");
    expect(october.dps).toMatch(SEFIN_GROUP);
    expect(october.group).toEqual({ required: true, ruleId: "ato4-iii-d" });
    // Only the group: what is of the Campinas channel stays out of the Sefin.
    for (const piece of ["<cTribMun>", "<IM>", "<dest>"]) expect(october.dps).not.toContain(piece);
  });

  it('não optante na Sefin, alínea "b": o 1.05 leva o grupo só desde 01/03/2027 (Ato 7/2026)', async () => {
    vi.setSystemTime(Date.UTC(2027, 2, 1, 15)); // 01/03/2027 12:00 in Brasília
    const f = await fixture(platformTest(), { profile: classified() });
    // December 2026 was the original date of the alínea "b"; the Ato 7/2026 moved it.
    const december = await issued(
      f,
      "dezembro",
      domestic({ competence: "2026-12", issueDate: "2027-01-04" }),
    );
    expect(december.dps).toContain("<dCompet>2026-12-31</dCompet>");
    expect(december.dps).not.toContain("<IBSCBS>");
    expect(december.group).toEqual({ required: false, ruleId: "ato4-iii-b" });
    const february = await issued(
      f,
      "fevereiro",
      domestic({ competence: "2027-02", issueDate: "2027-03-01" }),
    );
    expect(february.dps).toContain("<dCompet>2027-02-28</dCompet>");
    expect(february.dps).not.toContain("<IBSCBS>");
    const march = await issued(f, "marco", domestic({ competence: "2027-03" }));
    expect(march.dps).toContain("<dCompet>2027-03-01</dCompet>");
    expect(march.dps).toMatch(SEFIN_GROUP);
    expect(march.group).toEqual({ required: true, ruleId: "ato4-iii-b" });
  });

  it("recusa sem a classificação IBS/CBS só quando o grupo é obrigatório, antes de reservar número", async () => {
    const f = await fixture(platformTest(), {
      profile: { activities: [softwareLicense, consulting] },
    });
    await expect(
      request(f, "a", domestic({ activityCode: "consultoria", issueDate: "2026-10-01" })),
    ).rejects.toMatchObject({
      data: {
        code: "NFSE_ROUTE_PROFILE_INCOMPLETE",
        missing: ["ibsCbs"],
        message: expect.stringMatching(
          /fato gerador desde 01\/10\/2026.*classificação IBS\/CBS da atividade/,
        ),
      },
    });
    expect(await sequences(f)).toEqual([]);
    // Before the obligation, the same profile still issues, without the group.
    const september = domestic({
      activityCode: "consultoria",
      competence: "2026-09",
      issueDate: "2026-10-01",
    });
    expect((await request(f, "b", september)).issuance.target).toBe("sefin-nacional");
    expect((await request(f, "c", domestic())).issuance.target).toBe("sefin-nacional");
  });

  it("exportação com o grupo obrigatório é recusada com código próprio, sem reservar número", async () => {
    const refused = { data: { code: "ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED" } };
    const sefin = await fixture(platformTest(), { profile: classified() });
    await expect(
      request(sefin, "a", exported({ activityCode: "consultoria" })),
    ).rejects.toMatchObject(refused);
    // The Campinas channel of the non-opting provider too: its domestic classification would go.
    const campinas = await fixture(platformTest(), {
      profile: campinasProfile({
        activities: [{ ...consulting, cTribMun: "001", ibsCbs: IBS_CBS }],
      }),
    });
    await expect(
      request(campinas, "a", exported({ activityCode: "consultoria" })),
    ).rejects.toMatchObject(refused);
    // Without the classification the answer is the same: no profile change would make it issue.
    const bare = await fixture(platformTest(), {
      profile: { activities: [softwareLicense, consulting] },
    });
    await expect(
      request(bare, "a", exported({ activityCode: "consultoria" })),
    ).rejects.toMatchObject(refused);
    for (const f of [sefin, campinas, bare]) expect(await sequences(f)).toEqual([]);
    // Subitem 1.05 before 01/03/2027 (Ato 7/2026): the export still goes, without the group,
    // also in December 2026, the original date of the alínea "b".
    const licence = await issued(sefin, "b", exported());
    expect(licence.dps).not.toContain("<IBSCBS>");
    vi.setSystemTime(Date.UTC(2026, 11, 2, 15));
    const december = await issued(
      await fixture(platformTest(), { profile: classified() }),
      "c",
      exported({ issueDate: "2026-12-01", competence: "2026-12" }),
    );
    expect(december.dps).not.toContain("<IBSCBS>");
    expect(december.group).toEqual({ required: false, ruleId: "ato4-iii-b" });
    vi.setSystemTime(Date.UTC(2027, 2, 2, 15));
    const march = await fixture(platformTest(), { profile: classified() });
    await expect(
      request(march, "a", exported({ issueDate: "2027-03-01", competence: "2027-03" })),
    ).rejects.toMatchObject(refused);
    expect(await sequences(march)).toEqual([]);
  });

  it("Simples de Campinas exporta pela Sefin em 28/11/2026, sem o grupo; o 1.05 só é alcançado em 03/2027", async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 28, 15)); // Saturday 28/11/2026 12:00 in Brasília
    const f = await fixture(platformTest(), {
      profile: campinasProfile({ opSimpNac: 3, regApTribSN: 1 }),
    });
    const exportation = await issued(
      f,
      "exportacao",
      exported({ issueDate: "2026-11-28", competence: "2026-11" }),
    );
    expect(exportation.target).toBe("sefin-nacional");
    expect(exportation.dps).toContain("<tribISSQN>3</tribISSQN>");
    for (const piece of ["<IBSCBS>", "<cTribMun>", "<IM>"])
      expect(exportation.dps).not.toContain(piece);
    expect(exportation.group).toEqual({ required: false, ruleId: "ato4-simples-ii" });
    // MEI is Simples too: the same answer for the last day of 2026.
    vi.setSystemTime(Date.UTC(2026, 11, 31, 15));
    const mei = await fixture(platformTest(), { profile: { opSimpNac: 2 } });
    const last = await issued(
      mei,
      "mei",
      exported({ issueDate: "2026-12-31", competence: "2026-12" }),
    );
    expect(last.group).toEqual({ required: false, ruleId: "ato4-simples-ii" });
    // From 01/01/2027 the Simples has the group required for the subitens outside the alíneas
    // "b" and "c" (§ 1º, I, as amended by the Ato 7/2026): no export of a consultancy, and the
    // profile needs the classification for a domestic one. The 1.05 still exports without it.
    vi.setSystemTime(Date.UTC(2027, 0, 4, 15));
    const mei2027 = await fixture(platformTest(), {
      profile: { opSimpNac: 2, activities: [softwareLicense, consulting] },
    });
    await expect(
      request(
        mei2027,
        "a",
        exported({ activityCode: "consultoria", issueDate: "2027-01-04", competence: "2027-01" }),
      ),
    ).rejects.toMatchObject({ data: { code: "ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED" } });
    await expect(
      request(
        mei2027,
        "b",
        domestic({ activityCode: "consultoria", competence: "2027-01", issRate: undefined }),
      ),
    ).rejects.toMatchObject({
      data: { code: "NFSE_ROUTE_PROFILE_INCOMPLETE", missing: ["ibsCbs"] },
    });
    const january = await issued(
      mei2027,
      "c",
      exported({ issueDate: "2027-01-04", competence: "2027-01" }),
    );
    expect(january.target).toBe("sefin-nacional");
    expect(january.dps).not.toContain("<IBSCBS>");
    expect(january.group).toEqual({ required: false, ruleId: "ato4-simples-ii" });
    const januaryDomestic = await issued(
      mei2027,
      "d",
      domestic({ competence: "2027-01", issRate: undefined }),
    );
    expect(januaryDomestic.dps).not.toContain("<IBSCBS>");
    expect(januaryDomestic.group).toEqual({ required: false, ruleId: "ato4-simples-ii" });
    // From 01/03/2027 the 1.05 of the Simples has the group required too (§ 1º, II): the export
    // is refused, and the domestic invoice carries the group.
    vi.setSystemTime(Date.UTC(2027, 2, 2, 15));
    const mei2027March = await fixture(platformTest(), { profile: { opSimpNac: 2 } });
    await expect(
      request(mei2027March, "a", exported({ issueDate: "2027-03-01", competence: "2027-03" })),
    ).rejects.toMatchObject({ data: { code: "ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED" } });
    await expect(
      request(mei2027March, "b", domestic({ competence: "2027-03", issRate: undefined })),
    ).rejects.toMatchObject({
      data: { code: "NFSE_ROUTE_PROFILE_INCOMPLETE", missing: ["ibsCbs"] },
    });
    expect(await sequences(mei2027March)).toEqual([]);
    const simples2027 = await fixture(platformTest(), {
      profile: campinasProfile({ opSimpNac: 3, regApTribSN: 1 }),
    });
    const domestic2027 = await issued(
      simples2027,
      "nacional-2027",
      domestic({ competence: "2027-03", issRate: undefined }),
    );
    expect(domestic2027.dps).toMatch(SEFIN_GROUP);
    expect(domestic2027.group).toEqual({ required: true, ruleId: "ato4-simples-ii" });
  });

  it("no canal de Campinas o grupo vai antes do Ato, pelo validador da IMA, e a decisão é congelada", async () => {
    const f = await fixture(platformTest(), {
      profile: campinasProfile({
        activities: [
          { ...softwareLicense, cTribMun: "001", ibsCbs: IBS_CBS },
          { ...consulting, cTribMun: "001", ibsCbs: IBS_CBS },
        ],
      }),
    });
    const licence = await issued(f, "a", domestic({ taker: campinasTaker, issRate: "2" }));
    expect(licence.target).toBe("campinas-adn");
    expect(licence.dps).toMatch(GROUP);
    expect(licence.group).toEqual({ required: true, ruleId: "campinas-ima" });
    const consultancy = await issued(
      f,
      "b",
      domestic({ activityCode: "consultoria", taker: campinasTaker, issRate: "2" }),
    );
    expect(consultancy.group).toEqual({ required: true, ruleId: "ato4-iii-d" });
    // The Simples in October (C5) exports through the IMA as before: the group goes with the
    // activity's classification, the case of the E0187 of 09/10 (ISSUANCE.md, #336).
    const simples = await fixture(platformTest(), {
      profile: campinasProfile({ opSimpNac: 3, regApTribSN: 1 }),
    });
    const exportation = await issued(simples, "c", exported());
    expect(exportation.target).toBe("campinas-adn");
    expect(exportation.dps).toMatch(GROUP);
    expect(exportation.group).toEqual({ required: true, ruleId: "campinas-ima" });
  });

  it("snapshot congelado sem a decisão (antes da #338) monta a DPS como na época", async () => {
    const forget = (f: Fixture, id: string) =>
      f.t.run(async (ctx) => {
        const row = (await ctx.db.get("issuances", id as Id<"issuances">))!;
        const { ibsCbsGroup: _decision, ...old } = JSON.parse(row.snapshot) as Frozen;
        await ctx.db.patch("issuances", row._id, { snapshot: JSON.stringify(old) });
      });
    // Sefin: the old rule had no group, even where the Ato now requires it.
    const sefin = await fixture(platformTest(), { profile: classified() });
    const october = await request(sefin, "a", domestic({ activityCode: "consultoria" }));
    expect((await frozenOf(sefin, october.issuance.id)).ibsCbsGroup?.required).toBe(true);
    await forget(sefin, october.issuance.id);
    await drive(sefin.t, october.issuance.operationId);
    const [old] = await xmlOf(sefin.t, october.issuance.id as Id<"issuances">, "dps");
    expect(old).not.toContain("<IBSCBS>");
    expect(validateDpsXml(old!, PRODREST)).toEqual({ valid: true });
    // Campinas: the old rule already sent it.
    const campinas = await fixture(platformTest(), { profile: campinasProfile() });
    const ima = await request(campinas, "a", domestic({ taker: campinasTaker, issRate: "2" }));
    await forget(campinas, ima.issuance.id);
    await drive(campinas.t, ima.issuance.operationId);
    const [kept] = await xmlOf(campinas.t, ima.issuance.id as Id<"issuances">, "dps");
    expect(kept).toMatch(GROUP);
  });
});

/**
 * `cTribMun` at the Sefin Nacional (#370): the activity may ask for it, as the accountant's export
 * note of 08/12/2026 carries it; without that, the Sefin never gets it. The code is synthetic.
 */
describe("cTribMun na Sefin Nacional, pela atividade", () => {
  const atSefin = { ...softwareLicense, cTribMun: "001", cTribMunAtSefin: true };
  const C_SERV = /<cServ><cTribNac>010501<\/cTribNac><cTribMun>001<\/cTribMun>/;
  const snapshotOf = (f: Fixture, id: string) =>
    f.t.run(async (ctx) => {
      const row = await ctx.db.get("issuances", id as Id<"issuances">);
      return JSON.parse(row!.snapshot) as FrozenSnapshot;
    });
  async function dpsOf(f: Fixture, key: string, input: IssuanceInput) {
    const accepted = await request(f, key, input);
    await drive(f.t, accepted.issuance.operationId);
    const done = await view(f, accepted.issuance.id);
    expect(done.state).toBe("authorized");
    expect(done.target).toBe("sefin-nacional");
    const [dps] = await xmlOf(f.t, done.id, "dps");
    return { id: done.id, dps: dps!, brl: done.serviceBrl ?? done.exchange!.brlAmount };
  }

  it("leva o cTribMun à Sefin, na nacional e na exportação, nos XSD da restrita e de produção", async () => {
    const f = await fixture(platformTest(), { profile: { activities: [atSefin] } });
    for (const [key, input] of [
      ["nacional", domestic()],
      ["exportacao", exported()],
    ] as const) {
      const { id, dps, brl } = await dpsOf(f, key, input);
      expect(dps, key).toMatch(C_SERV);
      expect(validateDpsXml(dps, PRODREST), key).toEqual({ valid: true });
      // The production layout, from the same frozen snapshot: `buildDps` refuses it off the XSD.
      const production = buildDps(dpsInputOf({ ...(await snapshotOf(f, id)), tpAmb: 1 }, brl));
      expect(production.xml, key).toMatch(C_SERV);
      expect(production.xml, key).toContain("<tpAmb>1</tpAmb>");
      expect(validateDpsXml(production.xml), key).toEqual({ valid: true });
    }
  });

  it("sem a opção, ou aceita antes dela, a DPS da Sefin sai sem cTribMun", async () => {
    const { cTribMunAtSefin: _option, ...withoutOption } = atSefin;
    const f = await fixture(platformTest(), { profile: { activities: [withoutOption] } });
    expect((await dpsOf(f, "sem-opcao", domestic())).dps).not.toContain("<cTribMun>");
    // Accepted without the option, built after the profile turned it on: the frozen activity rules.
    const accepted = await request(f, "congelada", exported());
    await f.t.run(async (ctx) => {
      const profile = await ctx.db.query("nfseProfiles").first();
      await ctx.db.patch("nfseProfiles", profile!._id, { activities: [atSefin] });
    });
    await drive(f.t, accepted.issuance.operationId);
    const [frozen] = await xmlOf(f.t, accepted.issuance.id as Id<"issuances">, "dps");
    expect(frozen).not.toContain("<cTribMun>");
    expect(validateDpsXml(frozen!, PRODREST)).toEqual({ valid: true });
  });
});

/**
 * Export options of the activity (#474): the taker's country as the place of supply and no
 * `cPaisResult`, as the accountant's note authorized on 29/11/2026. Nothing here reaches a tax
 * authority.
 */
describe("local da prestação e cPaisResult na exportação, pela atividade", () => {
  const options = { cPaisPrestacaoFromTaker: true, cPaisResultOmitted: true };
  const configured = { ...softwareLicense, ...options };
  const COUNTRY = "<locPrest><cPaisPrestacao>US</cPaisPrestacao></locPrest>";
  const MUNICIPALITY = /<locPrest><cLocPrestacao>\d{7}<\/cLocPrestacao><\/locPrest>/;
  const snapshotOf = (f: Fixture, id: string) =>
    f.t.run(async (ctx) => {
      const row = await ctx.db.get("issuances", id as Id<"issuances">);
      return JSON.parse(row!.snapshot) as FrozenSnapshot;
    });
  async function dpsOf(f: Fixture, key: string, input: IssuanceInput) {
    const accepted = await request(f, key, input);
    await drive(f.t, accepted.issuance.operationId);
    const done = await view(f, accepted.issuance.id);
    expect(done.state, key).toBe("authorized");
    const [dps] = await xmlOf(f.t, done.id, "dps");
    return { id: done.id, dps: dps!, brl: done.serviceBrl ?? done.exchange!.brlAmount };
  }

  it("a exportação leva o país do tomador e omite cPaisResult, nos XSD da restrita e de produção", async () => {
    const f = await fixture(platformTest(), { profile: { activities: [configured] } });
    const { id, dps, brl } = await dpsOf(f, "exportacao", exported());
    expect(dps).toContain(COUNTRY);
    expect(dps).not.toContain("<cLocPrestacao>");
    expect(dps).toContain("<tribISSQN>3</tribISSQN><tpRetISSQN>1</tpRetISSQN>");
    expect(dps).not.toContain("<cPaisResult>");
    expect(validateDpsXml(dps, PRODREST)).toEqual({ valid: true });
    // The production layout, from the same frozen snapshot: `buildDps` refuses it off the XSD.
    const production = buildDps(dpsInputOf({ ...(await snapshotOf(f, id)), tpAmb: 1 }, brl));
    expect(production.xml).toContain(COUNTRY);
    expect(production.xml).not.toContain("<cPaisResult>");
    expect(validateDpsXml(production.xml)).toEqual({ valid: true });
  });

  it("cada opção vale sozinha", async () => {
    const only = (option: keyof typeof options) =>
      fixture(platformTest(), {
        profile: { activities: [{ ...softwareLicense, [option]: true }] },
      });
    const place = await dpsOf(await only("cPaisPrestacaoFromTaker"), "local", exported());
    expect(place.dps).toContain(COUNTRY);
    expect(place.dps).toContain("<tribISSQN>3</tribISSQN><cPaisResult>US</cPaisResult>");
    expect(validateDpsXml(place.dps, PRODREST)).toEqual({ valid: true });
    const result = await dpsOf(await only("cPaisResultOmitted"), "resultado", exported());
    expect(result.dps).toMatch(MUNICIPALITY);
    expect(result.dps).not.toContain("<cPaisResult>");
    expect(validateDpsXml(result.dps, PRODREST)).toEqual({ valid: true });
  });

  it("a nacional ignora as opções", async () => {
    const f = await fixture(platformTest(), { profile: { activities: [configured] } });
    const { dps } = await dpsOf(f, "nacional", domestic());
    expect(dps).toMatch(MUNICIPALITY);
    expect(dps).toContain("<tribISSQN>1</tribISSQN>");
  });

  it("sem as opções, ou aceita antes delas, a exportação sai com o município e cPaisResult", async () => {
    const f = await fixture(platformTest(), { profile: { activities: [softwareLicense] } });
    const plain = await dpsOf(f, "sem-opcoes", exported());
    // Accepted without the options, built after the profile turned them on: the frozen activity.
    const accepted = await request(f, "congelada", exported({ description: "Outra licença" }));
    await f.t.run(async (ctx) => {
      const profile = await ctx.db.query("nfseProfiles").first();
      await ctx.db.patch("nfseProfiles", profile!._id, { activities: [configured] });
    });
    await drive(f.t, accepted.issuance.operationId);
    const [frozen] = await xmlOf(f.t, accepted.issuance.id as Id<"issuances">, "dps");
    for (const [key, dps] of [
      ["sem-opcoes", plain.dps],
      ["congelada", frozen!],
    ] as const) {
      expect(dps, key).toMatch(MUNICIPALITY);
      expect(dps, key).toContain("<tribISSQN>3</tribISSQN><cPaisResult>US</cPaisResult>");
      expect(validateDpsXml(dps, PRODREST), key).toEqual({ valid: true });
    }
  });
});

/**
 * Approximate taxes (Lei 12.741, #476): federal and state percentages of the activity, turned
 * into `vTotTribFed` and `vTotTribEst` over `vServ`. The percentages are synthetic.
 */
describe("tributos aproximados pelo percentual da atividade", () => {
  const withRates = { ...softwareLicense, approxTaxRates: { federal: "3.45", state: "1.10" } };
  const snapshotOf = (f: Fixture, id: string) =>
    f.t.run(async (ctx) => {
      const row = await ctx.db.get("issuances", id as Id<"issuances">);
      return JSON.parse(row!.snapshot) as FrozenSnapshot;
    });
  const totals = (fed: string, est: string, mun: string) =>
    `<vTotTrib><vTotTribFed>${fed}</vTotTribFed><vTotTribEst>${est}</vTotTribEst><vTotTribMun>${mun}</vTotTribMun></vTotTrib>`;

  it("calcula o valor sobre vServ em decimal exato, arredondando o centavo para cima no meio", () => {
    expect(approxTaxAmount("1000.00", "3.45")).toBe("34.50");
    expect(approxTaxAmount("1000.00", "0.00")).toBe("0.00");
    expect(approxTaxAmount("1000.00", "100.00")).toBe("1000.00");
    expect(approxTaxAmount("150.50", "3.00")).toBe("4.52"); // 4.515
    expect(approxTaxAmount("150.10", "3.00")).toBe("4.50"); // 4.503
    expect(approxTaxAmount("0.10", "3.00")).toBe("0.00"); // 0.003
    // The largest service value stays exact to the cent, where a float would not.
    expect(approxTaxAmount("9999999999999.99", "99.99")).toBe("9998999999999.99");
  });

  it("leva os valores à DPS, na nacional e na exportação, nos XSD da restrita e de produção", async () => {
    const f = await fixture(platformTest(), { profile: { activities: [withRates] } });
    for (const [key, input] of [
      ["nacional", domestic()],
      ["exportacao", exported()],
    ] as const) {
      const accepted = await request(f, key, input);
      await drive(f.t, accepted.issuance.operationId);
      const done = await view(f, accepted.issuance.id);
      expect(done.state, key).toBe("authorized");
      const brl = done.serviceBrl ?? done.exchange!.brlAmount;
      const expected = totals(
        approxTaxAmount(brl, "3.45"),
        approxTaxAmount(brl, "1.10"),
        key === "nacional" ? "25.00" : "0.00",
      );
      // The national note of 1000: 3.45% and 1.10% of it.
      if (key === "nacional") expect(expected).toBe(totals("34.50", "11.00", "25.00"));
      const [dps] = await xmlOf(f.t, done.id, "dps");
      expect(dps, key).toContain(expected);
      expect(validateDpsXml(dps!, PRODREST), key).toEqual({ valid: true });
      const production = buildDps(dpsInputOf({ ...(await snapshotOf(f, done.id)), tpAmb: 1 }, brl));
      expect(production.xml, key).toContain(expected);
      expect(validateDpsXml(production.xml), key).toEqual({ valid: true });
    }
  });

  it("sem percentuais, ou aceita antes deles, a DPS sai com 0.00 como antes", async () => {
    const f = await fixture();
    const accepted = await request(f, "sem", domestic());
    await drive(f.t, accepted.issuance.operationId);
    const [plain] = await xmlOf(f.t, accepted.issuance.id as Id<"issuances">, "dps");
    expect(plain).toContain(totals("0.00", "0.00", "25.00"));
    // Accepted without the percentages, built after the profile gained them: the frozen activity.
    const frozen = await request(f, "congelada", exported());
    await f.t.run(async (ctx) => {
      const profile = await ctx.db.query("nfseProfiles").first();
      await ctx.db.patch("nfseProfiles", profile!._id, { activities: [withRates] });
    });
    await drive(f.t, frozen.issuance.operationId);
    const [dps] = await xmlOf(f.t, frozen.issuance.id as Id<"issuances">, "dps");
    expect(dps).toContain(totals("0.00", "0.00", "0.00"));
    expect(validateDpsXml(dps!, PRODREST)).toEqual({ valid: true });
  });
});

/**
 * PIS/COFINS of the activity (`tribFed/piscofins`, #477): only the CST and the retention type,
 * as the accountant's export note of 08/12/2026 (CST 00, no retention). Codes are synthetic.
 */
describe("tribFed com CST e tipo de retenção do PIS/COFINS, pela atividade", () => {
  const withPisCofins = { ...softwareLicense, pisCofins: { cst: "00", tpRetPisCofins: "2" } };
  const TRIB_FED =
    "</tribMun><tribFed><piscofins><CST>00</CST><tpRetPisCofins>2</tpRetPisCofins></piscofins></tribFed><totTrib>";
  const snapshotOf = (f: Fixture, id: string) =>
    f.t.run(async (ctx) => {
      const row = await ctx.db.get("issuances", id as Id<"issuances">);
      return JSON.parse(row!.snapshot) as FrozenSnapshot;
    });
  async function dpsOf(f: Fixture, key: string, input: IssuanceInput) {
    const accepted = await request(f, key, input);
    await drive(f.t, accepted.issuance.operationId);
    const done = await view(f, accepted.issuance.id);
    expect(done.state).toBe("authorized");
    const [dps] = await xmlOf(f.t, done.id, "dps");
    return { id: done.id, dps: dps!, brl: done.serviceBrl ?? done.exchange!.brlAmount };
  }

  it("leva o grupo na nacional e na exportação, nos XSD da restrita e de produção", async () => {
    const f = await fixture(platformTest(), { profile: { activities: [withPisCofins] } });
    for (const [key, input] of [
      ["nacional", domestic()],
      ["exportacao", exported()],
    ] as const) {
      const { id, dps, brl } = await dpsOf(f, key, input);
      expect(dps, key).toContain(TRIB_FED);
      // Only the two elements: no base, rate, amount nor federal retention.
      expect(dps, key).not.toMatch(/vBCPisCofins|pAliqPis|vPis|vCofins|vRetCP|vRetIRRF|vRetCSLL/);
      expect(validateDpsXml(dps, PRODREST), key).toEqual({ valid: true });
      const production = buildDps(dpsInputOf({ ...(await snapshotOf(f, id)), tpAmb: 1 }, brl));
      expect(production.xml, key).toContain(TRIB_FED);
      expect(validateDpsXml(production.xml), key).toEqual({ valid: true });
    }
  });

  it("o canal de Campinas também o recebe, no XSD de produção, antes do IBSCBS", async () => {
    const f = await fixture(platformTest(), {
      profile: campinasProfile({
        activities: [
          {
            ...withPisCofins,
            cTribMun: "001",
            ibsCbs: { cIndOp: "100501", cst: "000", cClassTrib: "000001" },
          },
        ],
      }),
    });
    const accepted = await request(f, "ima", domestic({ taker: campinasTaker, issRate: "2" }));
    await drive(f.t, accepted.issuance.operationId);
    const done = await view(f, accepted.issuance.id);
    expect(done.target).toBe("campinas-adn");
    const [dps] = await xmlOf(f.t, done.id, "dps");
    expect(dps).toContain(TRIB_FED);
    expect(dps!.indexOf("<tribFed>")).toBeLessThan(dps!.indexOf("<IBSCBS>"));
    expect(validateDpsXml(dps!)).toEqual({ valid: true });
  });

  it("sem tipo de retenção, o grupo leva só o CST", async () => {
    const f = await fixture(platformTest(), {
      profile: { activities: [{ ...softwareLicense, pisCofins: { cst: "00" } }] },
    });
    const { dps } = await dpsOf(f, "so-cst", exported());
    expect(dps).toContain("<tribFed><piscofins><CST>00</CST></piscofins></tribFed>");
    expect(validateDpsXml(dps, PRODREST)).toEqual({ valid: true });
  });

  it("sem CST, ou aceita antes dele, a DPS sai sem tribFed", async () => {
    const f = await fixture(platformTest(), { profile: { activities: [softwareLicense] } });
    expect((await dpsOf(f, "sem-cst", domestic())).dps).not.toContain("<tribFed>");
    // Accepted without it, built after the profile gained it: the frozen activity rules.
    const accepted = await request(f, "congelada", exported());
    await f.t.run(async (ctx) => {
      const profile = await ctx.db.query("nfseProfiles").first();
      await ctx.db.patch("nfseProfiles", profile!._id, { activities: [withPisCofins] });
    });
    await drive(f.t, accepted.issuance.operationId);
    const [frozen] = await xmlOf(f.t, accepted.issuance.id as Id<"issuances">, "dps");
    expect(frozen).not.toContain("<tribFed>");
    expect(validateDpsXml(frozen!, PRODREST)).toEqual({ valid: true });
  });
});

/**
 * Address complement of the taker (`xCpl`, #473): a request field, national and abroad. The
 * complement is synthetic; nothing here reaches a tax authority.
 */
describe("complemento do endereço do tomador (xCpl)", () => {
  const withComplement = (input: IssuanceInput, complement: string | undefined): IssuanceInput =>
    ({
      ...input,
      taker: { ...input.taker, address: { ...input.taker.address, complement } },
    }) as IssuanceInput;
  const snapshotOf = (f: Fixture, id: string) =>
    f.t.run(async (ctx) => {
      const row = await ctx.db.get("issuances", id as Id<"issuances">);
      return JSON.parse(row!.snapshot) as FrozenSnapshot;
    });

  it("leva o xCpl entre nro e xBairro, na nacional e na exportação, nos XSD da restrita e de produção", async () => {
    const f = await fixture();
    for (const [key, input, expected] of [
      ["nacional", withComplement(domestic(), " Sala 12 "), "Sala 12"],
      ["exportacao", withComplement(exported(), "Suite 400"), "Suite 400"],
    ] as const) {
      const accepted = await request(f, key, input);
      await drive(f.t, accepted.issuance.operationId);
      const done = await view(f, accepted.issuance.id);
      expect(done.state, key).toBe("authorized");
      const [dps] = await xmlOf(f.t, done.id, "dps");
      expect(dps, key).toMatch(new RegExp(`</nro><xCpl>${expected}</xCpl><xBairro>`));
      expect(validateDpsXml(dps!, PRODREST), key).toEqual({ valid: true });
      const brl = done.serviceBrl ?? done.exchange!.brlAmount;
      const production = buildDps(dpsInputOf({ ...(await snapshotOf(f, done.id)), tpAmb: 1 }, brl));
      expect(production.xml, key).toContain(`<xCpl>${expected}</xCpl>`);
      expect(validateDpsXml(production.xml), key).toEqual({ valid: true });
      // The same key with the same request is the same issuance.
      expect((await request(f, key, input)).reused, key).toBe(true);
    }
  });

  it("sem complemento, ou em branco, o snapshot e a DPS saem como antes", async () => {
    const f = await fixture();
    for (const [key, input] of [
      ["sem", domestic()],
      ["branco", withComplement(domestic(), "   ")],
      ["exterior", exported()],
    ] as const) {
      const accepted = await request(f, key, input);
      expect(JSON.stringify((await snapshotOf(f, accepted.issuance.id)).taker), key).not.toContain(
        "complement",
      );
      await drive(f.t, accepted.issuance.operationId);
      const [dps] = await xmlOf(f.t, accepted.issuance.id as Id<"issuances">, "dps");
      expect(dps, key).not.toContain("<xCpl>");
    }
  });

  it("recusa complemento acima de 156 caracteres antes de reservar número", async () => {
    const f = await fixture();
    for (const input of [domestic(), exported()]) {
      await expect(
        request(f, crypto.randomUUID(), withComplement(input, "a".repeat(157))),
      ).rejects.toMatchObject({
        data: { code: "ISSUANCE_FIELD_INVALID", field: "taker.address.complement" },
      });
    }
    expect(await f.t.run((ctx) => ctx.db.query("issuances").collect())).toEqual([]);
    expect(await f.t.run((ctx) => ctx.db.query("dpsSequences").collect())).toEqual([]);
    const fits = await request(f, "cabe", withComplement(domestic(), "a".repeat(156)));
    expect(fits.reused).toBe(false);
  });
});

/**
 * Export group `comExt` chosen by the activity (#370). The codes are the layout's; the
 * combination is synthetic, and none of it reaches a tax authority.
 */
describe("grupo comExt pela atividade", () => {
  const chosen = {
    mdPrestacao: 4,
    vincPrest: 3,
    mecAFComexP: "02",
    mecAFComexT: "24",
    movTempBens: 1,
    mdic: 1,
  };
  const configured = { ...softwareLicense, comExt: chosen };
  /** The group of the DPS, either layout (`vServMoeda` or `vFatura` after `tpMoeda`). */
  const groupOf = (c: typeof chosen) =>
    new RegExp(
      `<comExt><mdPrestacao>${c.mdPrestacao}</mdPrestacao><vincPrest>${c.vincPrest}</vincPrest><tpMoeda>220</tpMoeda><v(?:ServMoeda|Fatura)>[\\d.]+</v(?:ServMoeda|Fatura)><mecAFComexP>${c.mecAFComexP}</mecAFComexP><mecAFComexT>${c.mecAFComexT}</mecAFComexT><movTempBens>${c.movTempBens}</movTempBens><mdic>${c.mdic}</mdic></comExt>`,
    );
  const DEFAULT_GROUP = groupOf({
    mdPrestacao: 1,
    vincPrest: 0,
    mecAFComexP: "01",
    mecAFComexT: "01",
    movTempBens: 1,
    mdic: 0,
  });
  const snapshotOf = (f: Fixture, id: string) =>
    f.t.run(async (ctx) => {
      const row = await ctx.db.get("issuances", id as Id<"issuances">);
      return JSON.parse(row!.snapshot) as FrozenSnapshot;
    });
  async function issued(f: Fixture, key: string, input: IssuanceInput) {
    const accepted = await request(f, key, input);
    await drive(f.t, accepted.issuance.operationId);
    const done = await view(f, accepted.issuance.id);
    expect(done.state, key).toBe("authorized");
    const [dps] = await xmlOf(f.t, done.id, "dps");
    return { id: done.id, dps: dps!, brl: done.serviceBrl ?? done.exchange!.brlAmount };
  }

  it("leva os códigos da atividade à exportação, nos XSD da restrita e de produção; a nacional ignora", async () => {
    const f = await fixture(platformTest(), { profile: { activities: [configured] } });
    const { id, dps, brl } = await issued(f, "exportacao", exported());
    expect(dps).toMatch(groupOf(chosen));
    expect(validateDpsXml(dps, PRODREST)).toEqual({ valid: true });
    // The production layout, from the same frozen snapshot: `buildDps` refuses it off the XSD.
    const production = buildDps(dpsInputOf({ ...(await snapshotOf(f, id)), tpAmb: 1 }, brl));
    expect(production.xml).toMatch(groupOf(chosen));
    expect(production.xml).toContain("<tpAmb>1</tpAmb>");
    expect((await issued(f, "nacional", domestic())).dps).not.toContain("<comExt>");
  });

  it("cada código aceito pelo perfil passa nos dois XSD", async () => {
    const f = await fixture();
    const { id, brl } = await issued(f, "base", exported());
    const base = await snapshotOf(f, id);
    for (const field of COM_EXT_FIELDS)
      for (const code of Object.keys(COM_EXT_CHOICES[field])) {
        const value = typeof chosen[field] === "number" ? Number(code) : code;
        const comExt = { ...chosen, [field]: value };
        const snapshot = { ...base, activity: { ...base.activity, comExt } };
        for (const tpAmb of [1, 2] as const) {
          // `buildDps` asserts the layout of the target: production (1) or restricted (2).
          const built = buildDps(dpsInputOf({ ...snapshot, tpAmb }, brl));
          expect(built.xml, `${field} ${code} tpAmb ${tpAmb}`).toMatch(groupOf(comExt));
        }
      }
  });

  it("sem configuração, ou aceita antes dela, a exportação sai com os padrões", async () => {
    const f = await fixture();
    expect((await issued(f, "sem-configuracao", exported())).dps).toMatch(DEFAULT_GROUP);
    // Accepted with the defaults, built after the profile changed the group: the frozen activity rules.
    const accepted = await request(f, "congelada", exported());
    await f.t.run(async (ctx) => {
      const profile = await ctx.db.query("nfseProfiles").first();
      await ctx.db.patch("nfseProfiles", profile!._id, { activities: [configured] });
    });
    await drive(f.t, accepted.issuance.operationId);
    const [frozen] = await xmlOf(f.t, accepted.issuance.id as Id<"issuances">, "dps");
    expect(frozen).toMatch(DEFAULT_GROUP);
    expect(validateDpsXml(frozen!, PRODREST)).toEqual({ valid: true });
  });

  it("os padrões do perfil são os COM_EXT_DEFAULTS do pacote", () => {
    expect(
      Object.fromEntries(COM_EXT_FIELDS.map((field) => [field, String(COM_EXT_DEFAULTS[field])])),
    ).toEqual(COM_EXT_DEFAULT_CODES);
  });
});

describe("endereço do tomador no exterior", () => {
  const foreignTaker = () =>
    exported().taker as Extract<IssuanceInput["taker"], { kind: "foreign" }>;
  it("exige código postal, estado, logradouro, número e bairro, com o campo do erro", async () => {
    const f = await fixture();
    for (const field of ["postalCode", "state", "street", "number", "district"] as const) {
      for (const value of [undefined, "", "   "]) {
        const taker = foreignTaker();
        const address = { ...taker.address, [field]: value };
        await expect(
          request(f, crypto.randomUUID(), exported({ taker: { ...taker, address } })),
        ).rejects.toMatchObject({
          data: { code: "ISSUANCE_FIELD_INVALID", field: `taker.address.${field}` },
        });
      }
    }
    expect(await f.t.run((ctx) => ctx.db.query("issuances").collect())).toEqual([]);
  });

  it("aplica os tamanhos do XSD e aceita N/A no bairro", async () => {
    const f = await fixture();
    const limits = { postalCode: 11, city: 60, state: 60, street: 255, number: 60, district: 60 };
    for (const [field, max] of Object.entries(limits)) {
      const taker = foreignTaker();
      const long = { ...taker, address: { ...taker.address, [field]: "a".repeat(max + 1) } };
      await expect(
        request(f, crypto.randomUUID(), exported({ taker: long })),
      ).rejects.toMatchObject({
        data: { code: "ISSUANCE_FIELD_INVALID", field: `taker.address.${field}` },
      });
    }
    const taker = foreignTaker();
    const na = { ...taker, address: { ...taker.address, district: "N/A" } };
    const accepted = await request(f, "na", exported({ taker: na }));
    await drive(f.t, accepted.issuance.operationId);
    expect((await view(f, accepted.issuance.id)).state).toBe("authorized");
  });
});

describe("e-mail do prestador e número inicial", () => {
  it("usa o e-mail do perfil quando o pedido não traz um, e o do pedido quando traz", async () => {
    const f = await fixture(platformTest(), {
      profile: { issuerEmail: "perfil@prestador.example" },
    });
    const { issuerEmail: _email, ...withoutEmail } = domestic();
    const fromProfile = await request(f, "sem-email", withoutEmail);
    const fromRequest = await request(f, "com-email", domestic());
    await drive(f.t, fromProfile.issuance.operationId);
    await drive(f.t, fromRequest.issuance.operationId);
    const [a] = await xmlOf(f.t, fromProfile.issuance.id as Id<"issuances">, "dps");
    const [b] = await xmlOf(f.t, fromRequest.issuance.id as Id<"issuances">, "dps");
    expect(a).toContain("<email>perfil@prestador.example</email>");
    expect(b).toContain("<email>fiscal@prestador.example</email>");
    const none = await fixture();
    expect(await code(request(none, "x", withoutEmail))).toBe("ISSUANCE_ISSUER_EMAIL_REQUIRED");
  });

  it("a primeira emissão usa o número inicial configurado e trava a configuração", async () => {
    const f = await fixture();
    const owner = f.owner;
    const target = { organizationId: f.where.organizationId, companyId: f.where.companyId };
    await owner.mutation(api.nfseProfiles.setDpsStart, {
      ...target,
      environment: "sandbox",
      series: "1",
      start: 1201,
    });
    const first = await request(f, "inicio-1", domestic());
    const second = await request(f, "inicio-2", domestic());
    expect([first.issuance.number, second.issuance.number]).toEqual([1201, 1202]);
    expect(first.issuance.dpsId.endsWith("1201".padStart(15, "0"))).toBe(true);
    expect(
      await code(
        owner.mutation(api.nfseProfiles.setDpsStart, {
          ...target,
          environment: "sandbox",
          series: "1",
          start: 1,
        }),
      ),
    ).toBe("DPS_START_LOCKED");
  });
});
