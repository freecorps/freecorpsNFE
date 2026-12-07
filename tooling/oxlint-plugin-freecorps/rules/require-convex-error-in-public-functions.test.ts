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
      if (!args.key) throw ConvexError({ code: "INVALID_REQUEST" });
      return deny("NOT_FOUND");
    } });`),
    // Funções internas: só o servidor as chama.
    module(`export const sweep = internalMutation({ args: {}, handler: async () => {
      throw new Error("ARCHIVE_STALE_FENCE");
    } });`),
    // Helper local que nenhum handler público alcança.
    module(`function parse(raw) { throw new Error("bad"); }
    export const run = internalAction({ args: {}, handler: async () => parse("x") });`),
    // Helpers compartilhados, código gerado e testes ficam fora do escopo.
    ...["lib/thing.ts", "_generated/server.ts", "widgets.test.ts"].map((file) =>
      module(
        `export const thing = query({ args: {}, handler: async () => { throw new Error("x"); } });`,
        `platform/convex/${file}`,
      ),
    ),
    // Um `action` local, não importado, não registra função pública.
    {
      code: `function action(spec) { return spec; }
      export const run = action({ handler: async () => { throw new Error("x"); } });`,
      filename: "platform/convex/widgets.ts",
    },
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
    module(`export const get = query({ args: {}, handler: async () => {
      try { throw new Error("x"); } catch { throw deny("INVALID_CURSOR"); }
    } });`),
    // Classe convertida por um wrapper que a regra não vê.
    {
      ...module(`export const checkout = action({ args: {}, handler: async () =>
        stripe(async () => { throw new StripeApiError(0, "PRICE_MISMATCH"); }) });`),
      options: [{ allowedErrors: ["StripeApiError"] }],
    },
    // Invariante justificado, inclusive em duas linhas e acima do `if`.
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
    module(`export const listMine = query({ args: {}, handler: async (ctx) => {
      const org = await ctx.db.get("organizations", "x");
      // invariant: a purga apaga as memberships antes da organização.
      if (!org)
        throw new Error("Membership organization missing");
    } });`),
  ],
  invalid: [
    ...[
      module(
        `export const get = query({ args: {}, handler: async () => { throw new Error("NOT_FOUND"); } });`,
      ),
      module(`export const save = mutation(async () => { throw new TypeError("x"); });`),
      // Método `handler(ctx) {}`.
      module(`export const save = mutation({ args: {}, handler(ctx) { throw new Error("x"); } });`),
      // Helper local chamado pelo handler, transitivamente e como callback.
      module(`const check = (n) => { if (n < 0) throw new RangeError("negativo"); };
      function total(items) { return items.map(check); }
      export const sum = mutation({ args: {}, handler: async (ctx, args) => total(args.items) });`),
      // Recursão mútua entre funções locais.
      module(`function even(n) { return n === 0 || odd(n - 1); }
      function odd(n) { if (n < 0) throw new Error("x"); return even(n - 1); }
      export const parity = query({ args: {}, handler: async (ctx, args) => even(args.n) });`),
      // Helpers guardados num objeto local, e o registro montado numa variável.
      module(`const helpers = { check(n) { if (!n) throw new Error("x"); } };
      export const get = query({ args: {}, handler: async (ctx, args) => helpers.check(args.n) });`),
      module(`const spec = { args: {}, handler: async () => { throw new Error("x"); } };
      export const get = query(spec);`),
      // Rotas HTTP e REST.
      module(`http.route({ path: "/x", method: "GET", handler: httpAction(async () => {
        throw Error("x");
      }) });`),
      module(`export const route = jsonRoute({ notFound: "Rota" }, async (input) => {
        throw new Error("UNAVAILABLE");
      });`),
      module(`http.route({ path: "/y", method: "POST", handler: observedAction("y", async () => {
        throw new Error("x");
      }) });`),
      // O catch relança o erro capturado, embrulhado ou não.
      module(`export const get = query({ args: {}, handler: async () => {
        try { throw new Error("x"); } catch (error) { log(error); throw error; }
      } });`),
      module(`export const get = query({ args: {}, handler: async () => {
        try { throw new Error("x"); } catch (error) { throw wrap(error); }
      } });`),
      module(`export const get = query({ args: {}, handler: async () => {
        try { throw new Error("x"); } catch (error) { return Promise.reject(error); }
      } });`),
      // O throw do catch e do finally conta.
      module(`export const get = query({ args: {}, handler: async (ctx) => {
        try { await ctx.runQuery(internal.a.b, {}); } catch { throw new Error("x"); }
      } });`),
      module(`export const get = query({ args: {}, handler: async (ctx) => {
        try { await ctx.runQuery(internal.a.b, {}); } catch { return null; } finally { throw new Error("x"); }
      } });`),
      // Sem allowedErrors, a classe conta como erro puro.
      module(`export const checkout = action({ args: {}, handler: async () => {
        throw new StripeApiError(0, "PRICE_MISMATCH");
      } });`),
      // O comentário precisa ficar logo acima da linha do throw ou do seu if.
      module(`export const get = query({ args: {}, handler: async () => {
        // invariant: configuração da implantação conferida no deploy

        throw new Error("x");
      } });`),
    ].map((test) => ({ ...test, errors: plain })),
    {
      ...module(`export const get = query({ args: {}, handler: async () => {
        // invariant: curto
        throw new Error("x");
      } });`),
      errors: [{ messageId: "shortInvariant" }],
    },
  ],
});
