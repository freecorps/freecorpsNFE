/** O que `#root` diz quando o código do painel não chegou (`console-entry.ts`). */
export const bootFailure =
  "Não foi possível carregar o painel. Recarregue a página para tentar novamente.";

/**
 * A falha de carga no lugar do aviso de carregamento (`boot-loading.css`), no meio da tela e sem o
 * indicador, que diria que algo ainda carrega. Sem o aviso (uma página legal estática), o texto
 * toma o `#root`, como antes.
 */
export function showBootFailure(root: HTMLElement | null) {
  if (!root) return;
  const label = root.querySelector(".boot-loading__label");
  root.querySelector(".boot-loading__spinner")?.remove();
  if (label) label.textContent = bootFailure;
  else root.textContent = bootFailure;
}
