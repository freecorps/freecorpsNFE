/**
 * Runs `task` when the browser is idle (at most 5 s later); without idle callbacks (Safari), 2 s
 * after. Returns the cancel, for an effect's cleanup. The console uses it to download the code of
 * the likely next screen without competing with the current one (#566).
 */
export function whenIdle(task: () => void) {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(task, { timeout: 5000 });
    return () => cancelIdleCallback(id);
  }
  const timer = setTimeout(task, 2000);
  return () => clearTimeout(timer);
}

function savingData() {
  return (
    (globalThis.navigator as (Navigator & { connection?: { saveData?: boolean } }) | undefined)
      ?.connection?.saveData === true
  );
}

/** Asks for chunks when idle; a failure is left to the navigation, which asks again. */
export function preloadWhenIdle(...loads: (() => Promise<unknown>)[]) {
  return whenIdle(() => {
    if (savingData()) return;
    for (const load of loads) void load().catch(() => undefined);
  });
}

/**
 * Asks for chunks one at a time, in the order given, starting `afterMs` later. On a slow network
 * a burst of downloads would take the bandwidth from the page on screen and its data, which
 * arrive by then; in turn, each one leaves room (#605). Each waits for the browser to be idle;
 * without idle callbacks (Safari, the iPhone included) the next follows the previous at once, or
 * the 2 s of `whenIdle` per chunk would leave the last pages of the menu for half a minute later.
 * A failure moves on to the next. Returns the cancel.
 */
export function preloadInTurn(loads: readonly (() => Promise<unknown>)[], afterMs = 0) {
  const idle =
    typeof requestIdleCallback === "function"
      ? whenIdle
      : (task: () => void) => {
          const timer = setTimeout(task, 0);
          return () => clearTimeout(timer);
        };
  let stopped = false;
  let cancel = () => {};
  const next = (index: number) => {
    if (stopped || index >= loads.length || savingData()) return;
    cancel = idle(() => {
      void loads[index]!()
        .catch(() => undefined)
        .then(() => next(index + 1));
    });
  };
  const start = setTimeout(() => next(0), afterMs);
  return () => {
    stopped = true;
    clearTimeout(start);
    cancel();
  };
}
