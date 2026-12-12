// The panel's entry (console.html, which the Worker serves to every page other than / and the
// docs). Auth, Convex and the SPA load from here; the landing stays in index.html and entry.ts.
const root = document.getElementById("root");
// The session's Convex token travels while the (much larger) console code downloads; `main`
// waits for it before the first render (session-boot.ts). Its failure is the usual flow.
void import("./session/session-boot").catch(() => undefined);
// Each page's chunks are asked together with main, not after main started the router (#566):
// the shell of the pages behind the login, then the organizations list or the organization's
// layout (and its Início). `/console` (the brand, the login's destination) redirects to the
// organization's Início as soon as `organizations.landing` answers: its page and that Início go
// too. Login, signup and password recovery download none of them.
const path = window.location.pathname;
const early: (() => Promise<unknown>)[] = [];
if (/^\/(console|app|account|accept-invitation|termos\/captura-fiscal)(\/|$)/.test(path))
  early.push(() => import("./session/protected-layout"));
const consoleHome = /^\/console\/?$/.test(path);
if (consoleHome) early.push(() => import("./session/console-home"));
if (/^\/app\/?$/.test(path)) early.push(() => import("./organizations/organization-list"));
else if (consoleHome || /^\/app\/[^/]+/.test(path)) {
  early.push(() => import("./organizations/organization-layout"));
  if (consoleHome || /^\/app\/[^/]+\/?$/.test(path))
    early.push(() => import("./organizations/organization-home"));
}
for (const load of early) void load().catch(() => undefined);
void import("./main").catch(() => {
  const failure = "Não foi possível carregar o painel. Recarregue a página para tentar novamente.";
  // In the middle of the screen, where the loading notice was, without its spinner.
  const label = root?.querySelector(".boot-loading__label");
  root?.querySelector(".boot-loading__spinner")?.remove();
  if (label) label.textContent = failure;
  else if (root) root.textContent = failure;
});
