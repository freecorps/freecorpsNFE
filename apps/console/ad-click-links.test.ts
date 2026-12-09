import { describe, expect, it } from "vite-plus/test";
import { withAdClick } from "../../platform/ad-click";
import { adLandingPath, adLandingRoutes } from "./ad-click-links";

// #425. The rewrite itself runs on the Workers runtime's HTMLRewriter, proved on workerd by
// scripts/proofs/prove-auth-worker.mjs; here, which links and which paths.
const gclid = "Synthetic_gclid-0123456789";

describe("withAdClick", () => {
  it("adds the click to the signup and login links, keeping their own query", () => {
    expect(withAdClick("/signup?redirect=%2Fconsole%3Ftarefa%3Dintegrar", gclid)).toBe(
      `/signup?redirect=%2Fconsole%3Ftarefa%3Dintegrar&gclid=${gclid}`,
    );
    expect(withAdClick("/login", gclid)).toBe(`/login?gclid=${gclid}`);
    expect(withAdClick("/signup?a=1&amp;b=2#form", gclid)).toBe(
      `/signup?a=1&amp;b=2&gclid=${gclid}#form`,
    );
  });

  it("leaves every other link alone, including other sites", () => {
    for (const href of [
      "/",
      "/docs/primeira-chamada",
      "/signup-extra",
      "//evil.invalid/signup",
      "https://evil.invalid/signup",
      "#signup",
      "signup",
    ])
      expect(withAdClick(href, gclid)).toBeNull();
  });
});

it("sends the landing and the guides through the Worker, not their hashed assets", () => {
  expect(adLandingRoutes).toEqual(["/", "/docs", "/docs/*", "!/docs/assets/*"]);
  for (const path of ["/", "/docs", "/docs/emitir-nfse", "/docs/404"])
    expect(adLandingPath(path)).toBe(true);
  for (const path of ["/console", "/docs/assets/app-1a2b.js", "/documentos", "/landing.css"])
    expect(adLandingPath(path)).toBe(false);
});
