import { ConvexError } from "convex/values";
import { expect, it } from "vite-plus/test";
import { commonMessages, errorCode, messageForError } from "./errors";

const messages = { RATE_LIMITED: "Aguarde um minuto." };
const fallback = "Não foi possível concluir.";

it("shows the area's message for a known server code and its fallback otherwise", () => {
  expect(messageForError(new ConvexError({ code: "RATE_LIMITED" }), messages, fallback)).toBe(
    "Aguarde um minuto.",
  );
  expect(messageForError(new ConvexError({ code: "UNKNOWN" }), messages, fallback)).toBe(fallback);
  expect(messageForError(new Error("network"), messages, fallback)).toBe(fallback);
  expect(errorCode(new ConvexError({ code: 42 }))).toBe("");
});

it("does not answer with an inherited property for a code like toString", () => {
  expect(messageForError(new ConvexError({ code: "toString" }), messages, fallback)).toBe(fallback);
});

it("answers session, organization and plan refusals from the shared table in every area", () => {
  for (const [code, text] of [
    ["UNAUTHENTICATED", "Sua sessão terminou. Entre novamente para continuar."],
    ["EMAIL_UNVERIFIED", "Verifique seu e-mail antes de continuar."],
    ["ORGANIZATION_CLOSED", "Esta organização foi encerrada."],
    ["ORGANIZATION_ARCHIVED", "arquivo econômico"],
    ["QUOTA_EXCEEDED", "Esta operação atingiu o limite do plano."],
  ])
    expect(messageForError(new ConvexError({ code }), {}, fallback)).toContain(text);
});

it("lets the area replace a shared message with its own action", () => {
  expect(messageForError(new ConvexError({ code: "RATE_LIMITED" }), messages, fallback)).toBe(
    "Aguarde um minuto.",
  );
  expect(messageForError(new ConvexError({ code: "RATE_LIMITED" }), {}, fallback)).toBe(
    commonMessages.RATE_LIMITED,
  );
});

it("tells a refused code apart from a failure without an answer", () => {
  const refused = "O servidor recusou.";
  expect(messageForError(new ConvexError({ code: "UNKNOWN" }), messages, fallback, refused)).toBe(
    refused,
  );
  expect(messageForError(new Error("network"), messages, fallback, refused)).toBe(fallback);
});
