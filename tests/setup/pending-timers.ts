import { afterAll, afterEach, expect, vi } from "vite-plus/test";

/**
 * Cancela, no fim de cada arquivo de teste, os timers reais que ele criou e deixou pendentes. Um
 * timer pendente (uma função agendada do convex-test, por exemplo) dispararia no arquivo seguinte
 * do worker, que nem conhece o banco que ele usa. Com um worker por arquivo o risco é outro: o
 * nanostores adia por 1 s a limpeza da sessão do Better Auth, e ela dispararia com o jsdom já
 * desmontado, fora de qualquer teste (#1086). Os hooks de setup rodam por arquivo, e o `afterAll`
 * daqui roda depois dos do próprio arquivo e antes do desmonte do ambiente.
 *
 * Reprova também o teste que passa a um timer real um prazo acima de 32 bits: o Node o dispararia
 * em 1 ms, e um expurgo de 30 dias do convex-test rodaria no meio do teste (#1271). O timer fica
 * pendente, e o erro sai no fim do teste, porque lançado aqui um `catch` do código o esconderia.
 */
type Timer = ReturnType<typeof setTimeout>;
const state = globalThis as typeof globalThis & {
  __fileTimers?: Set<Timer>;
  __overflowedTimers?: Error[];
};
const MAX_DELAY = 2 ** 31 - 1;

// Uma vez por worker: registra os timers reais que cada arquivo cria.
if (!state.__fileTimers) {
  const timers = new Set<Timer>();
  state.__fileTimers = timers;
  const overflowed: Error[] = [];
  state.__overflowedTimers = overflowed;
  const fit = (delay?: number) => {
    if (!(Number(delay) > MAX_DELAY)) return delay;
    overflowed.push(
      new RangeError(
        `Timer real de ${delay} ms, criado em "${expect.getState().currentTestName}" ou por trabalho que ele deixou em andamento: o Node o dispararia em 1 ms. Use timers falsos ("setTimeout" e "clearTimeout" no toFake); na plataforma, basta fixar a data antes de platformTest().`,
      ),
    );
    return MAX_DELAY;
  };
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

const refuseOverflow = () => {
  const [first] = state.__overflowedTimers!.splice(0);
  if (first) throw first;
};
afterEach(refuseOverflow);
afterAll(() => {
  // Antes de cancelar: com timers falsos, `clearTimeout` não alcança os reais.
  vi.useRealTimers();
  for (const timer of state.__fileTimers!) clearTimeout(timer);
  state.__fileTimers!.clear();
  // O que passou do prazo fora de um teste: num `beforeAll` ou entre dois testes.
  refuseOverflow();
});
