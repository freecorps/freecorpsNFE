import { useEffect } from "react";

/**
 * Forms disable their fields and buttons, or a whole `<fieldset>`, while they send (#657).
 * Disabling the focused control drops the focus on the page's body, and whoever uses the keyboard
 * or a screen reader is left nowhere when the answer arrives. This watches every control the
 * console disables: when the one with the focus (or the fieldset around it) is disabled, and the
 * control is enabled again while the focus still sits on the body, the focus goes back to it. A
 * click, or the focus reaching anything else meanwhile, forgets it.
 */
export function watchDisabledFocus(root: Document = document): () => void {
  // The last element that received the focus, and the disabled one waiting to get it back.
  let focused: Element | null = root.activeElement;
  let held: HTMLElement | null = null;
  const lost = () => !root.activeElement || root.activeElement === root.body;
  const observer = new MutationObserver((records) => {
    for (const { target } of records) {
      if (!(target instanceof HTMLElement)) continue;
      if (target.hasAttribute("disabled")) {
        // The browser may already have moved the focus to the body by the time this runs.
        const active = root.activeElement;
        const control =
          active && active !== root.body && target.contains(active)
            ? active
            : focused && target.contains(focused) && lost()
              ? focused
              : null;
        if (control instanceof HTMLElement) held = control;
      } else if (held && !held.matches(":disabled")) {
        const control = held;
        held = null;
        if (control.isConnected && lost()) control.focus({ preventScroll: true });
      }
    }
  });
  observer.observe(root, { attributes: true, attributeFilter: ["disabled"], subtree: true });
  const onFocus = (event: FocusEvent) => {
    focused = event.target instanceof Element ? event.target : null;
    if (event.target !== held) held = null;
  };
  const onPointer = () => {
    held = null;
  };
  root.addEventListener("focusin", onFocus);
  root.addEventListener("pointerdown", onPointer);
  return () => {
    observer.disconnect();
    root.removeEventListener("focusin", onFocus);
    root.removeEventListener("pointerdown", onPointer);
  };
}

/** `watchDisabledFocus` for the console's whole life (`Frame`). */
export function FocusKeeper() {
  useEffect(() => watchDisabledFocus(), []);
  return null;
}
