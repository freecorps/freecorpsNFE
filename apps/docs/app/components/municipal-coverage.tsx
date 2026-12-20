import { useEffect, useState } from "react";
import type { CoverageClass } from "../../../../scripts/lib/municipal-coverage";
import { findMunicipalities, parseCoverage } from "../lib/municipal-coverage.ts";

const labels: Record<CoverageClass, string> = {
  sefin: "Sefin Nacional · Todos os regimes",
  "simples-only": "Sefin Nacional · Só Simples Nacional, incluindo MEI",
  "own-route":
    "Canal próprio indisponível em produção para não optantes. Quem optou pelo Simples emite pela Sefin Nacional desde novembro de 2026.",
  outside: "Sem cobertura pela plataforma",
};

/** Exceção que a classe sozinha não conta (São Paulo, #963). */
const exceptions: Record<string, string> = {
  "3550308":
    "Exceção: a empresa que saiu do Simples e continua no Emissor Nacional também emite, com a declaração no perfil.",
};

type Data = ReturnType<typeof parseCoverage>;

export function MunicipalCoverage() {
  const [data, setData] = useState<Data>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  useEffect(() => {
    void import("../lib/coverage.json")
      .then((module) => setData(parseCoverage(module.default)))
      .catch(() => setFailed(true));
  }, [attempt]);
  if (failed)
    return (
      <p role="alert">
        Não foi possível carregar a cobertura.{" "}
        <button
          type="button"
          className="cursor-pointer underline"
          onClick={() => {
            setFailed(false);
            setAttempt((value) => value + 1);
          }}
        >
          Tentar novamente
        </button>
        {attempt > 0 && (
          <>
            {" "}
            ou <a href="/docs/cobertura-nfse">recarregar a página</a>
          </>
        )}
      </p>
    );
  if (!data) return <p role="status">Carregando municípios…</p>;
  const matches = findMunicipalities(data.rows, query);
  return (
    <div className="not-prose municipal-search">
      <label htmlFor="municipality">Município e UF ou código IBGE</label>
      <input
        id="municipality"
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Ex. Recife/PE ou 2611606"
      />
      <div>
        <div role="status">
          {query.trim() &&
            (matches.length === 0
              ? "Nenhum município encontrado. Confira a grafia, a UF ou os sete dígitos do IBGE."
              : matches.length === 1
                ? "1 município encontrado."
                : `${matches.length} municípios encontrados.${matches.length > 5 ? " Veja os cinco primeiros ou refine a busca." : ""}`)}
        </div>
        {matches.slice(0, 5).map(([code, name, state, coverage]) => (
          <div className="municipal-result" key={code}>
            <strong>
              {name}/{state}
            </strong>{" "}
            · IBGE {code}
            <div>{labels[coverage]}</div>
            {exceptions[code] && <div>{exceptions[code]}</div>}
          </div>
        ))}
      </div>
      <small>
        Planilha de adesão de {data.date} · {data.rows.length.toLocaleString("pt-BR")} municípios
      </small>
    </div>
  );
}
