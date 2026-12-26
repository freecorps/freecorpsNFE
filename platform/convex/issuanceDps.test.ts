import { describe, expect, it, vi } from "vite-plus/test";
import { api, internal } from "./_generated/api";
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
import { buildDps, validateDpsXml } from "../../packages/fiscal-nfse/src/index";
import { approxTaxAmount, dpsInputOf, type FrozenSnapshot } from "./lib/issuanceDps";
import {
  PRODREST,
  fixture,
  type Fixture,
  nationalTaker,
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
 * Approximate taxes (Lei 12.741, #476): federal and state percentages of the activity, turned
 * into `vTotTribFed` and `vTotTribEst` over `vServ`; the municipal one becomes `vTotTribMun` only
 * in a domestic note without an ISS amount. The percentages are synthetic.
 */
describe("tributos aproximados pelo percentual da atividade", () => {
  const snapshotOf = (f: Fixture, id: string) =>
    f.t.run(async (ctx) => {
      const row = await ctx.db.get("issuances", id as Id<"issuances">);
      return JSON.parse(row!.snapshot) as FrozenSnapshot;
    });

  const withRates = {
    ...softwareLicense,
    approxTaxRates: { federal: "3.45", state: "1.10", municipal: "2.01" },
  };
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

  it("leva o percentual municipal quando a nota nacional do Simples não tem alíquota de ISS", async () => {
    const f = await fixture(platformTest(), {
      profile: { opSimpNac: 3, regApTribSN: 1, activities: [withRates] },
    });
    const accepted = await request(f, "simples", domestic({ issRate: undefined }));
    await drive(f.t, accepted.issuance.operationId);
    const [dps] = await xmlOf(f.t, accepted.issuance.id as Id<"issuances">, "dps");
    expect(dps).toContain(totals("34.50", "11.00", "20.10"));
    expect(dps).not.toContain("<pAliq>");
    expect(validateDpsXml(dps!, PRODREST)).toEqual({ valid: true });
    // An ISS that rounds to zero is still the ISS of the note.
    const frozen = await snapshotOf(f, accepted.issuance.id);
    const zeroIss = { ...frozen, iss: { ...frozen.iss, rate: "0.0100", amount: "0.00" } };
    expect(dpsInputOf(zeroIss, null).valores.vTotTribMun).toBe("0.00");
  });
});

/**
 * CNPJ with letters (#1374): the layout of the route decides at acceptance. `producao` is in
 * `issuanceReadiness.test.ts`, the issuer's whole cycle in `issuanceDocument.test.ts`.
 */
describe("CNPJ com letras pelo leiaute da rota", () => {
  const LETTERED = "12ABC345000188";
  const lettered = { ...nationalTaker, document: LETTERED };

  it("a Sefin da restrita aceita o tomador, e a DPS cabe no XSD dela", async () => {
    const f = await fixture();
    const { issuance } = await request(f, "a", domestic({ taker: lettered }));
    expect((await drive(f.t, issuance.operationId)).state).toBe("succeeded");
    const [dps] = await xmlOf(f.t, issuance.id as Id<"issuances">, "dps");
    expect(dps).toContain(`<toma><CNPJ>${LETTERED}</CNPJ>`);
    expect(validateDpsXml(dps!, PRODREST)).toEqual({ valid: true });
  });

  it("Campinas usa o leiaute de produção também na homologação: recusa sem reservar", async () => {
    const f = await fixture(platformTest(), { profile: campinasProfile() });
    const taker = { ...campinasTaker, document: LETTERED };
    await expect(request(f, "tomador", domestic({ taker, issRate: "2" }))).rejects.toMatchObject({
      data: { code: "ISSUANCE_TAKER_CNPJ_UNSUPPORTED", field: "taker.document" },
    });
    await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj: LETTERED }));
    await expect(
      request(f, "prestador", domestic({ taker: campinasTaker, issRate: "2" })),
    ).rejects.toMatchObject({ data: { code: "ISSUANCE_ISSUER_CNPJ_UNSUPPORTED" } });
    const rows = await f.t.run(async (ctx) => [
      ...(await ctx.db.query("dpsSequences").collect()),
      ...(await ctx.db.query("operations").collect()),
      ...(await ctx.db.query("issuances").collect()),
    ]);
    expect(rows).toEqual([]);
  });

  it("a prova da distribuição reconhece a nota do site pelo Id da DPS com letras", async () => {
    const f = await fixture();
    await f.t.run((ctx) => ctx.db.patch("companies", f.scope.companyId, { cnpj: LETTERED }));
    const { issuance } = await request(f, "a", domestic());
    const accessKey = `354780922${LETTERED}${"0".repeat(27)}`;
    await f.t.run((ctx) =>
      ctx.db.patch("issuances", issuance.id as Id<"issuances">, {
        environment: "production",
        accessKey,
      }),
    );
    expect(
      await f.t.query(internal.certificateUse.probeIssuedHere, {
        companyId: f.scope.companyId,
        notes: [
          { dpsId: issuance.dpsId, accessKey },
          { dpsId: issuance.dpsId.toLowerCase(), accessKey },
        ],
      }),
    ).toEqual([true, false]);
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

describe("e-mail do prestador e número inicial", () => {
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
