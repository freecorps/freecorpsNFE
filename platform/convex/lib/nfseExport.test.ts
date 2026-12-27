import { expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import { reportRow, type NfseEntry } from "./nfseExport";

const entry: NfseEntry = {
  issuanceId: "synthetic" as Id<"issuances">,
  state: "authorized",
  cancellation: null,
  stopped: null,
  series: "1",
  number: 1,
  nfseNumber: "42",
  accessKey: null,
  competence: "2026-10",
  issueDate: "2026-10-08",
  currency: "BRL",
  amount: "10.00",
  brl: "10.00",
  chargeReference: null,
  code: null,
  files: [],
  missing: false,
};
const row = (overrides: Partial<NfseEntry>) =>
  reportRow({ ...entry, ...overrides }, true, [], "sandbox");

it.each([
  ["=1+1", "'=1+1"],
  ["+1", "'+1"],
  ["-1+1", "'-1+1"],
  ["@SUM(A1)", "'@SUM(A1)"],
  ["\t=1", "'\t=1"],
  ["\r=1", `"'\r=1"`],
  // Neutralized before it is quoted: the apostrophe stays inside the quotes.
  ['=A("x";1)', `"'=A(""x"";1)"`],
  ["in_1=2", "in_1=2"],
])("a célula de texto %j sai como %j", (reference, cell) => {
  expect(row({ chargeReference: reference })).toContain(`;BRL;10,00;${cell};`);
});

it("decimais saem intactos, inclusive negativos", () => {
  expect(row({ brl: "-1234.50", amount: "-0.01", currency: "USD" })).toContain(
    ";-1234,50;USD;-0,01;",
  );
});
