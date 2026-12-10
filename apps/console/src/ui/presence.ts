import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/**
 * Mantém uma camada (diálogo, menu, paleta) montada enquanto a saída anima. Ao fechar, a camada
 * recebe `closing` e só desmonta quando as animações dela terminam, lidas pela Web Animations
 * API: a duração continua nos tokens do CSS, e com `prefers-reduced-motion` (tokens em 0 ms) ou
 * sem a API (jsdom) a camada sai na hora. Reabrir durante a saída cancela a desmontagem.
 */
export function usePresence(open: boolean, layer: RefObject<HTMLElement | null>) {
  const [mounted, setMounted] = useState(open);
  const [wasOpen, setWasOpen] = useState(open);
  // Montar acompanha a abertura no mesmo render; fechar espera a saída.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setMounted(true);
  }
  const closing = mounted && !open;
  const run = useRef(0);
  useLayoutEffect(() => {
    if (!closing) return;
    const current = ++run.current;
    // Um indicador em laço (carregando) nunca termina: só a saída conta.
    const animations = (layer.current?.getAnimations?.({ subtree: true }) ?? []).filter(
      (animation) => animation.effect?.getComputedTiming().endTime !== Infinity,
    );
    // Sem saída para esperar, desmonta antes da pintura, sem um quadro a mais.
    if (!animations.length) {
      setMounted(false);
      return;
    }
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (run.current === current) setMounted(false);
    });
    return () => {
      run.current++;
    };
  }, [closing, layer]);
  return { mounted, closing };
}
