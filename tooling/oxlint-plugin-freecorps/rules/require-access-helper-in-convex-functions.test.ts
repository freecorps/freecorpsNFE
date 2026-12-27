import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./require-access-helper-in-convex-functions.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const header = `
import { action, httpAction, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireMembership, requireUser, audit } from "./lib/organizationAccess";
import { endpointAllowed } from "./lib/webhookAccess";
import { documentAccess } from "./lib/documentCore";
import { readOther } from "./lib/other";
`;
const module = (code: string, filename = "platform/convex/widgets.ts") => ({
  code: header + code,
  filename,
});

new RuleTester().run("require-access-helper-in-convex-functions", rule, {
  valid: [
    // Checagem antes do primeiro toque em dado.
    module(`export const list = query({ args: {}, handler: async (ctx, args) => {
      await requireMembership(ctx, args.organizationId);
      return ctx.db.query("widgets").collect();
    } });`),
    // Wrapper registrado (lib/documentCore.documentAccess).
    module(`export const docs = query({ args: {}, handler: async (ctx, args) => {
      await documentAccess(ctx, args);
      return ctx.db.query("fiscalDocuments").take(10);
    } });`),
    // Action que delega a uma interna do mesmo módulo que confere.
    module(`export const authorize = internalQuery({ args: {}, handler: async (ctx, args) => {
      await requireMembership(ctx, args.organizationId);
      return null;
    } });
    export const run = action({ args: {}, handler: async (ctx, args) => {
      await ctx.runQuery(internal.widgets.authorize, args);
      return ctx.runMutation(internal.widgets.save, args);
    } });`),
    // Action que delega a uma interna registrada em `delegates` (access-helpers.mjs).
    module(`export const read = action({ args: {}, handler: async (ctx, args) => {
      const cert = await ctx.runQuery(internal.certificates.authorizeRewrap, args);
      await ctx.runMutation(internal.certificates.saveRewrap, { id: cert._id });
    } });`),
    // Um ramo que sai da função não precisa conferir; o que segue confere.
    module(`export const list = query({ args: {}, handler: async (ctx, args) => {
      if (!args.organizationId) return null;
      if (args.keyHash) {
        await documentAccess(ctx, args);
        return ctx.db.query("fiscalDocuments").take(1);
      }
      await requireMembership(ctx, args.organizationId);
      return ctx.db.query("widgets").collect();
    } });`),
    // `requireUser` antes de carregar o registro, e o `catch` que sai da função: o que segue o
    // `try` só roda com o acesso conferido.
    module(`export const get = query({ args: {}, handler: async (ctx, args) => {
      const user = await requireUser(ctx);
      const row = await ctx.db.get("widgets", args.id);
      try { await requireMembership(ctx, row.organizationId, {}, { user }); }
      catch (error) { if (code(error) === "NOT_FOUND") return null; throw error; }
      return ctx.db.query("widgets").collect();
    } });`),
    // Exceção marcada com categoria e motivo; `requireUser` não a torna desnecessária.
    module(`// freecorps-access: sem-tenant — lê só as participações de quem chama
    export const mine = query({ args: {}, handler: async (ctx) => {
      const user = await requireUser(ctx);
      return ctx.db.query("memberships").withIndex("by_authUserId", (q) => q.eq("authUserId", user._id)).take(1);
    } });`),
    module(`// freecorps-access: sem-tenant — lê só a sessão de quem chama, sem organização
    export const me = query({ args: {}, handler: async (ctx) => readOther(ctx) });`),
  ],
  invalid: [
    // Checagem num ramo só não vale para o que vem depois (#131).
    ...[
      `if (args.strict) await requireMembership(ctx, args.organizationId);`,
      `const actor = args.keyHash ? null : await requireMembership(ctx, args.organizationId);`,
      // Só a sessão: quem não participa da organização também passa (#1389).
      `await requireUser(ctx);`,
      // Resposta booleana, usada ou não, não é recusa.
      `await endpointAllowed(ctx, args.endpoint, args.event);`,
      // A recusa engolida.
      `await requireMembership(ctx, args.organizationId).catch(() => null);`,
      `await requireMembership(ctx, args.organizationId).then(use, () => null);`,
      `try { await requireMembership(ctx, args.organizationId); } catch (error) { log(error); }`,
      // O `finally` roda também quando a checagem recusa.
      `try { await requireMembership(ctx, args.organizationId); } finally { await ctx.db.insert("widgets", {}); }`,
    ].map((check) => ({
      ...module(`export const list = query({ args: {}, handler: async (ctx, args) => {
        ${check}
        return ctx.db.query("widgets").collect();
      } });`),
      errors: [{ messageId: "dataFirst" as const }],
    })),
    {
      // Interna do mesmo módulo chamada num ramo.
      ...module(`export const authorize = internalQuery({ args: {}, handler: (ctx, args) => requireMembership(ctx, args.o) });
      export const run = action({ args: {}, handler: async (ctx, args) => {
        if (args.strict) await ctx.runQuery(internal.widgets.authorize, args);
        return ctx.runMutation(internal.widgets.save, args);
      } });`),
      errors: [{ messageId: "dataFirst" }],
    },
    {
      // A categoria `delegada` saiu: a delegação conferida dispensa marcador.
      ...module(`// freecorps-access: delegada — certificates.reserve confere com requireCompany
      export const upload = action({ args: {}, handler: async (ctx, args) => ctx.runMutation(internal.certificates.reserve, args) });`),
      errors: [{ messageId: "badMarker" }],
    },
    {
      // Interna fora de `delegates` não conta como checagem.
      ...module(
        `export const run = action({ args: {}, handler: async (ctx, args) => ctx.runQuery(internal.certificates.encrypted, args) });`,
      ),
      errors: [{ messageId: "dataFirst" }],
    },
    {
      // O destino registrado que perde o helper reprova no módulo dele.
      ...module(
        `export const reserve = internalMutation({ args: {}, handler: (ctx, args) => ctx.db.insert("certificates", {}) });
        export const authorizeRewrap = internalQuery({ args: {}, handler: async (ctx, args) => {
          if (args.strict) await requireMembership(ctx, args.o);
          return ctx.db.get("certificates", args.id);
        } });`,
        "platform/convex/certificates.ts",
      ),
      errors: [{ messageId: "delegateUnchecked" }, { messageId: "delegateUnchecked" }],
    },
    {
      // Dado tocado antes da checagem, mesmo que a checagem venha depois.
      ...module(`export const list = query({ args: {}, handler: async (ctx, args) => {
        const rows = await ctx.db.query("widgets").collect();
        await requireMembership(ctx, args.organizationId);
        return rows;
      } });`),
      errors: [{ messageId: "dataFirst" }],
    },
    {
      // Utilitário de *Access.ts não é checagem.
      ...module(`export const log = mutation({ args: {}, handler: async (ctx, args) => {
        await audit(ctx, args);
      } });`),
      errors: [{ messageId: "dataFirst" }],
    },
    {
      // Carrega e não confere.
      ...module(
        `export const get = query({ args: {}, handler: async (ctx, args) => ctx.db.get("widgets", args.id) });`,
      ),
      errors: [{ messageId: "noCheck" }],
    },
    {
      // A folga só vale para db.get: query antes da checagem reprova.
      ...module(`export const get = mutation({ args: {}, handler: async (ctx, args) => {
        const job = await ctx.db.get("jobs", args.jobId);
        await ctx.db.patch("jobs", job._id, { seen: true });
        await requireMembership(ctx, job.organizationId);
      } });`),
      errors: [{ messageId: "dataFirst" }],
    },
    {
      // O wrapper registrado é conferido no próprio módulo.
      code: `import { requireMembership } from "./organizationAccess";
      export async function documentAccess(ctx, scope) {
        const rows = await ctx.db.query("fiscalDocuments").take(1);
        await requireMembership(ctx, scope.organizationId);
        return rows;
      }
      export async function loadDocument(ctx, scope) { await documentAccess(ctx, scope); }
      export async function resolveDocumentVersion(ctx, scope) { await loadDocument(ctx, scope); }`,
      filename: "platform/convex/lib/documentCore.ts",
      errors: [{ messageId: "wrapperUnchecked" }],
    },
  ],
});
