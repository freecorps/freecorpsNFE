// Datas no Chromium com o fuso emulado longe de Brasília (#577). Pacific/Kiritimati é UTC+14: a
// meia-noite UTC de 01/12 já é 14:00 lá, e 21:00 de 30/11 em Brasília, então qualquer conversão
// pelo fuso do navegador muda o dia. Data fiscal e prazo contratado não podem mudar: o prazo sai no horário de Brasília;
// instante do sistema segue o fuso de quem lê, como frontend.md define.
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";
// Só os tipos: o provider Playwright dá `send` à sessão CDP do `cdp()`.
import type {} from "vite-plus/test/browser-playwright";

type Format = typeof import("./format");
let format: Format;
beforeAll(async () => {
  await cdp().send("Emulation.setTimezoneOverride", { timezoneId: "Pacific/Kiritimati" });
  // Depois do fuso: os formatadores de format.ts resolvem o fuso padrão ao serem criados.
  format = await import("./format");
});
// A página do Chromium é a mesma para os outros arquivos da suíte: o fuso volta ao do sistema.
afterAll(async () => {
  await cdp().send("Emulation.setTimezoneOverride", { timezoneId: "" });
});

const midnightUtc = Date.UTC(2026, 11, 1);

it("data fiscal do XML e competência não mudam com o fuso", () => {
  expect(format.formatIsoDate("2026-11-30T23:30:00-03:00")).toBe("30/11/2026");
  expect(format.formatIsoDate("2026-12-01")).toBe("01/12/2026");
  expect(format.formatCompetence("2026-11")).toBe("11/2026");
  expect(format.formatCompetenceLong("2026-11")).toBe("novembro de 2026");
});

it("vigência e período contratados saem no horário de Brasília, em qualquer fuso", () => {
  expect(format.formatBrasiliaInstant(midnightUtc)).toBe("30/11/2026 às 21:00");
});

it("o dia civil de Brasília não muda com o fuso", () => {
  // 01/12 às 02:00 UTC ainda é 30/11 em Brasília, e já é 01/12 em Kiritimati.
  expect(format.todayInBrasilia(Date.UTC(2026, 11, 1, 2))).toBe("2026-11-30");
});
