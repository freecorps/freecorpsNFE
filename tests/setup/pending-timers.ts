import { afterAll, vi } from "vite-plus/test";

/**
 * Cancela, no fim de cada arquivo de teste, os timers reais que ele criou e deixou pendentes. Um
 * timer pendente (uma função agendada do convex-test, por exemplo) dispararia no arquivo seguinte
 * do worker, que nem conhece o banco que ele usa. Com um worker por arquivo o risco é outro: o
 * nanostores adia por 1 s a limpeza da sessão do Better Auth, e ela dispararia com o jsdom já
 * desmontado, fora de qualquer teste (#1086). Os hooks de setup rodam por arquivo, e o `afterAll`
 * daqui roda depois dos do próprio arquivo e antes do desmonte do ambiente.
 *
 * Um prazo acima de 32 bits também fica pendente até lá: o Node o dispararia em 1 ms, e o expurgo
 * de 30 dias do convex-test rodaria no meio do teste (#1271). `platform/test-setup.ts` já liga o
 * `setTimeout` falso; aqui ficam o teste que volta ao real depois de `platformTest()` e a função
 * ainda em andamento quando o teste termina. Não reprova, porque esse segundo caso depende do ritmo
 * da máquina.
 */
type Timer = ReturnType<typeof setTimeout>;
const MAX_DELAY = 2 ** 31 - 1;
const fit = (delay?: number) => (Number(delay) > MAX_DELAY ? MAX_DELAY : delay);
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
      fit(delay),
      ...args,
    );
    timers.add(timer);
    return timer;
  }) as typeof setTimeout;
  globalThis.setInterval = ((
    handler: (...values: unknown[]) => void,
    delay?: number,
    ...args: unknown[]
  ) => {
    const timer: Timer = interval(handler, fit(delay), ...args);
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
