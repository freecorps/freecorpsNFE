import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { plural } from "./format";

/**
 * "Carregar mais" de uma assinatura paginada (`usePaginatedQuery`). É um botão comum, então não
 * envia o formulário em que estiver; some quando não há mais páginas. O nome acessível diz a
 * lista, porque uma página tem mais de uma, e o leitor de tela ouve quantos itens chegaram: a
 * região de status nasce no pedido e fica depois que o botão some, para anunciar também a última
 * página.
 */
export function More({
  list,
  status,
  results,
  loadMore,
  count = 20,
}: {
  /** O que a lista tem, no plural e em minúsculas ("convites"). */
  list: string;
  status: string;
  results: readonly unknown[];
  loadMore: (n: number) => void;
  /** Quantos itens a próxima página pede. */
  count?: number;
}) {
  const loaded = results.length;
  // Quantos itens a lista tinha quando a pessoa pediu mais; `null` sem pedido em aberto.
  const before = useRef<number | null>(null);
  const [arrived, setArrived] = useState<string | null>(null);
  useEffect(() => {
    // Outro filtro ou escopo: a lista recomeçou, e o aviso era da anterior.
    if (status === "LoadingFirstPage") setArrived(null);
    else if (status !== "LoadingMore" && before.current !== null) {
      const added = loaded - before.current;
      setArrived(
        `${added} ${plural(added, "item novo", "itens novos")} na lista de ${list}.${status === "Exhausted" ? " Não há mais itens." : ""}`,
      );
    } else return;
    before.current = null;
  }, [status, loaded, list]);
  return (
    <>
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button
          size="sm"
          loading={status === "LoadingMore"}
          loadingLabel="Carregando…"
          onClick={() => {
            before.current = loaded;
            setArrived("");
            loadMore(count);
          }}
        >
          {"Carregar mais "}
          <span className="ui-visually-hidden">{list}</span>
        </Button>
      ) : null}
      {arrived !== null && (
        <span role="status" className="ui-visually-hidden">
          {arrived}
        </span>
      )}
    </>
  );
}
