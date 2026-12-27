import { defineConfig } from "vite-plus";
import { thirdPartyNotices } from "../../scripts/lib/bundle-notices.mjs";
import { consolePreload } from "./console-preload.ts";
import { developerPlugin } from "./developer-plugin.ts";
import { shadersPlugin } from "./shaders-plugin.ts";
import { consoleReact } from "./react-compiler.ts";
import { hashedPublicUrls } from "./site-assets.ts";
import { publicSitePlugin } from "./site-plugin.ts";
import { worktreePlugin } from "./worktree-plugin.ts";
import { zxingPlugin } from "./zxing-plugin.ts";

export default defineConfig({
  plugins: [
    consoleReact(),
    publicSitePlugin(),
    hashedPublicUrls(),
    developerPlugin(),
    shadersPlugin(),
    worktreePlugin(),
    zxingPlugin(),
    consolePreload(),
    thirdPartyNotices("third-party-notices.txt"),
  ],
  build: {
    sourcemap: false,
    // The console's small modules shared by two or more chunks (the `ui/` controls, formatters,
    // the company picker, the product components) travel in one chunk instead of a dozen of a
    // few hundred bytes each. A page's first visit fetched those in rounds: a browser opens six
    // connections per host on HTTP/1.1, and Empresas waited three rounds of chunks (and then
    // the router's 300 ms of minimum pending) before asking for its data. The entry grows about
    // 5 KB gzip. docs/v1.0/evidence/console-navegacao/README.md has the measurements.
    rolldownOptions: {
      // Two pages, two entries: index.html (src/entry.ts) carries the landing and only answers /;
      // console.html (src/console-entry.ts) is the panel's light HTML, the Worker's answer to
      // every other page (asset-fallback.ts). Before, the panel downloaded the landing's markup on every
      // load (62 KB gzip, no-store) and landing.css (26 KB gzip) to hide it (#165).
      input: { index: "index.html", console: "console.html" },
      output: {
        codeSplitting: {
          groups: [
            {
              name: "console-shared",
              // The reprocessing of refused files opens only from documents, imports and captures, the
              // notice of the read limit only from the first two, and the code texts of the NF-e, the
              // NFS-e and the webhooks only from their pages and the operations (#1256, #1436), and the
              // people of the activity only from the settings and the company (#1362), and the drop area
              // only from the imports and the DANFE lookup (#1376): here, every page
              // would download them.
              test: /apps[\\/]console[\\/]src[\\/](?!imports[\\/](?:refusal-reprocess|use-file-drop)|documents[\\/]read-limit|issuance[\\/](?:nfe|nfse)-codes|webhooks[\\/]delivery-codes|lib[\\/]audit-people)/,
              minShareCount: 2,
              // The React Compiler (#166) grows the compiled modules, and some shared ones pass
              // 8000 bytes and leave this chunk: `/app` goes from 10 to 14 requests and +20.6 KB
              // gzip, while `/login` loses 6.4 KB. 16000 would bring `/app` back to 10 requests
              // but add 23 KB to `/login`, the first page of every visitor without a session; the
              // limit stays at 8000.
              maxModuleSize: 8000,
            },
          ],
        },
      },
    },
  },
});
