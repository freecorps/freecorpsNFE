import { useEffect, useEffectEvent } from "react";
import { restoreFocus } from "../ui/focus";
import { focusField } from "./field";
import { focusLost } from "./screen";

/**
 * The focus of a form that a button opens beside a list (#1363). While `open` holds, the form is on
 * the page: opening takes the focus to `field`, the id of its first field; closing it, by any
 * control or by its success, gives the focus back to the button, or to `fallback` when the button
 * left or cannot take it. Whoever moved on to another control stays there. An `open` with a new
 * identity on each click brings the focus back to a form that was already open.
 */
export function useOpenForm(open: unknown, field: string, fallback: () => HTMLElement | null) {
  const activate = useEffectEvent(() => {
    const opener = document.activeElement;
    focusField(field);
    return () => {
      if (!focusLost()) return;
      restoreFocus(opener, fallback());
      // The form may have been far taller than the screen: its button is not always in view.
      if (!focusLost()) document.activeElement?.scrollIntoView?.({ block: "nearest" });
    };
  });
  useEffect(() => {
    if (open) return activate();
  }, [open]);
}

/**
 * With a secret still on the page, takes the focus to it and answers `true`: the button that would
 * put another form in its place waits, since the secret cannot be read again. The same while a form
 * is being sent, when the secret may be on its way.
 */
export function secretWaits(id: string) {
  const waits = document.getElementById(id) !== null;
  if (waits) focusField(id);
  return waits || document.querySelector('form[aria-busy="true"]') !== null;
}
