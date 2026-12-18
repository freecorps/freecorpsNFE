import { createHash } from "node:crypto";
import { repoUrl } from "../repo-root.mjs";
import type { OracleCase } from "./cases";

/** As expectativas revisadas, que `--update` regrava. */
export const EXPECTATIONS = new URL("tests/fixtures/nfe/oracle/expectations.json", repoUrl);

/**
 * Oráculo fiscal determinístico (#923): compara, caso a caso, o que um processador de NF-e
 * devolve com a referência (`processNfe`) e com as expectativas revisadas. A comparação é
 * igualdade exata de JSON canônico, sem tolerância nem IA. O relatório traz ids de caso,
 * caminhos, status, códigos e prefixos de SHA-256; nunca XML nem valor de campo.
 */
export type Processor = (
  bytes: Uint8Array,
  options: { source: string; evaluatedAt: string },
) => unknown;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Result = {
  metadata?: {
    model?: unknown;
    source?: unknown;
    originalSha256?: unknown;
    versions?: unknown;
    unsupportedFields?: unknown;
  } | null;
  parsing?: { metadata?: { originalSha256?: unknown }; document?: Record<string, unknown> } | null;
  normalized?: { metadata?: { originalSha256?: unknown } } | null;
  checks?: Record<string, { status?: unknown; code?: unknown }>;
  signature?: unknown;
};

export const FACETS = [
  "hashes",
  "identity",
  "signedReference",
  "fields",
  "normalization",
  "checks",
  "codes",
  "diagnostics",
] as const;
export type Facet = (typeof FACETS)[number];

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const json = (value: unknown): Json => (value === undefined ? null : (value as Json));

/** JSON com as chaves ordenadas: a mesma árvore dá sempre o mesmo texto. */
export function canonical(value: unknown): string {
  if (value === undefined || value === null) return "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object")
    return `{${Object.keys(value)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** As faces comparadas de um resultado, cada uma com o significado que o nome diz. */
export function project(raw: unknown, bytes: Uint8Array): Record<Facet, Json> {
  const result = (raw ?? {}) as Result;
  const document = result.parsing?.document;
  const checks = result.checks ?? {};
  const stages = Object.keys(checks).sort();
  return {
    hashes: {
      input: sha256(bytes),
      metadata: json(result.metadata?.originalSha256),
      parsing: json(result.parsing?.metadata?.originalSha256),
      normalized: json(result.normalized?.metadata?.originalSha256),
    },
    identity: {
      model: json(result.metadata?.model),
      kind: json(document?.kind),
      key: json(document?.key),
    },
    signedReference: json(result.signature),
    fields: json(result.parsing),
    normalization: json(result.normalized),
    checks: Object.fromEntries(stages.map((s) => [s, json(checks[s]!.status)])),
    codes: Object.fromEntries(stages.map((s) => [s, json(checks[s]!.code)])),
    diagnostics: {
      source: json(result.metadata?.source),
      versions: json(result.metadata?.versions),
      unsupportedFields: json(result.metadata?.unsupportedFields),
    },
  };
}

/** Resumo revisado de um caso: digests até a profundidade 2 de cada face, status e códigos. */
export type CaseExpectation = {
  sha256: string;
  checks: Record<string, string>;
  digests: Record<string, string>;
};
export type Expectations = {
  format: "nfe-oracle/1";
  parser: string | null;
  evaluatedAt: string;
  source: string;
  cases: Record<string, CaseExpectation>;
};

/**
 * Profundidade dos digests por face: o campo do documento (`fields.document.products`) nas
 * árvores grandes, a propriedade nas pequenas. Status e códigos já ficam por extenso.
 */
const DEPTH: Record<Facet, number> = {
  hashes: 1,
  identity: 1,
  signedReference: 1,
  fields: 2,
  normalization: 2,
  checks: 0,
  codes: 0,
  diagnostics: 1,
};
/**
 * Digest do nó e de cada propriedade até a profundidade da face: localiza a divergência sem
 * guardar o valor. Uma lista conta como folha, para que 990 itens não virem 990 digests.
 */
function digests(path: string, value: Json, depth: number, out: Record<string, string>) {
  out[path] = sha256(canonical(value)).slice(0, 12);
  if (depth > 0 && value !== null && typeof value === "object" && !Array.isArray(value))
    for (const [k, v] of Object.entries(value)) digests(`${path}.${k}`, v, depth - 1, out);
  return out;
}

export function expectationOf(projection: Record<Facet, Json>): CaseExpectation {
  const checks = projection.checks as Record<string, string>;
  const codes = projection.codes as Record<string, string>;
  const out: Record<string, string> = {};
  for (const facet of FACETS) digests(facet, projection[facet], DEPTH[facet], out);
  return {
    sha256: (projection.hashes as { input: string }).input,
    checks: Object.fromEntries(Object.keys(checks).map((s) => [s, `${checks[s]}:${codes[s]}`])),
    digests: out,
  };
}

/** Nome que só o candidato tem pode trazer dado do documento: sai em hash. */
const unknownName = (key: string) => `#${sha256(key).slice(0, 8)}`;
const MISSING = Symbol("ausente");
type Leaf = Json | typeof MISSING;
const has = (node: Record<string, Json>, key: string) => Object.hasOwn(node, key);

/**
 * Folhas em que duas árvores JSON diferem, em ordem. Propriedade ausente difere de `null` e
 * lista de outro tamanho difere nos índices a mais, para que remover um campo não passe.
 */
export function diffPaths(
  a: Leaf,
  b: Leaf,
  path: string,
  out: Array<{ path: string; expected: Leaf; actual: Leaf }> = [],
) {
  const isObject = (v: Leaf): v is Record<string, Json> => v !== null && typeof v === "object";
  if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) {
    if (a === MISSING || b === MISSING ? a !== b : canonical(a) !== canonical(b))
      out.push({ path, expected: a, actual: b });
    return out;
  }
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  if (!Array.isArray(a)) keys.sort();
  // Os índices de verdade de uma lista; um nome que só parece número não é índice.
  const indexes = new Set(Array.isArray(b) ? Array.from(b, (_, i) => String(i)) : []);
  for (const k of keys) {
    const name = has(a, k) || indexes.has(k) ? k : unknownName(k);
    diffPaths(
      has(a, k) && a[k] !== undefined ? a[k] : MISSING,
      has(b, k) && b[k] !== undefined ? b[k] : MISSING,
      Array.isArray(a) ? `${path}[${name}]` : `${path}.${name}`,
      out,
    );
  }
  return out;
}

export type Divergence = {
  /** `expectation`: a referência saiu do revisado; `candidate`: o candidato saiu da referência. */
  against: "expectation" | "candidate";
  facet: Facet | "input" | "bytes" | "exception";
  path: string;
  expected: string;
  actual: string;
};
export type CaseReport = { id: string; origin: OracleCase["origin"]; divergences: Divergence[] };
export type OracleReport = {
  format: "nfe-oracle-report/1";
  candidate: string;
  evaluatedAt: string;
  source: string;
  cases: CaseReport[];
  summary: { cases: number; equal: number; divergent: number; byFacet: Record<string, number> };
};

const short = (value: Leaf) =>
  value === MISSING
    ? "ausente"
    : value === null
      ? "null"
      : `sha256:${sha256(canonical(value)).slice(0, 12)}`;
/** `status:código` em duas partes; só o primeiro `:` separa. */
const checkParts = (check: string) => {
  const colon = check.indexOf(":");
  return colon < 0 ? [check] : [check.slice(0, colon), check.slice(colon + 1)];
};
/**
 * Textos (status e códigos) e nomes (verificações e caminhos) que as expectativas revisadas
 * conhecem saem por extenso; qualquer outro, inclusive o que um candidato devolva no lugar do
 * código, sai em hash.
 */
function reviewed(expectations: Expectations) {
  const words = new Set(["ausente"]),
    names = new Set<string>();
  for (const { checks, digests: paths } of Object.values(expectations.cases)) {
    for (const [stage, check] of Object.entries(checks)) {
      names.add(stage);
      for (const word of checkParts(check)) words.add(word);
    }
    for (const path of Object.keys(paths)) names.add(path);
  }
  return { words, names };
}

const LIMIT = 20;
/**
 * Roda referência e candidato com os mesmos bytes, fonte e `evaluatedAt`. A referência é
 * conferida contra `expectations`; o candidato, contra a referência, caminho a caminho. Sem
 * candidato, só a primeira comparação vale.
 */
export function runOracle({
  cases,
  reference,
  candidate,
  candidateName = "referência",
  expectations,
  partial = false,
  options,
}: {
  cases: OracleCase[];
  reference: Processor;
  candidate?: Processor;
  candidateName?: string;
  expectations: Expectations;
  /** `cases` é só uma parte do corpus: expectativa sem caso não é divergência. */
  partial?: boolean;
  options: { source: string; evaluatedAt: string };
}): OracleReport {
  const { words, names } = reviewed(expectations);
  const safe = (text: string) => (words.has(text) ? text : short(text));
  const safeCheck = (check = "ausente") => checkParts(check).map(safe).join(":");
  const safeName = (name: string) => (names.has(name) ? name : unknownName(name));
  const shown = (facet: Facet, value: Leaf) =>
    (facet === "checks" || facet === "codes") && typeof value === "string"
      ? safe(value)
      : short(value);
  const reports: CaseReport[] = [];
  const known = new Set(Object.keys(expectations.cases));
  for (const entry of cases) {
    known.delete(entry.id);
    const divergences: Divergence[] = [];
    const expected = expectations.cases[entry.id];
    const inputSha = sha256(entry.bytes);
    if (!expected)
      divergences.push({
        against: "expectation",
        facet: "input",
        path: "case",
        expected: "ausente",
        actual: `sha256:${inputSha.slice(0, 12)}`,
      });
    else if (expected.sha256 !== inputSha)
      divergences.push({
        against: "expectation",
        facet: "input",
        path: "sha256",
        expected: `sha256:${expected.sha256.slice(0, 12)}`,
        actual: `sha256:${inputSha.slice(0, 12)}`,
      });
    // Cópias a cada chamada: nenhum processador altera os bytes ou as opções do outro.
    const call = (processor: Processor, input: Uint8Array) => {
      try {
        return { result: processor(input, { ...options }) };
      } catch {
        // A mensagem da exceção pode trazer o XML: só o fato entra no relatório.
        return { result: null, failed: true };
      }
    };
    const fromReference = call(reference, new Uint8Array(entry.bytes));
    if (fromReference.failed)
      divergences.push({
        against: "expectation",
        facet: "exception",
        path: "reference",
        expected: "resultado",
        actual: "exceção",
      });
    const ref = project(fromReference.result, entry.bytes);
    if (expected) {
      const got = expectationOf(ref);
      for (const stage of new Set([...Object.keys(expected.checks), ...Object.keys(got.checks)]))
        if (expected.checks[stage] !== got.checks[stage])
          divergences.push({
            against: "expectation",
            facet: "checks",
            path: safeName(stage),
            expected: safeCheck(expected.checks[stage]),
            actual: safeCheck(got.checks[stage]),
          });
      // Só o caminho mais fundo que diverge: o pai diverge sempre que um filho diverge.
      const changed = Object.keys({ ...expected.digests, ...got.digests }).filter(
        (p) => expected.digests[p] !== got.digests[p],
      );
      for (const path of changed.filter(
        (p) => !changed.some((q) => q !== p && (q.startsWith(p + ".") || q.startsWith(p + "["))),
      ))
        divergences.push({
          against: "expectation",
          facet: path.split(/[.[]/)[0] as Facet,
          path: safeName(path),
          expected: expected.digests[path] ?? "ausente",
          actual: got.digests[path] ?? "ausente",
        });
    }
    if (candidate) {
      const input = new Uint8Array(entry.bytes);
      const fromCandidate = call(candidate, input);
      if (fromCandidate.failed)
        divergences.push({
          against: "candidate",
          facet: "exception",
          path: "candidate",
          expected: "resultado",
          actual: "exceção",
        });
      const out = project(fromCandidate.result, entry.bytes);
      if (!Buffer.from(input).equals(entry.bytes))
        divergences.push({
          against: "candidate",
          facet: "bytes",
          path: "input",
          expected: `sha256:${inputSha.slice(0, 12)}`,
          actual: `sha256:${sha256(input).slice(0, 12)}`,
        });
      for (const facet of FACETS) {
        const paths = diffPaths(ref[facet], out[facet], facet);
        for (const leaf of paths.slice(0, LIMIT))
          divergences.push({
            against: "candidate",
            facet,
            path: leaf.path,
            expected: shown(facet, leaf.expected),
            actual: shown(facet, leaf.actual),
          });
        if (paths.length > LIMIT)
          divergences.push({
            against: "candidate",
            facet,
            path: `${facet} (+${paths.length - LIMIT} caminhos)`,
            expected: "…",
            actual: "…",
          });
      }
    }
    reports.push({ id: entry.id, origin: entry.origin, divergences });
  }
  // Expectativa sem caso: o corpus perdeu uma entrada revisada.
  for (const id of partial ? [] : known)
    reports.push({
      id,
      origin: "corpus",
      divergences: [
        {
          against: "expectation",
          facet: "input",
          path: "case",
          expected: "presente",
          actual: "ausente",
        },
      ],
    });
  const byFacet: Record<string, number> = {};
  for (const r of reports)
    for (const facet of new Set(r.divergences.map((d) => `${d.against}:${d.facet}`)))
      byFacet[facet] = (byFacet[facet] ?? 0) + 1;
  const divergent = reports.filter((r) => r.divergences.length).length;
  return {
    format: "nfe-oracle-report/1",
    candidate: candidateName,
    evaluatedAt: options.evaluatedAt,
    source: options.source,
    cases: reports,
    summary: { cases: reports.length, equal: reports.length - divergent, divergent, byFacet },
  };
}

/** Expectativas novas a partir da referência; quem atualiza revisa o diff antes do commit. */
export function buildExpectations(
  cases: OracleCase[],
  reference: Processor,
  options: { source: string; evaluatedAt: string },
): Expectations {
  const entries = cases.map((entry) => {
    const raw = reference(new Uint8Array(entry.bytes), options) as Result;
    return [entry.id, expectationOf(project(raw, entry.bytes)), raw] as const;
  });
  const versions = entries
    .map(([, , raw]) => (raw.metadata?.versions as { parser?: string } | undefined)?.parser)
    .find(Boolean);
  return {
    format: "nfe-oracle/1",
    parser: versions ?? null,
    evaluatedAt: options.evaluatedAt,
    source: options.source,
    cases: Object.fromEntries(entries.map(([id, expectation]) => [id, expectation])),
  };
}

/** Texto do relatório: uma linha por divergência, sem XML nem valor de campo. */
export function formatReport(report: OracleReport): string {
  const lines = [
    `oráculo NF-e · candidato ${report.candidate} · fonte ${report.source} · evaluatedAt ${report.evaluatedAt}`,
  ];
  for (const r of report.cases)
    for (const d of r.divergences)
      lines.push(
        `DIVERGE ${r.id} [${d.against === "expectation" ? "referência≠revisado" : "candidato≠referência"}] ${d.facet} ${d.path}: ${d.expected} → ${d.actual}`,
      );
  const { cases, equal, divergent, byFacet } = report.summary;
  lines.push(
    `${cases} casos: ${equal} iguais, ${divergent} divergentes` +
      (divergent
        ? ` (${Object.entries(byFacet)
            .map(([k, n]) => `${k} ${n}`)
            .join(", ")})`
        : ""),
  );
  return lines.join("\n");
}
