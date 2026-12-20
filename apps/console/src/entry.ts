// The landing's entry (index.html, served only at /). Public HTML is useful without JavaScript;
// the landing adds motion, shaders and its demos on top of the static page. The panel has its own
// HTML and entry (console.html, console-entry.ts), so neither downloads the other's code (#165).
if (document.querySelector("[data-landing]"))
  void import("./site/landing/client.ts").catch((error: unknown) =>
    console.error("landing client", error),
  );
