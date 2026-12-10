import { expect, it } from "vite-plus/test";
import { sampleValue, type Sample } from "./metric-value";

it("conta as métricas de tempo a partir da âncora, sem voltar atrás (#571)", () => {
  const at = Date.UTC(2026, 11, 10, 12);
  const queue: Sample = {
    kind: "queue",
    value: 120_000,
    capped: false,
    target: "op",
    anchor: at - 120_000,
  };
  // Ten minutes after the evaluation, the queue is ten minutes older without a new row.
  expect(sampleValue(queue, at + 600_000)).toBe(720_000);
  // A clock behind the server's never shows less than was measured.
  expect(sampleValue(queue, at - 60_000)).toBe(120_000);
  const certificate: Sample = {
    kind: "certificate",
    value: 86_400_000,
    capped: false,
    target: "c",
    anchor: at + 86_400_000,
  };
  expect(sampleValue(certificate, at + 3_600_000)).toBe(82_800_000);
  expect(sampleValue({ kind: "lease", value: 3, capped: false, target: "lease" }, at)).toBe(3);
  expect(sampleValue({ ...queue, value: null }, at)).toBeNull();
});
