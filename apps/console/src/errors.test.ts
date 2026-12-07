import { ConvexError } from "convex/values";
import { expect, it } from "vite-plus/test";
import { errorCode, messageForError } from "./errors";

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
