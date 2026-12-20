import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { existsSync, realpathSync, rmSync } from "node:fs";
import { subprocessEnvironment } from "./subprocess-environment.mjs";

/** Build workspace exports before Convex resolves the independent XML package. */
export async function buildPlatformPackages() {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const env = subprocessEnvironment(process.env);
  async function compile(name) {
    const directory = join(root, "packages", name);
    const output = join(directory, "dist");
    if (
      realpathSync(directory) !== directory ||
      (existsSync(output) && realpathSync(output) !== output)
    )
      throw new Error("Saída de pacote deve pertencer a este checkout");
    rmSync(output, { recursive: true, force: true });
    const child = spawn(
      process.execPath,
      [join(root, "node_modules/typescript/bin/tsc"), "-p", `packages/${name}/tsconfig.json`],
      { cwd: root, env, stdio: "inherit", windowsHide: true },
    );
    const [code] = await once(child, "close");
    if (code !== 0) throw new Error(`Falha ao compilar ${name}`);
  }
  await compile("fiscal-core");
  // Ambos leem o dist do core. Mesmo em erro, não deixe outro tsc escrevendo após a etapa.
  const results = await Promise.allSettled([compile("fiscal-nfe"), compile("fiscal-nfse")]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
}
