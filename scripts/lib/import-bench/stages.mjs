// Processo filho de `bench:import` (#924), no Node das actions: mede as etapas de `processNfe`
// sobre um XML já gerado, sem Convex. Um processo por medição, para que memória e partida a frio
// não herdem a anterior.
// Uso: node stages.mjs <warm|stages|cold|profile> <xml> <evaluatedAt> <aquecimento> <amostras>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const [mode, file, evaluatedAt, warmup, samples] = process.argv.slice(2);
const bytes = readFileSync(file);
const dist = (name) =>
  new URL(`../../../packages/fiscal-nfe/dist/${name}.js`, import.meta.url).href;
const options = { source: "imported-xml", evaluatedAt };
const timed = (run) => {
  const at = performance.now();
  const value = run();
  return { value, ms: performance.now() - at };
};
const began = performance.now();
const { processNfe } = await import(dist("index"));
const importMs = performance.now() - began;
const whole = () => processNfe(bytes, options);

if (mode === "cold") {
  const firstMs = timed(whole).ms,
    secondMs = timed(whole).ms;
  console.log(JSON.stringify({ importMs, firstMs, secondMs }));
} else if (mode === "profile") {
  for (let i = 0; i < Number(warmup) + Number(samples); i++) whole();
} else if (mode === "warm") {
  // Só `processNfe` neste processo: o pico de memória julga a candidata.
  for (let i = 0; i < Number(warmup); i++) whole();
  const cpu = process.cpuUsage();
  const total = Array.from({ length: Number(samples) }, () => timed(whole).ms);
  const { user, system } = process.cpuUsage(cpu);
  console.log(
    JSON.stringify({
      bytes: bytes.length,
      importMs,
      total,
      cpuMsPerDocument: (user + system) / 1000 / Number(samples),
      peakRssMiB: process.resourceUsage().maxRSS / 1024,
    }),
  );
} else {
  const [parser, schema, identity, signature, normalizer] = await Promise.all(
    ["parser", "schema", "identity", "signature", "normalize"].map((name) => import(dist(name))),
  );
  // As chamadas de `processNfe` da referência (packages/fiscal-nfe/src/process.ts), na mesma ordem.
  // Uma candidata que funda duas etapas não muda estes tempos: o dela é `total` e `--profile`.
  const staged = () => {
    const took = {};
    const step = (name, run) => {
      const { value, ms } = timed(run);
      took[name] = ms;
      return value;
    };
    const { parsed, xml, root } = step("parse", () =>
      parser.parseOriginalNfe(bytes, options.source),
    );
    const xsd = step("xsd", () => schema.validateSchema(xml, parsed, root));
    const id = step("identity", () => identity.validateIdentity(root, parsed));
    const signed = step("signature", () =>
      signature.verifyNfeSignature(xml, parsed, options.evaluatedAt),
    );
    const parsing = step("reparse", () =>
      parser.parseDerivedNfe(
        signed.authenticatedXml,
        options.source,
        parsed.metadata.originalSha256,
      ),
    );
    const normalized = step("normalize", () => normalizer.normalizeNfe(parsing));
    return { took, parsing, normalized, checks: [xsd, id, signed.integrity] };
  };
  // A soma das etapas só vale se elas produzem o resultado de `processNfe`.
  const expected = whole(),
    parts = staged();
  assert.deepEqual(parts.parsing, expected.parsing);
  assert.deepEqual(parts.normalized, expected.normalized);
  const { xsd, identity: id, signature: integrity } = expected.checks;
  assert.deepEqual(parts.checks, [xsd, id, integrity]);
  for (const check of parts.checks) assert.equal(check.status, "passed");

  for (let i = 0; i < Number(warmup); i++) staged();
  const spans = {};
  for (let i = 0; i < Number(samples); i++)
    for (const [name, ms] of Object.entries(staged().took)) (spans[name] ??= []).push(ms);
  console.log(JSON.stringify(spans));
}
