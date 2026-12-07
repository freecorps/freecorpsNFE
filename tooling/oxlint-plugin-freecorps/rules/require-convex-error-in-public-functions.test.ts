import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./require-convex-error-in-public-functions.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const module = (code: string, filename = "platform/convex/widgets.ts") => ({ code, filename });
const plain = [{ messageId: "plainError" }];

new RuleTester().run("require-convex-error-in-public-functions", rule, {
  valid: [
    module(`export const get = query({ args: {}, handler: async (ctx, args) => {
      if (!args.id) throw new ConvexError({ code: "INVALID_REQUEST" });
      return deny("NOT_FOUND");
    } });`),
    // Funções internas: só o servidor as chama.
    module(`export const sweep = internalMutation({ args: {}, handler: async () => {
      throw new Error("ARCHIVE_STALE_FENCE");
    } });`),
    // Helper local que nenhum handler público alcança.
    module(`function parse(raw) { throw new Error("bad"); }
    export const run = internalAction({ args: {}, handler: async () => parse("x") });`),
    // Helpers compartilhados ficam fora do escopo.
    module(
      `export const thing = query({ args: {}, handler: async () => { throw new Error("x"); } });`,
      "platform/convex/lib/thing.ts",
    ),
    // Relançamento de um valor já existente.
    module(`export const run = action({ args: {}, handler: async (ctx) => {
      try { await ctx.runAction(internal.a.b, {}); } catch (error) { throw error; }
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
    // Invariante justificado, inclusive em duas linhas.
    module(`export const listMine = query({ args: {}, handler: async (ctx) => {
      const org = await ctx.db.get("organizations", "x");
      // invariant: a purga apaga as memberships antes da organização.
      if (!org) throw new Error("Membership organization missing");
    } });`),
    module(`export const get = query({ args: {}, handler: async () => {
      // invariant: configuração da implantação, conferida no deploy
      // antes de qualquer chamada.
      throw new Error("Invalid platform configuration");
    } });`),
  ],
  invalid: [
    module(
      `export const get = query({ args: {}, handler: async () => { throw new Error("NOT_FOUND"); } });`,
    ),
    module(`export const save = mutation(async () => { throw new TypeError("x"); });`),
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
    // O comentário precisa ficar logo acima da linha do throw.
    module(`export const get = query({ args: {}, handler: async () => {
      // invariant: configuração da implantação conferida no deploy

      throw new Error("x");
    } });`),
  ].map((test) => ({ ...test, errors: plain })),
});

new RuleTester().run("require-convex-error-in-public-functions (invariant)", rule, {
  valid: [],
  invalid: [
    {
      ...module(`export const get = query({ args: {}, handler: async () => {
        // invariant: curto
        throw new Error("x");
      } });`),
      errors: [{ messageId: "shortInvariant" }],
    },
  ],
});
