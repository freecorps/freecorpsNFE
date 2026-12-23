import { afterAll, vi } from "vite-plus/test";

/**
 * Cancela, no fim de cada arquivo de teste, os timers reais que ele criou e deixou pendentes. Um
 * timer pendente (uma função agendada do convex-test, por exemplo) dispararia no arquivo seguinte
 * do worker, que nem conhece o banco que ele usa. Com um worker por arquivo o risco é outro: o
 * nanostores adia por 1 s a limpeza da sessão do Better Auth, e ela dispararia com o jsdom já
 * desmontado, fora de qualquer teste (#1086). Os hooks de setup rodam por arquivo, e o `afterAll`
 * daqui roda depois dos do próprio arquivo e antes do desmonte do ambiente.
 */
type Timer = ReturnType<typeof setTimeout>;
const state = globalThis as typeof globalThis & { __fileTimers?: Set<Timer> };

// Uma vez por worker: registra os timers reais que cada arquivo cria.
if (!state.__fileTimers) {
  const timers = new Set<Timer>();
  state.__fileTimers = timers;
  const { setTimeout: timeout, setInterval: interval } = globalThis;
  globalThis.setTimeout = ((
    handler: (...values: unknown[]) => void,
    delay?: number,
    ...args: unknown[]
  ) => {
    const timer: Timer = timeout(
      (...values: unknown[]) => {
        timers.delete(timer);
        handler(...values);
      },
      delay,
      ...args,
    );
    timers.add(timer);
    return timer;
  }) as typeof setTimeout;
  globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
    const timer = interval(...args);
    timers.add(timer);
    return timer;
  }) as typeof setInterval;
}

afterAll(() => {
  // Antes de cancelar: com timers falsos, `clearTimeout` não alcança os reais.
  vi.useRealTimers();
  for (const timer of state.__fileTimers!) clearTimeout(timer);
  state.__fileTimers!.clear();
});
