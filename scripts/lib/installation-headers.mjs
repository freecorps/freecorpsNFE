import assert from "node:assert/strict";
import { installationOrigin } from "../../platform/installation.ts";

function connectSources(config) {
  const cloud = installationOrigin(config.cloud);
  const site = installationOrigin(config.site);
  const api = config.api === undefined ? [] : [installationOrigin(config.api)];
  assert.ok(
    [cloud, site, ...api].every((origin) => !/[\s;*]/.test(origin)),
    "Exact CSP origins required",
  );
  return ["'self'", cloud, cloud.replace(/^https:/, "wss:"), site, ...api];
}

export function installationHeaders(source, config) {
  assert.equal([...source.matchAll(/connect-src\s+[^;]+;/g)].length, 1);
  const headers = source.replace(
    /connect-src\s+[^;]+;/,
    `connect-src ${connectSources(config).join(" ")};`,
  );
  return apiNoindex(headers, config);
}

// The REST host answers from the same Worker, and the asset layer serves real files before it
// (deploy/selfhost/worker.ts), so the landing and the guides also exist there. An indexable build
// (`! X-Robots-Tag`, apps/console/site-plugin.ts) lets them go only on the console's address: a
// last rule for the API host, after the detaches, puts `noindex` back on every file of that host
// (#4). One rule per pattern: a repeated path made `wrangler dev` apply neither. The candidate
// without origin keeps `noindex` from `/*` and needs no rule.
function apiNoindex(headers, config) {
  if (config.api === undefined || !headers.includes("! X-Robots-Tag")) return headers;
  const noindex = /^ {2}X-Robots-Tag: (.+)$/m.exec(headers)?.[1];
  assert.ok(noindex, "Hosted headers without X-Robots-Tag on /*");
  const result = `${headers}\n${installationOrigin(config.api)}/*\n  X-Robots-Tag: ${noindex}\n`;
  const rules = result.split("\n").filter((line) => /^\S/.test(line) && !line.startsWith("#"));
  assert.ok(rules.length <= 100, "Cloudflare takes at most 100 header rules");
  return result;
}

export function verifyInstallationPolicy(policy, config) {
  assert.equal(typeof policy, "string", "Hosted CSP missing");
  const matches = [...policy.matchAll(/(?:^|;)\s*connect-src\s+([^;]+)/g)];
  assert.equal(matches.length, 1, "Exactly one hosted connection policy required");
  const sort = (values) => values.sort((a, b) => a.localeCompare(b));
  assert.deepEqual(
    sort(matches[0][1].trim().split(/\s+/)),
    sort(connectSources(config)),
    "Hosted CSP must match the installation backend",
  );
}
