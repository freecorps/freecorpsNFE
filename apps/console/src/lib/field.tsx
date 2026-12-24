import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from "react";
import { Icon } from "../ui/icons";
import { focusLost, personActed } from "./screen";

/** A edição dos campos não deve roubar o foco após uma recusa. */
export function useFocusOnRequest(request: number | null, focus: () => void) {
  const moveFocus = useEffectEvent(focus);
  useEffect(() => {
    if (request) moveFocus();
  }, [request]);
}

/**
 * The next step of a screen that changes without changing its address (#1138): the control that
 * was used leaves with its step, and the focus goes to `target` of the new one. Give each step its
 * own `key`, or React hands the old control over to the new step, with the focus and the pending
 * click. Like after a navigation (`ScreenAnnouncer`), the focus stays where it is on a cold load
 * and when the person moved on to another control; the page's `h1`, where a navigation leaves it, is
 * not one. A screen that can be mounted again in the middle of its steps passes where it starts,
 * `from`.
 */
export function useStepFocus(step: string, target: () => HTMLElement | null, from = step) {
  const shown = useRef(from);
  const due = useRef(false);
  // On every render, not only when the step changes: a wait may stand in the place of the new step
  // (the login checks the session again after the password), and its field comes later.
  useEffect(() => {
    if (shown.current !== step) {
      shown.current = step;
      due.current = true;
    }
    const next = due.current && target();
    if (!next) return;
    due.current = false;
    if (personActed() && (focusLost() || document.activeElement?.matches("h1"))) next.focus();
  });
}

export const describedBy = (id: string, error?: string, help?: unknown) =>
  [help ? `${id}-help` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;

/**
 * Props for the control of a field (`FormField` of `ui/form.tsx`): invalid state and the texts
 * that describe it.
 */
export const controlProps = (id: string, error?: string, help?: unknown) => ({
  id,
  "aria-invalid": error ? (true as const) : undefined,
  "aria-describedby": describedBy(id, error, help),
});

export type FieldErrors = Record<string, string>;

/** Moves the focus to the element and keeps its label in view. */
export function focusField(id: string) {
  const element = document.getElementById(id);
  element?.focus({ preventScroll: true });
  element?.scrollIntoView?.({ block: "center" });
}

/**
 * What the controls' own rules (`required`, `type`, `min`…) refuse, in the order of the form, with
 * the screen's message for each id. Spaces alone count as empty: the server trims before checking.
 */
export function invalidFields(form: HTMLFormElement, messages: FieldErrors): FieldErrors {
  const errors: FieldErrors = {};
  for (const control of form.elements as HTMLCollectionOf<HTMLInputElement>) {
    const message = messages[control.id];
    if (
      message &&
      control.willValidate &&
      (!control.validity.valid || (control.required && !control.value.trim()))
    )
      errors[control.id] = message;
  }
  return errors;
}

/**
 * The field errors of a form that sends and says what is missing, instead of the browser's bubble
 * (#1028). `props` goes on the `<form>`: changing a field forgets its own error. A refusal takes
 * the focus to its first field, once the form is enabled again (`busy`); one that comes from the
 * server (`place`) leaves the focus alone when the person has moved on to something else.
 */
export function useFieldErrors(busy = false) {
  const [state, setState] = useState(noFieldErrors);
  useFocusOnRequest(busy ? null : state.request, () => focusFirst(state));
  return fieldErrors(state.errors, setState);
}
/** The first in the order of the page, whatever the order of the checks. */
function focusFirst({ errors, late }: typeof noFieldErrors) {
  const controls = document.querySelectorAll("[aria-invalid]");
  const first = [...controls].find(({ id }) => errors[id]);
  if (first && (!late || focusLost() || first.closest("form")?.contains(document.activeElement)))
    focusField(first.id);
}
const noFieldErrors = { errors: {} as FieldErrors, request: 0, late: false };
/** Out of the hook, so the React Compiler does not grow the chunk every page downloads. */
function fieldErrors(
  errors: FieldErrors,
  setState: Dispatch<SetStateAction<typeof noFieldErrors>>,
) {
  /** Shows what the screen refuses, or clears the errors; `true` when there is nothing to send. */
  const refuse = (next: FieldErrors, late = false) => {
    setState(({ request }) => ({ errors: next, request: request + 1, late }));
    return Object.keys(next).length > 0;
  };
  /** For a field filled by the change of another one; the field's own change does it alone. */
  const forget = (id: string) =>
    setState((current) =>
      current.errors[id] ? { ...current, errors: { ...current.errors, [id]: "" } } : current,
    );
  return {
    errors,
    control: (id: string, help?: unknown) => controlProps(id, errors[id], help),
    refuse,
    forget,
    /**
     * Puts the server's message on the field it refused. Returns what is left for the form's
     * general notice: nothing, or the whole message when the refusal names no field.
     */
    place: (id: string | undefined, message: string) =>
      id && refuse({ [id]: message }, true) ? "" : message,
    props: {
      noValidate: true,
      onChange: ({ target }: FormEvent<HTMLFormElement>) => forget((target as HTMLElement).id),
    },
  };
}

/**
 * Error summary at the top of a form: receives the focus when the form is refused and links to
 * each field in form order. `fields` maps element id → label; ids without a label are skipped.
 */
export function ErrorSummary({
  id,
  title,
  errors,
  fields,
  general,
  focusKey,
}: {
  id: string;
  title: string;
  errors: FieldErrors;
  fields: Array<[id: string, label: string]>;
  /** Message without a field, as a server rejection of the whole request. */
  general?: string;
  /** Changes on every refused submit, so a repeated refusal moves the focus again. */
  focusKey: number;
}) {
  // Drawn only when a form is refused: the compiled cache weighs more on every page than it saves.
  "use no memo";
  const ref = useRef<HTMLDivElement>(null);
  const listed = fields.filter(([field]) => errors[field]);
  const visible = listed.length > 0 || Boolean(general);
  useFocusOnRequest(focusKey, () => {
    if (visible) {
      ref.current?.focus({ preventScroll: true });
      ref.current?.scrollIntoView?.({ block: "start" });
    }
  });
  if (!visible) return null;
  // The danger callout of `ui/`, focusable: it receives the focus on every refused submit.
  return (
    <div
      ref={ref}
      className="ui-callout ui-callout--danger"
      role="alert"
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
    >
      <Icon name="danger" />
      <div className="ui-callout__body">
        <h3 id={`${id}-title`} className="ui-callout__title">
          {title}
        </h3>
        {general && <p className="ui-callout__content">{general}</p>}
        {listed.length > 0 && (
          <ul className="ui-callout__content ui-callout__list">
            {listed.map(([field, label]) => (
              <li key={field}>
                <a
                  className="ui-link"
                  href={`#${field}`}
                  onClick={(event) => {
                    event.preventDefault();
                    focusField(field);
                  }}
                >
                  {label}: {errors[field]}
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
