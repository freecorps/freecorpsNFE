import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { installationHeaders, verifyInstallationPolicy } from "../lib/installation-headers.mjs";
import { repoUrl } from "../lib/repo-root.mjs";

const source = readFileSync(new URL("apps/console/public/_headers", repoUrl), "utf8");
const target = {
  cloud: "https://elated-possum-295.convex.cloud",
  site: "https://elated-possum-295.convex.site",
};
const policy = (headers: string) => {
  const value = headers.split("Content-Security-Policy: ")[1];
  if (value === undefined) throw new Error("No Content-Security-Policy header");
  return value.trim();
};

it("rejects the validation CSP for an installation and keeps other protections when rebuilding", () => {
  expect(() => verifyInstallationPolicy(policy(source), target)).toThrow();
  const generated = installationHeaders(source, target);
  expect(generated).toContain("wss://elated-possum-295.convex.cloud");
  expect(generated).not.toContain("modest-seal-118");
  expect(generated.replace(/connect-src [^;]+;/, "")).toBe(
    source.replace(/connect-src [^;]+;/, ""),
  );
  expect(() => verifyInstallationPolicy(policy(generated), target)).not.toThrow();
  expect(() => verifyInstallationPolicy(policy(generated) + "; connect-src *", target)).toThrow();
  expect(() => verifyInstallationPolicy(null, target)).toThrow();
});

it("supports explicit operator domains but refuses wildcard, credentials and policy injection", () => {
  const own = { cloud: "https://rpc.operator.invalid", site: "https://api.operator.invalid" };
  expect(() =>
    verifyInstallationPolicy(policy(installationHeaders(source, own)), own),
  ).not.toThrow();
  for (const cloud of [
    "https://*.operator.invalid",
    "https://user:pass@rpc.operator.invalid",
    "https://rpc.operator.invalid; connect-src *",
  ]) {
    expect(() => installationHeaders(source, { ...own, cloud })).toThrow();
  }
});

it("includes the public REST address when the installation has one", () => {
  const withApi = {
    cloud: "https://elated-possum-295.convex.cloud",
    site: "https://elated-possum-295.convex.site",
    api: "https://api.nfe.freecorps.com.br",
  };
  const generated = policy(installationHeaders(source, withApi));
  expect(generated).toContain(" https://api.nfe.freecorps.com.br;");
  expect(() => verifyInstallationPolicy(generated, withApi)).not.toThrow();
  expect(() => verifyInstallationPolicy(generated, target)).toThrow();
  expect(() =>
    installationHeaders(source, { ...withApi, api: "https://*.freecorps.com.br" }),
  ).toThrow();
});

it("puts noindex back on the REST host when the build is indexable (#4)", () => {
  const withApi = { ...target, api: "https://api.nfe.freecorps.com.br" };
  // The indexable build detaches the `noindex` of `/*` from the landing and the guides.
  const indexable = `${source}\n/\n  ! X-Robots-Tag\n\n/docs/*\n  ! X-Robots-Tag\n`;
  const noindex = "noindex, nofollow, noarchive";
  const generated = installationHeaders(indexable, withApi);
  // A rule above `/*` with another X-Robots-Tag does not leak its value onto the API host.
  const leading = `/landing.css\n  X-Robots-Tag: index, follow\n\n${indexable}`;
  expect(installationHeaders(leading, withApi).trimEnd()).toMatch(
    /https:\/\/api\.nfe\.freecorps\.com\.br\/\*\n {2}X-Robots-Tag: noindex, nofollow, noarchive$/,
  );
  // The API host rule comes last, after the detaches, so it wins on every file of that host.
  expect(
    generated.trimEnd().endsWith(`https://api.nfe.freecorps.com.br/*\n  X-Robots-Tag: ${noindex}`),
  ).toBe(true);
  expect(generated.match(/https:\/\/api\.nfe\.freecorps\.com\.br\/\*/g)).toHaveLength(1);
  // Without an API host, or without the opt-in, nothing is added.
  expect(installationHeaders(indexable, target).replace(/connect-src [^;]+;/, "")).toBe(
    indexable.replace(/connect-src [^;]+;/, ""),
  );
  expect(installationHeaders(source, withApi)).not.toContain("https://api.nfe.freecorps.com.br/*");
  // An API address outside the exact-origin rule is refused, as in the CSP.
  expect(() =>
    installationHeaders(indexable, { ...withApi, api: "https://api.nfe.freecorps.com.br/x" }),
  ).toThrow();
  // Past the Cloudflare budget of 100 rules, the build stops instead of dropping rules.
  const crowded =
    indexable + Array.from({ length: 100 }, (_, i) => `\n/r${i}\n  X-A: b\n`).join("");
  expect(() => installationHeaders(crowded, withApi)).toThrow("at most 100 header rules");
});
