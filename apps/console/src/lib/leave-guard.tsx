import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { trimPathRight, useBlocker } from "@tanstack/react-router";
import { ConfirmDialog } from "../ui/dialog";
import { closePopups } from "../ui/focus";

/** An exit waiting for the person's answer. */
type Exit = {
  go: () => void;
  stay: () => void;
  /** The form left the screen before the answer. */
  drop: () => void;
  /** It ends on this same page, without its query. */
  samePage?: boolean;
};

/** The form on screen that may ask before an exit; one at a time, `null` without one. */
let current: ((exit: Exit) => void) | null = null;

/**
 * Runs an exit that changes something before (or without) navigating: another organization or
 * environment, the logout, "Descartar". The router's blocker only sees the navigation, too late
 * for them. Without an altered form on screen, it runs at once. With `samePage`, it ends on the page
 * already open, without its query: a form that stays there loses nothing and is not asked about.
 */
export function leaveForm(run: () => void, samePage = false) {
  // Never run without the answer: a form that leaves the screen first takes the question with it.
  const nothing = () => undefined;
  if (current) current({ go: run, stay: nothing, drop: nothing, samePage });
  else run();
}

/** Same page: the router opens it with or without the slash at the end of the address. */
export const samePath = (a: string, b: string) => trimPathRight(a) === trimPathRight(b);

/** Same content, whatever the order of the keys. */
function same(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return Object.is(a, b);
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length && keys.every((key) => same(left[key], right[key]))
  );
}

/**
 * Asks before leaving a form whose content is not kept anywhere (#1026): on navigation and Back
 * (the router's blocker), on the exits of `leaveForm`, and, by the browser's own notice, on
 * closing or reloading the tab. Only with `value` different from what the form opened with.
 *
 * A form that leaves by itself (the session ended, the connection dropped) asks nothing. A
 * navigation still waiting for the answer goes on, or the address and the page would disagree; an
 * exit of `leaveForm` is dropped.
 */
export function useLeaveGuard<T>({
  value,
  description,
  sent = false,
  stays = () => true,
}: {
  /** What the person fills. What it holds on the first render does not count as altered. */
  value: T;
  /** What happens to the content, or to the request already sent, on leaving. */
  description: string;
  /** A request left and its answer is unknown: leaving does not undo it. */
  sent?: boolean;
  /** Whether this same page, with another query, still shows this form. */
  stays?: (search: Record<string, unknown>) => boolean;
}): {
  dialog: ReactNode;
  /**
   * The server kept `value`: nothing to ask about it anymore. `false` when the person already
   * left or was leaving, so the form must not take them elsewhere.
   */
  finish: (value: T) => boolean;
  /** `value` may go without asking, until it changes; an exit already waiting keeps waiting. */
  release: (value: T) => void;
} {
  const [initial] = useState(value);
  const [open, setOpen] = useState(false);
  const latest = useRef({ value, stays });
  useLayoutEffect(() => {
    latest.current = { value, stays };
  });
  /** The content that may go without asking: saved, or given up in the dialog. */
  const released = useRef<{ value: T } | null>(null);
  const waiting = useRef<Exit | null>(null);
  const gone = useRef(false);

  function altered() {
    const now = latest.current.value;
    return !same(now, initial) && !(released.current && same(now, released.current.value));
  }
  function ask(exit: Exit) {
    const stays = exit.samePage && latest.current.stays({});
    if (!altered() || stays) return exit.go();
    // A newer exit (Back pressed twice) takes the place of the one waiting.
    waiting.current = exit;
    closePopups();
    setOpen(true);
  }
  function answer(leave: boolean) {
    const exit = waiting.current;
    waiting.current = null;
    setOpen(false);
    if (!exit) return;
    if (!leave) return exit.stay();
    released.current = { value: latest.current.value };
    gone.current = true;
    exit.go();
  }

  useBlocker({
    enableBeforeUnload: altered,
    shouldBlockFn: ({ current: from, next }) => {
      if (
        samePath(from.pathname, next.pathname) &&
        latest.current.stays(next.search as Record<string, unknown>)
      ) {
        // Also Forward, back to this page, with the question open: there is no exit anymore.
        waiting.current = null;
        setOpen(false);
        return false;
      }
      return new Promise<boolean>((resolve) =>
        ask({
          go: () => resolve(false),
          stay: () => resolve(true),
          drop: () => resolve(false),
        }),
      );
    },
  });
  const askLatest = useRef(ask);
  useLayoutEffect(() => {
    askLatest.current = ask;
  });
  useEffect(() => {
    const guard = (exit: Exit) => askLatest.current(exit);
    current = guard;
    gone.current = false;
    return () => {
      if (current === guard) current = null;
      gone.current = true;
      const exit = waiting.current;
      waiting.current = null;
      exit?.drop();
    };
  }, []);

  function release(kept: T) {
    released.current = { value: kept };
  }
  return {
    release,
    finish(kept) {
      release(kept);
      if (waiting.current) answer(true);
      return !gone.current;
    },
    dialog: (
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          if (!next) answer(false);
        }}
        title={sent ? "Sair sem ver a resposta?" : "Descartar o que você preencheu?"}
        description={description}
        confirmLabel={sent ? "Sair desta tela" : "Descartar e sair"}
        busyLabel="Saindo…"
        cancelLabel={sent ? "Ficar nesta tela" : "Continuar preenchendo"}
        // The second click of a double click on the link that opened it decides nothing.
        settleMs={350}
        returnFocusTo={() => document.getElementById("main")}
        onConfirm={async () => {
          answer(true);
          return "";
        }}
      />
    ),
  };
}
