// Bytes de JS e CSS que a carga a frio de cada rota baixa, pelo manifesto do Vite (#566).
//   node route-bytes.mjs <dist> <spec.json> [out.json]
// spec: { "<rota>": ["<chave do manifesto>", ...] }: a entrada (console.html), os imports
// dinâmicos do boot (console-entry.ts) e os componentes preguiçosos das rotas casadas. Uma chave
// de chunk comum sem hash (`_console-shared.js`) vale quando o nome estável é único.
// Soma o fechamento estático de cada chave (`imports` e `css`), com brotli 11 e gzip 9 por arquivo.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const [dist, specPath, outPath] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(join(dist, ".vite/manifest.json"), "utf8"));
const spec = JSON.parse(readFileSync(specPath, "utf8"));
const size = new Map();
function measure(file) {
  if (!size.has(file)) {
    const buf = readFileSync(join(dist, file));
    size.set(file, {
      raw: buf.length,
      gzip: gzipSync(buf, { level: 9 }).length,
      brotli: brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
    });
  }
  return size.get(file);
}
const stable = (key) => key.replace(/-[\w-]{8}(\.\w+)$/, "$1");
function stableKey(key) {
  const matches = Object.keys(manifest).filter((candidate) => stable(candidate) === key);
  if (matches.length > 1) throw new Error(`${key} é ambíguo no manifesto: use a chave com hash`);
  return matches[0];
}
function closure(keys) {
  const files = new Set();
  const seen = new Set();
  const visit = (key) => {
    if (seen.has(key)) return;
    seen.add(key);
    const chunk = manifest[key] ?? manifest[stableKey(key)];
    if (!chunk) throw new Error(`sem ${key} no manifesto`);
    files.add(chunk.file);
    for (const css of chunk.css ?? []) files.add(css);
    for (const dep of chunk.imports ?? []) visit(dep);
  };
  for (const key of keys) visit(key);
  return [...files].sort((a, b) => a.localeCompare(b));
}
const result = {};
for (const [route, keys] of Object.entries(spec)) {
  const files = closure(keys);
  const sum = { js: { raw: 0, gzip: 0, brotli: 0 }, css: { raw: 0, gzip: 0, brotli: 0 } };
  for (const file of files) {
    const kind = file.endsWith(".css") ? "css" : "js";
    const s = measure(file);
    for (const k of ["raw", "gzip", "brotli"]) sum[kind][k] += s[k];
  }
  result[route] = {
    ...sum,
    files: files.map((f) => `${f.replace(/-[\w-]{8}(\.\w+)$/, "$1")} ${measure(f).brotli}`),
  };
}
const table = Object.entries(result).map(
  ([route, r]) =>
    `${route.padEnd(36)} JS ${String(r.js.brotli).padStart(7)} br ${String(r.js.gzip).padStart(7)} gz | CSS ${r.css.brotli} br | ${r.files.length} arquivos`,
);
console.log(table.join("\n"));
if (outPath) writeFileSync(outPath, JSON.stringify(result, null, 2));
