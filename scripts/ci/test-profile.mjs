// Perfil local da suíte de testes: mede tempos por área, arquivos e testes
// mais lentos e compara antes/depois (--save / --compare / --from).
//
//   bun run test:profile [área ...] [--top N] [--save <arquivo>] [--compare <arquivo>]
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { repoRoot } from "../lib/repo-root.mjs";
import { areaProjects } from "../lib/test-projects.mjs";
import {
  compareProfiles,
  formatProfileReport,
  parseArgs,
  summarizeVitestReport,
  usage,
} from "../lib/test-profile.mjs";

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\n\n${usage}`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(usage);
    return;
  }

  const root = repoRoot;
  let profile;
  let exitCode = 0;

  if (options.from) {
    const raw = JSON.parse(readFileSync(resolve(options.from), "utf8"));
    profile = summarizeVitestReport(raw, root, { areas: options.areas });
    if (!profile.success) exitCode = 1;
  } else {
    const temporary = mkdtempSync(join(tmpdir(), "fnfe-profile-"));
    const rawFile = join(temporary, "vitest.json");
    const projectFlags = options.areas.flatMap((area) =>
      areaProjects(area).flatMap((name) => ["--project", name]),
    );
    const started = Date.now();
    try {
      const result = spawnSync(
        process.execPath,
        [
          join(root, "node_modules/vite-plus/bin/vp"),
          "test",
          "run",
          ...projectFlags,
          "--reporter=dot",
          "--reporter=json",
          `--outputFile.json=${rawFile}`,
        ],
        { cwd: root, stdio: "inherit" },
      );
      const wallMs = Date.now() - started;
      if (!existsSync(rawFile)) {
        console.error("O Vitest não gerou o relatório JSON de perfil.");
        process.exitCode = result.status || 1;
        return;
      }
      const raw = JSON.parse(readFileSync(rawFile, "utf8"));
      profile = summarizeVitestReport(raw, root, { wallMs, areas: options.areas });
      if (result.error || result.status !== 0 || !profile.success) exitCode = 1;
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }

  if (options.save) {
    const destination = resolve(options.save);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, `${JSON.stringify(profile, null, 2)}\n`);
  }

  let comparison = null;
  if (options.compare) {
    const baselineRaw = JSON.parse(readFileSync(resolve(options.compare), "utf8"));
    const baseline = summarizeVitestReport(baselineRaw, root);
    comparison = compareProfiles(baseline, profile, { top: options.top });
  }

  if (options.json)
    console.log(JSON.stringify(comparison ? { profile, comparison } : profile, null, 2));
  else console.log(`\n${formatProfileReport(profile, { top: options.top, comparison })}`);

  if (exitCode !== 0) process.exitCode = exitCode;
}

main();
