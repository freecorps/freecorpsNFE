import { validationTarget } from "./validation.mjs";
import { subprocessEnvironment } from "./subprocess-environment.mjs";

/** @returns {Record<string, string>} */
export function consoleEnvironment(env, sha, target = validationTarget) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error("Console build requires a full commit SHA");
  if (
    target.consoleUrl !== "https://freecorpsnfe-validation.freecorps.workers.dev" ||
    target.url !== "https://modest-seal-118.convex.cloud" ||
    target.siteUrl !== "https://modest-seal-118.convex.site"
  )
    throw new Error("Unexpected console target");
  const fixed = {
    VITE_CONVEX_URL: target.url,
    VITE_CONVEX_SITE_URL: target.siteUrl,
    VITE_API_URL: target.siteUrl,
    VITE_APP_SHA: sha,
  };
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith("VITE_") && (!Object.hasOwn(fixed, name) || fixed[name] !== value))
      throw new Error(`Unexpected ${name} for validation console`);
  }
  // The public origin is the build's opt-in to indexing (#288): apps/console/site-plugin.ts
  // reads it and validates its format in `publication`; without it, or empty, the site stays
  // noindex.
  const origin = env.PUBLIC_SITE_ORIGIN ? { PUBLIC_SITE_ORIGIN: env.PUBLIC_SITE_ORIGIN } : {};
  return { ...subprocessEnvironment(env), WRANGLER_SEND_METRICS: "false", ...origin, ...fixed };
}

export function consolePublicationEnvironment(env) {
  if (!env.CLOUDFLARE_API_TOKEN?.trim())
    throw new Error("Missing dedicated Cloudflare publication token");
  if (env.CLOUDFLARE_ACCOUNT_ID !== "ceccd1846b474bb179054a3c2c4a6185")
    throw new Error("Unexpected Cloudflare account");
  return {
    ...subprocessEnvironment(env),
    WRANGLER_SEND_METRICS: "false",
    CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID,
  };
}

export function checkPreparedConsole(receipt, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha) || receipt?.sha !== sha || receipt?.environment !== "validation")
    throw new Error("Prepared console differs from the publication revision");
}

// The validation Worker answers on workers.dev: an indexable build there would hand search
// engines a test host whose pages point, by canonical, at the public origin (#288). `origin` is
// PUBLIC_SITE_ORIGIN before a deploy builds, or `publicSiteOrigin` of dist/build.json before a
// publication; a receipt without that field predates the record and is refused too.
export function checkValidationOrigin(origin) {
  if (origin === undefined)
    throw new Error(
      "dist/build.json não registra a origem pública; gere o console de novo antes de publicar",
    );
  if (origin)
    throw new Error(
      `O console de validação não recebe site indexável (origem ${origin}); ` +
        "remova PUBLIC_SITE_ORIGIN e gere o console de novo",
    );
}

export function checkConsoleWorker(config) {
  const allowed = [
    "$schema",
    "name",
    "account_id",
    "compatibility_date",
    "workers_dev",
    "preview_urls",
    "assets",
    "main",
  ];
  if (
    Object.keys(config).some((name) => !allowed.includes(name)) ||
    config.name !== "freecorpsnfe-validation" ||
    config.account_id !== "ceccd1846b474bb179054a3c2c4a6185" ||
    config.workers_dev !== true ||
    config.preview_urls !== false ||
    config.main !== "worker.ts" ||
    config.assets?.directory !== "./dist" ||
    config.assets?.not_found_handling !== "none" ||
    config.assets?.binding !== "ASSETS" ||
    JSON.stringify(config.assets?.run_worker_first) !==
      JSON.stringify(["/api/auth/*", "/docs/404", "/", "/docs", "/docs/*", "!/docs/assets/*"]) ||
    // Sem `html_handling`: as rotas do painel dependem do padrão, que serve `console.html` em
    // `/console` (apps/console/asset-fallback.ts); com "none", toda rota do painel seria 404.
    Object.keys(config.assets).length !== 4
  )
    throw new Error("Unexpected validation Worker configuration");
}
