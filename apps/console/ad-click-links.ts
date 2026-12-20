// #425: a Google Ads click lands on the landing or a guide with `?gclid=` in the address. The
// pages are static and load no third-party script, so the Worker carries the click: on that page
// it adds the `gclid` to each link to the signup or the login, and the console sends it with the
// sign-in that ends the signup (docs/plataforma/PUBLIC.md, "Conversão dos anúncios").
//
// No cookie and no storage: a visitor who leaves the page through another link loses the click,
// and the conversion is not counted.

import { adClickId, withAdClick } from "../../platform/ad-click";
import { isPageRequest } from "./asset-fallback";
import { isDocsPath } from "./page-request.mjs";

/**
 * The pages the Worker sees before the asset layer, besides its own routes: the landing and the
 * guides, which are the destinations of the ads. Their hashed assets stay with the asset layer.
 */
export const adLandingRoutes = ["/", "/docs", "/docs/*", "!/docs/assets/*"];

/** Whether `adLandingRoutes` sends this path to the Worker. */
export const adLandingPath = (pathname: string) =>
  pathname === "/" || (isDocsPath(pathname) && !pathname.startsWith("/docs/assets/"));

// The Workers runtime's HTMLRewriter, as far as this module uses it; structural, like the assets
// of asset-fallback.ts, so the Node typecheck and the tests do not pull in the Workers types.
type Link = {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
};
type Rewriter = {
  on(selector: string, handlers: { element(element: Link): void }): Rewriter;
  transform(response: Response): Response;
};
const runtime = globalThis as unknown as { HTMLRewriter: new () => Rewriter };

/** The page as served, with the click carried by its signup and login links. */
export function carryAdClick(request: Request, response: Response): Response {
  const url = new URL(request.url);
  const gclid = adClickId(url.searchParams.get("gclid"));
  // GET only: a HEAD answer has no body to rewrite.
  if (!gclid || request.method !== "GET" || response.status !== 200) return response;
  if (!isPageRequest(request, url)) return response;
  if (!response.headers.get("Content-Type")?.startsWith("text/html")) return response;
  return new runtime.HTMLRewriter()
    .on("a[href]", {
      element(link) {
        const href = withAdClick(link.getAttribute("href") ?? "", gclid);
        if (href) link.setAttribute("href", href);
      },
    })
    .transform(response);
}
