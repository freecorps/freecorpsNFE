// The asset layer applies `public/_headers` only to static files. Everything the Worker answers
// itself (the auth and REST proxies, the not-found fallback) or relays from the backend leaves
// through here, so it carries the same transport and sniffing protections as a file.
// `includeSubDomains` waits until every host of the zone is confirmed on HTTPS.
export const securityHeaders = {
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Opener-Policy": "same-origin",
} as const;

/** The response with the headers above, overriding what the backend or the asset layer sent. */
export function withSecurityHeaders(response: Response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(securityHeaders)) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
