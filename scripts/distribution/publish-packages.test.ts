import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { repoRoot } from "../lib/repo-root.mjs";

// No Windows, o npm chamado pelo shell dividia o caminho do tarball no espaço (#1391).
it("entrega ao npm o tarball de um checkout com espaço no caminho como um argumento só", () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "fnfe publish ")));
  try {
    const name = "@freecorps/fiscal-core";
    const bytes = Buffer.from("tarball sintético");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const results = join(root, ".ci-results/83");
    const tarball = join(results, "freecorps-fiscal-core-9.9.9.tgz");
    mkdirSync(results, { recursive: true });
    writeFileSync(tarball, bytes);
    writeFileSync(
      join(results, "tarballs.json"),
      JSON.stringify({
        result: "passed",
        dirty: false,
        codeSha: "abc",
        artifacts: [{ name, version: "9.9.9", private: false, tarballSha256: sha256 }],
      }),
    );
    writeFileSync(
      join(root, "accepted.json"),
      JSON.stringify({ codeSha: "abc", packages: [{ name, version: "9.9.9", sha256 }] }),
    );
    // npm simulado: a versão não existe no registry e a publicação só grava os argumentos.
    const log = join(root, "args.json");
    const fakeNpm = join(root, "npm-cli.js");
    writeFileSync(
      fakeNpm,
      `const args = process.argv.slice(2);
       if (args[0] === "view") { console.error("npm error code E404"); process.exit(1); }
       require("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(args));`,
    );
    // `bun run` define NPM_EXECPATH, que no Windows venceria a do teste.
    const inherited = Object.entries(process.env).filter(
      ([key]) => key.toLowerCase() !== "npm_execpath",
    );
    execFileSync(
      process.execPath,
      [join(repoRoot, "scripts/distribution/publish-packages.mjs"), "accepted.json", "--dry-run"],
      {
        cwd: root,
        env: { ...Object.fromEntries(inherited), npm_execpath: fakeNpm },
        stdio: "pipe",
      },
    );
    expect(JSON.parse(readFileSync(log, "utf8"))).toEqual([
      "publish",
      tarball,
      "--access",
      "public",
      "--tag",
      "latest",
      "--dry-run",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
