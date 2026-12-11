// Medianas das rodadas de measure.mjs.   node report.mjs <prefixo> (ex.: antes, para antes-1..n)
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const prefix = process.argv[2] ?? "antes";
const here = fileURLToPath(new URL("../../../../.ci-results/menu-preload/", import.meta.url));
const median = (values) => {
  const sorted = values.filter((value) => value != null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const runs = readdirSync(here).filter((name) => name.startsWith(`${prefix}-`));
const summary = {};
for (const viewport of ["desktop", "celular"]) {
  const results = runs.map((run) =>
    JSON.parse(readFileSync(join(here, run, viewport, "result.json"), "utf8")),
  );
  const at = (result, test) => result.cold.states.find(test)?.at;
  const scripts = (result, phases) =>
    Object.entries(result.scripts)
      .filter(([phase]) => phases.includes(phase))
      .reduce((sum, [, value]) => sum + value.kb, 0);
  summary[viewport] = {
    runs: results.length,
    fcp: median(results.map((r) => r.cold.fcp)),
    shell: median(results.map((r) => at(r, (s) => s.shell))),
    ready: median(
      results.map((r) => r.cold.states.findLast((s) => s.h1 === "Início" && !s.skeletons)?.at),
    ),
    blankFrames: results.map((r) => r.cold.blankFrames),
    cls: Math.max(...results.map((r) => r.clsWholeVisit)),
    taps: Object.fromEntries(
      results[0].taps.map((tap, index) => [
        tap.link,
        {
          readyMs: median(results.map((r) => r.taps[index].readyMs)),
          skeleton: results.filter((r) => r.taps[index].skeleton).length,
        },
      ]),
    ),
    scriptsColdKb: median(results.map((r) => scripts(r, ["carga"]))),
    scriptsBeforeTapKb: median(results.map((r) => scripts(r, ["carga", "ociosa"]))),
  };
}
console.log(JSON.stringify(summary, null, 2));
