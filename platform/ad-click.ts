/**
 * #425: the Google Ads click id (`gclid`) as the site carries it, shared by the Worker that adds
 * it to the signup links, the guides' links that render only in the browser, the console that
 * sends it with the sign-in and the backend that records it. Letters, digits, `-` and `_`, up to
 * 512 characters; anything else is not a click id.
 */
const GCLID = /^[A-Za-z0-9_-]{1,512}$/;

export function adClickId(value: unknown): string | null {
  return typeof value === "string" && GCLID.test(value) ? value : null;
}

/** The pages whose links carry the click: the signup and the login, which leads to the signup. */
const carried = new Set(["/signup", "/login"]);

/** `href` with the click added when it points to the signup or the login of this site; else null. */
export function withAdClick(href: string, gclid: string): string | null {
  if (!href.startsWith("/") || href.startsWith("//")) return null;
  // Appended as text: the Worker's rewriter hands the attribute as written, entities included,
  // and a parse and reserialization could change the rest of it.
  const hashAt = href.includes("#") ? href.indexOf("#") : href.length;
  const target = href.slice(0, hashAt);
  if (!carried.has(target.split("?")[0]!)) return null;
  const separator = target.includes("?") ? "&" : "?";
  return `${target}${separator}gclid=${gclid}${href.slice(hashAt)}`;
}
