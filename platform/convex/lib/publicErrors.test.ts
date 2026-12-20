import { ConvexError } from "convex/values";
import { expect, it } from "vite-plus/test";
import { publicErrorStatus, retryablePublicErrors } from "@freecorps/contracts/external";
import { publicError } from "./publicErrors";

// The "Repetível" column of the public error table (docs/contrato) reads the same list; this
// proves the API answers it, code by code, and keeps the plan quota out of it.
it("responde retryable conforme a lista do contrato, e a cota do plano não é repetível", () => {
  for (const code of Object.keys(publicErrorStatus)) {
    const { error } = publicError(new ConvexError({ code }));
    expect(error.code, code).toBe(code);
    expect(error.retryable, code).toBe((retryablePublicErrors as readonly string[]).includes(code));
  }
  const quota = publicError(new ConvexError({ code: "QUOTA_EXCEEDED" }));
  expect(quota).toMatchObject({ status: 429, error: { code: "RATE_LIMITED", retryable: false } });
});
