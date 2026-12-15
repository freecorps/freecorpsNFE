import type { CoverageClass } from "../../../../scripts/lib/municipal-coverage";

type Municipality = [string, string, string, CoverageClass];

export function parseCoverage(data: { date: string; rows: string[][] }) {
  const rows = data.rows.map(([code, name, state, coverage]): Municipality => {
    if (
      !code ||
      !name ||
      !state ||
      (coverage !== "sefin" &&
        coverage !== "own-route" &&
        coverage !== "simples-only" &&
        coverage !== "outside")
    )
      throw new Error("Cobertura inválida");
    return [code, name, state, coverage];
  });
  return { date: data.date, rows };
}

function normalize(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function findMunicipalities(rows: Municipality[], query: string) {
  const term = normalize(query);
  if (!term) return [];
  if (/^\d+$/.test(term)) return rows.filter(([code]) => code === term);
  const qualified = /^(.+?)\s*[/,-]\s*([a-z]{2})$/i.exec(query.trim());
  const uf = qualified?.[2]?.toUpperCase();
  const prefix = normalize(qualified?.[1] ?? query);
  if (!prefix) return [];
  const matches = rows.filter(([, name, state]) =>
    uf
      ? state === uf && normalize(name).startsWith(prefix)
      : normalize(name + " " + state).startsWith(term),
  );
  return matches.sort((a, b) => a[1].localeCompare(b[1], "pt-BR") || a[2].localeCompare(b[2]));
}
