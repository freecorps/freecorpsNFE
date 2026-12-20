// The same pure rules the import applies to a key (fiscal-nfe `validateIdentity`).
import {
  validateAccessKey,
  type AccessKeyParts,
  type AccessKeyReason,
} from "../../../../packages/fiscal-core/src/accessKey";

/**
 * An NF-e access key typed or pasted by a person: the DANFE lookup and the capture's key recovery
 * (#549) read it the same way and explain a wrong key in the same words, before anything leaves.
 */

/**
 * The key as printed on a DANFE: groups of four separated by spaces, sometimes dots, hyphens or
 * slashes, and line breaks when copied from a PDF. Removes only those and uppercases; never
 * completes or replaces a character.
 */
export function normalizeKeyInput(input: string): string {
  return input.replace(/[\s./-]+/g, "").toUpperCase();
}

export type Checked =
  | { ok: true; parts: AccessKeyParts; key: string }
  | { ok: false; message: string };

/** What is wrong with the typed text, in words that point to the place in the DANFE. */
export function checkKeyInput(input: string): Checked {
  const key = normalizeKeyInput(input);
  if (!key) return { ok: false, message: "Digite ou cole a chave de acesso impressa no DANFE." };
  const foreign = /[^0-9A-Z]/.exec(key);
  if (foreign)
    return {
      ok: false,
      message: `A chave só tem números e, no CNPJ do emitente, letras. Remova “${foreign[0]}”.`,
    };
  const result = validateAccessKey(key);
  if (result.ok) return { ok: true, parts: result.parts, key };
  return { ok: false, message: reasonMessage(result.reason, key) };
}
function reasonMessage(reason: AccessKeyReason, key: string): string {
  switch (reason) {
    case "length":
      return key.length < 44
        ? `A chave tem ${key.length} de 44 posições. Confira no DANFE se faltou algum grupo.`
        : `A chave tem ${key.length} posições, mais que as 44 de uma NF-e. Confira se outro número entrou junto.`;
    case "characters": {
      // Letters only in positions 7 to 18, the alphanumeric part of the issuer's CNPJ.
      const head = key.slice(0, 6).search(/[A-Z]/);
      const position = head >= 0 ? head + 1 : 19 + key.slice(18).search(/[A-Z]/);
      return `Há uma letra na posição ${position}. Letras só aparecem nas posições 7 a 18, do CNPJ do emitente; confira se é um número.`;
    }
    case "check_digit":
      return "O dígito verificador (última posição) não confere com as outras 43. Algum caractere está diferente do DANFE: confira a chave grupo por grupo.";
    case "model":
      return key.slice(20, 22) === "65"
        ? "Esta chave é de NFC-e (modelo 65), o cupom do consumidor. Esta consulta atende só NF-e modelo 55."
        : `A chave indica o modelo ${key.slice(20, 22)}. Esta consulta atende só NF-e modelo 55.`;
    case "state":
      return `As duas primeiras posições (${key.slice(0, 2)}) não são o código de uma UF.`;
    case "month":
      return `O mês de emissão (posições 5 e 6) é ${key.slice(4, 6)}, que não existe.`;
    case "number":
      return "O número da nota (posições 26 a 34) está zerado.";
    case "emission":
      return `O tipo de emissão (posição 35) é ${key[34]}, que não existe na NF-e.`;
    case "issuer":
      return "O CNPJ ou CPF do emitente (posições 7 a 20) não é válido.";
  }
}
