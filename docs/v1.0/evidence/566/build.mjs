// Build de produção do console com manifesto, nas mesmas condições do orçamento
// (scripts/ci/budget.mjs: URLs da validação e SHA fixo em zeros).
//   node build.mjs <raiz do repositório> <pasta de saída>   (SM=1 grava sourcemaps)
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [repo, out] = process.argv.slice(2);
const { consoleEnvironment } = await import(
  pathToFileURL(join(repo, "scripts/lib/console.mjs")).href
);
const r = spawnSync(
  process.execPath,
  [
    join(repo, "node_modules/vite-plus/bin/vp"),
    "build",
    "--outDir",
    out,
    "--emptyOutDir",
    "--manifest",
    ...(process.env.SM ? ["--sourcemap"] : []),
    "--logLevel",
    "warn",
  ],
  {
    cwd: join(repo, "apps/console"),
    env: consoleEnvironment(process.env, "0".repeat(40)),
    stdio: "inherit",
  },
);
process.exit(r.status ?? 1);
