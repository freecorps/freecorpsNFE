import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { plural } from "./format";

/**
 * A paginated list the server filters after reading each page (`companies.list` leaves the archived
 * companies out, #1040) may answer an empty page with more to read. That is not an empty list: it
 * reads on, as still loading, until something arrives or the list ends. Each page read is a call and
 * a subscription, so a list that is not on screen passes `fill` as false and stays as it came.
 */
export function useFilledPage<
  L extends { results: readonly unknown[]; status: string; loadMore: (n: number) => void },
>(list: L, fill = true): L {
  const { status, loadMore } = list;
  const empty = fill && !list.results.length && status !== "Exhausted";
  useEffect(() => {
    if (empty && status === "CanLoadMore") loadMore(20);
  }, [empty, status, loadMore]);
  return empty ? { ...list, status: "LoadingFirstPage" } : list;
}

/**
 * "Carregar mais" de uma assinatura paginada (`usePaginatedQuery`). É um botão comum, então não
 * envia o formulário em que estiver; some quando não há mais páginas. O nome acessível diz a
 * lista, porque uma página tem mais de uma, e o leitor de tela ouve com quantos itens ela ficou. A
 * região de status existe vazia desde o início, porque o leitor pode ignorar a que já nasce com
 * texto, e continua depois que o botão some, para anunciar também a última página.
 *
 * Onde o filtro ou o escopo muda sem remontar a tela, passe-o em `key`: uma consulta em cache volta
 * sem passar por `LoadingFirstPage`, e o pedido e o aviso da anterior ficariam nesta.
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
  // Só a página que a pessoa pediu é anunciada; uma lista que cresce sozinha não diz nada.
  const asked = useRef(false);
  const [said, setSaid] = useState("");
  useEffect(() => {
    // Outro filtro ou escopo: a lista recomeçou, e o aviso era da anterior.
    if (status === "LoadingFirstPage") setSaid("");
    else if (status !== "LoadingMore" && asked.current)
      // O total, não o que chegou: a lista é reativa e pode ganhar ou perder itens na espera.
      setSaid(
        `Lista de ${list} agora com ${loaded} ${plural(loaded, "item", "itens")}.${status === "Exhausted" ? " Não há mais itens." : ""}`,
      );
    else return;
    asked.current = false;
  }, [status, loaded, list]);
  return (
    <>
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button
          size="sm"
          loading={status === "LoadingMore"}
          loadingLabel="Carregando…"
          onClick={() => {
            asked.current = true;
            // Vazio entre dois pedidos, para o mesmo texto ser anunciado de novo.
            setSaid("");
            loadMore(count);
          }}
        >
          {"Carregar mais "}
          <span className="ui-visually-hidden">{list}</span>
        </Button>
      ) : null}
      <span role="status" className="ui-visually-hidden">
        {said}
      </span>
    </>
  );
}
