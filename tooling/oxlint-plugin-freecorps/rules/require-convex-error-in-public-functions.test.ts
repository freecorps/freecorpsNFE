import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./require-convex-error-in-public-functions.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

// Ao fim do código, para o nome de cada caso começar pelo trecho testado.
const imports = `
import { action, httpAction, internalAction, internalMutation, mutation, query } from "./_generated/server";
import { jsonRoute, observedAction } from "./lib/externalHttp";`;
const module = (code: string, filename = "platform/convex/widgets.ts") => ({
  code: code + imports,
  filename,
});
const plain = [{ messageId: "plainError" }];

new RuleTester().run("require-convex-error-in-public-functions", rule, {
  valid: [
    module(`export const get = query({ args: {}, handler: async (ctx, args) => {
      if (!args.id) throw new ConvexError({ code: "INVALID_REQUEST" });
      return deny("NOT_FOUND");
    } });`),
    // O catch converte, sem relançar o erro capturado.
    module(`function decode(cursor) {
      try { if (!cursor) throw new Error(); return JSON.parse(cursor); }
      catch { return deny("INVALID_CURSOR"); }
    }
    export const list = query({ args: {}, handler: async (ctx, args) => decode(args.cursor) });`),
    // Classe convertida por um wrapper que a regra não vê.
    {
      ...module(`export const checkout = action({ args: {}, handler: async () =>
        stripe(async () => { throw new StripeApiError(0, "PRICE_MISMATCH"); }) });`),
      options: [{ allowedErrors: ["StripeApiError"] }],
    },
    // Invariante justificado, em duas linhas acima do `if`.
    module(`export const listMine = query({ args: {}, handler: async (ctx) => {
      const org = await ctx.db.get("organizations", "x");
      // invariant: a purga apaga as memberships antes da organização.
      if (!org) throw new Error("Membership organization missing");
    } });`),
  ],
  invalid: [
    ...[
      // Helper local chamado pelo handler, transitivamente e como callback.
      module(`const check = (n) => { if (n < 0) throw new RangeError("negativo"); };
      function total(items) { return items.map(check); }
      export const sum = mutation({ args: {}, handler: async (ctx, args) => total(args.items) });`),
      // Rotas HTTP e REST.
      module(`http.route({ path: "/x", method: "GET", handler: httpAction(async () => {
        throw Error("x");
      }) });`),
      module(`export const route = jsonRoute({ notFound: "Rota" }, async (input) => {
        throw new Error("UNAVAILABLE");
      });`),
      // O catch relança o erro capturado.
      module(`export const get = query({ args: {}, handler: async () => {
        try { throw new Error("x"); } catch (error) { log(error); throw error; }
      } });`),
      // Sem allowedErrors, a classe conta como erro puro.
      module(`export const checkout = action({ args: {}, handler: async () => {
        throw new StripeApiError(0, "PRICE_MISMATCH");
      } });`),
    ].map((test) => ({ ...test, errors: plain })),
    // O comentário precisa ficar logo acima da linha do throw ou do seu if.
    {
      ...module(`export const get = query({ args: {}, handler: async () => {
        // invariant: configuração da implantação conferida no deploy

        throw new Error("x");
      } });`),
      errors: plain,
    },
  ],
});
