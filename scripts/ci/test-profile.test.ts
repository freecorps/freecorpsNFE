import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import {
  compareProfiles,
  formatDuration,
  formatProfileReport,
  parseArgs,
  summarizeVitestReport,
} from "../lib/test-profile.mjs";

describe("parseArgs", () => {
  it("aceita áreas, --top, --save, --compare, --from e --json", () => {
    expect(parseArgs([])).toEqual({
      areas: [],
      top: 15,
      save: null,
      compare: null,
      from: null,
      json: false,
      help: false,
    });
    expect(
      parseArgs([
        "platform",
        "packages",
        "platform",
        "--top",
        "10",
        "--save=before.json",
        "--compare",
        "base.json",
        "--from=raw.json",
        "--json",
      ]),
    ).toEqual({
      areas: ["platform", "packages"],
      top: 10,
      save: "before.json",
      compare: "base.json",
      from: "raw.json",
      json: true,
      help: false,
    });
  });

  it("recusa áreas desconhecidas e opções inválidas", () => {
    expect(() => parseArgs(["inexistente"])).toThrow("Área desconhecida");
    expect(() => parseArgs(["--top", "0"])).toThrow("--top exige um inteiro positivo");
    expect(() => parseArgs(["--save"])).toThrow("--save exige um valor");
    expect(() => parseArgs(["--unknown"])).toThrow("Argumento desconhecido");
  });
});

describe("summarizeVitestReport e compareProfiles", () => {
  const makeReport = (durations: [string, number, number][]) => ({
    success: true,
    startTime: 1000,
    testResults: durations.map(([file, ms, testMs]) => ({
      name: `/repo/${file}`,
      startTime: 1000,
      endTime: 1000 + ms,
      assertionResults: [
        { status: "passed", fullName: `${file} principal`, duration: testMs },
        { status: "passed", fullName: `${file} auxiliar`, duration: 10 },
      ],
    })),
  });

  it("agrega tempos por área, marca isolados e compara regressões e ganhos", () => {
    const isolated = new Set(["platform/convex/webhooks.test.ts"]);
    const before = summarizeVitestReport(
      makeReport([
        ["platform/convex/publicSurface.test.ts", 80_000, 75_000],
        ["platform/convex/webhooks.test.ts", 10_000, 9000],
        ["packages/fiscal-nfe/danfe.test.ts", 5000, 4000],
      ]),
      "/repo",
      { wallMs: 95_000, isolated },
    );
    const after = summarizeVitestReport(
      makeReport([
        ["platform/convex/publicSurface.test.ts", 8000, 7500],
        ["platform/convex/webhooks.test.ts", 11_000, 9500],
        ["packages/fiscal-nfe/danfe.test.ts", 4500, 3500],
      ]),
      "/repo",
      { wallMs: 25_000, isolated },
    );

    expect(before.areas.platform).toEqual({ files: 2, tests: 4, failed: 0, sumMs: 90_000 });
    expect(before.files[0]).toMatchObject({
      file: "platform/convex/publicSurface.test.ts",
      durationMs: 80_000,
      isolated: false,
    });
    expect(before.files[1]).toMatchObject({
      file: "platform/convex/webhooks.test.ts",
      isolated: true,
    });

    const comparison = compareProfiles(before, after, { top: 5 });
    expect(comparison.totalDeltaMs).toBe(-70_000);
    expect(comparison.improvements[0]).toMatchObject({
      file: "platform/convex/publicSurface.test.ts",
      deltaMs: -72_000,
    });
    expect(comparison.regressions[0]).toMatchObject({
      file: "platform/convex/webhooks.test.ts",
      deltaMs: 1000,
    });

    const formatted = formatProfileReport(after, { top: 5, comparison });
    expect(formatted).toContain("Perfil de testes (all)");
    expect(formatted).toContain("[isolado]");
    expect(formatted).toContain("Comparação com a base:");
    expect(formatted).toContain("Maiores ganhos:");
    expect(formatted).toContain("Maiores regressões:");
  });

  it("formata durações em ms, s e minutos", () => {
    expect(formatDuration(450)).toBe("450 ms");
    expect(formatDuration(12_345)).toBe("12.35 s");
    expect(formatDuration(119_960)).toBe("2m 00.0s");
    expect(formatDuration(125_000)).toBe("2m 05.0s");
  });

  it("remove a pasta temporária mesmo quando o Vitest falha sem gravar o JSON", () => {
    const scratch = mkdtempSync(join(tmpdir(), "fnfe-profile-test-"));
    const fakeTmp = join(scratch, "tmp");
    const preload = join(scratch, "preload.mjs");
    try {
      writeFileSync(
        preload,
        `
import cp from "node:child_process";
import { mkdirSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
mkdirSync(${JSON.stringify(fakeTmp)}, { recursive: true });
cp.spawnSync = () => ({ status: 1 });
syncBuiltinESMExports();
`,
      );
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          pathToFileURL(preload).href,
          resolve("scripts/ci/test-profile.mjs"),
          "repository",
        ],
        {
          cwd: resolve("."),
          env: { ...process.env, TMPDIR: fakeTmp, TMP: fakeTmp, TEMP: fakeTmp },
          encoding: "utf8",
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("não gerou o relatório JSON");
      expect(readdirSync(fakeTmp)).toEqual([]);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
