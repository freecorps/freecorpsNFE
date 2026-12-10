// The panel's entry (console.html, which the Worker serves to every page other than / and the
// docs). Auth, Convex and the SPA load from here; the landing stays in index.html and entry.ts.
const root = document.getElementById("root");
// The session's Convex token travels while the (much larger) console code downloads; `main`
// waits for it before the first render (session-boot.ts). Its failure is the usual flow.
void import("./session/session-boot").catch(() => undefined);
// Every page under /app renders inside the organizations chunk (the list or the organization's
// layout): ask for it together with main, not after main started the router. `/console` (the
// brand, the login's destination) redirects there as soon as `organizations.landing` answers.
if (/^\/(app(\/|$)|console\/?$)/.test(window.location.pathname))
  void import("./organizations/organizations").catch(() => undefined);
void import("./main").catch(() => {
  if (root)
    root.textContent =
      "Não foi possível carregar o painel. Recarregue a página para tentar novamente.";
});
