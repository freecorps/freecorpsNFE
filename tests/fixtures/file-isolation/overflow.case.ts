import { expect, it } from "vite-plus/test";

const MONTH = 30 * 86_400_000;

// O corpo passa: quem reprova é o setup, mesmo com o prazo longo criado sob um `catch`.
it("schedules a month ahead on a real timer", async () => {
  let fired = false;
  try {
    setTimeout(() => (fired = true), MONTH);
  } catch {
    // Como o convex-test faz com o erro de uma função agendada.
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fired).toBe(false);
});

it("repeats every month on a real timer", () => {
  setInterval(() => {}, MONTH + 1);
});

it("schedules within the limit", () => {
  setTimeout(() => {}, 2 ** 31 - 1);
});
