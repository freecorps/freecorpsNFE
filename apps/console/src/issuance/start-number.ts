import { useState, type FormEvent } from "react";
import { REFUSED_FALLBACK, errorCode, messageForError } from "../lib/errors";

/** What identifies a numbering: the same series counts apart in each environment. */
type NumberingKey = { environment: "sandbox" | "production"; series: string };
const same = (a: NumberingKey, b: NumberingKey) =>
  a.environment === b.environment && a.series === b.series;

/**
 * State of the first-number form of the NF-e and of the DPS. The number belongs to the numbering
 * on screen: the first free one at first, then only the person changes it. When it stops being
 * free it empties and asks for a choice, because the server would accept the number in any other
 * free one, production included; `lost` tells which one left before the edit was saved
 * (#1254, #1284).
 */
export function useStartNumber<Row extends NumberingKey & { locked: boolean }>(
  rows: Row[] | undefined,
  form: {
    seriesId: string;
    numberId: string;
    maxDigits: number;
    chooseMessage: string;
    invalidMessage: string;
    /** Refusal of the server that belongs to the number field. */
    invalidCode: string;
    /** They name the numbering: by the time the answer arrives, the form may show another one. */
    refusals: (target: Row) => Record<string, string>;
    saved: (target: Row, start: number) => string;
    save: (target: Row, start: number) => Promise<{ start: number; changed: boolean }>;
  },
) {
  // `undefined` before the first answer, `null` while the form waits for a choice.
  const [selected, setSelected] = useState<NumberingKey | null>(),
    [editing, setEditing] = useState(false),
    [lost, setLost] = useState<(NumberingKey & { reserved: boolean }) | null>(null),
    [start, setStart] = useState(""),
    [busy, setBusy] = useState(false),
    [seriesError, setSeriesError] = useState(""),
    [fieldError, setFieldError] = useState(""),
    [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const open = rows?.filter((row) => !row.locked) ?? [];
  const target = selected ? open.find((row) => same(row, selected)) : undefined;
  if (selected === undefined && open[0]) setSelected(open[0]);
  if (selected && rows && !target) {
    if (editing) {
      const { environment, series } = selected;
      setLost({ environment, series, reserved: rows.some((row) => same(row, selected)) });
    }
    setEditing(false);
    setSelected(null);
    setStart("");
    setFieldError("");
    if (feedback?.error) setFeedback(null);
  }
  return {
    open,
    target,
    lost,
    start,
    busy,
    seriesError,
    fieldError,
    feedback,
    choose: (row: Row | undefined) => {
      if (!row) return;
      setSelected(row);
      // The number belongs to the numbering it was typed for, also when the person moves on.
      setStart("");
      setFieldError("");
      setEditing(true);
      setLost(null);
      setSeriesError("");
      setFeedback(null);
    },
    type: (value: string) => {
      setStart(value);
      if (target) setEditing(true);
    },
    submit: async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (busy) return;
      setFeedback(null);
      if (!target) {
        setSeriesError(form.chooseMessage);
        document.getElementById(form.seriesId)?.focus();
        return;
      }
      const value = start.trim();
      if (!/^[1-9]\d*$/.test(value) || value.length > form.maxDigits) {
        setFieldError(value ? form.invalidMessage : "Informe o número inicial da série.");
        document.getElementById(form.numberId)?.focus();
        return;
      }
      setFieldError("");
      setBusy(true);
      try {
        const result = await form.save(target, Number(value));
        // Saved: a reservation from here on, even one that came before this answer, loses nothing.
        setEditing(false);
        setLost(null);
        setFeedback({
          error: false,
          text: result.changed ? form.saved(target, result.start) : "O número inicial já era esse.",
        });
      } catch (error) {
        const text = messageForError(
          error,
          form.refusals(target),
          "Não foi possível salvar. Confira sua conexão e tente novamente.",
          REFUSED_FALLBACK,
        );
        if (errorCode(error) === form.invalidCode) setFieldError(text);
        else setFeedback({ error: true, text });
      } finally {
        setBusy(false);
      }
    },
  };
}
