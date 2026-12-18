/**
 * Justificativa (`xJust`) do cancelamento e da inutilização, sem parser nem assinatura: a mutation
 * que aceita o pedido a confere antes de criar a operação, e a montagem confere de novo.
 */
import { fail } from "../errors.js";

/** TString: Latin-1 imprimível, sem espaço nas pontas. */
const TEXT = /^[!-\u00FF](?:[ -\u00FF]*[!-\u00FF])?$/;

/** 15 a 255 caracteres do TString; recusa com `NFE_JUSTIFICATION_INVALID`. */
export function checkJustification(raw: unknown): string {
  if (
    typeof raw !== "string" ||
    raw.length < 15 ||
    raw.length > 255 ||
    !TEXT.test(raw) ||
    /[\u007F-\u009F]/.test(raw)
  )
    fail("NFE_JUSTIFICATION_INVALID", "justification");
  return raw;
}
