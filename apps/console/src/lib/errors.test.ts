import { ConvexError } from "convex/values";
import { expect, it } from "vite-plus/test";
import { messageForError } from "./errors";

const messages = { RATE_LIMITED: "Aguarde um minuto." };
const fallback = "Não foi possível concluir.";

it("does not answer with an inherited property for a code like toString", () => {
  expect(messageForError(new ConvexError({ code: "toString" }), messages, fallback)).toBe(fallback);
});

it("tells a refused code apart from a failure without an answer", () => {
  const refused = "O servidor recusou.";
  expect(messageForError(new ConvexError({ code: "UNKNOWN" }), messages, fallback, refused)).toBe(
    refused,
  );
  expect(messageForError(new Error("network"), messages, fallback, refused)).toBe(fallback);
});
