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

/** Asks for chunks when idle; a failure is left to the navigation, which asks again. */
export function preloadWhenIdle(...loads: (() => Promise<unknown>)[]) {
  return whenIdle(() => {
    for (const load of loads) void load().catch(() => undefined);
  });
}
