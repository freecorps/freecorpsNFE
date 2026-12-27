import { authClient } from "./auth";
import { codeDigits } from "./account-validation";
import { Button } from "../ui/button";
import { FormField, Input, controlProps, useStepFocus } from "../ui/form";

/** The refusal is about the code typed, not about the limit or the connection. */
export const refusedCode = (status: number | undefined) => status === 400 || status === 401;

/** What a refused second-factor code means to the person. */
export function secondFactorMessage({ status, code }: { status?: number; code?: string }) {
  // These end the pending sign-in: no other code works until the password is sent again.
  if (/^(TOTP_CODE_USED|INVALID_TWO_FACTOR_COOKIE|TOO_MANY_ATTEMPTS)/.test(code ?? ""))
    return "Código já usado ou confirmação vencida. Comece de novo pela senha, com outro código.";
  if (status === 429)
    return "Muitas tentativas. A verificação fica bloqueada por alguns minutos; aguarde e tente novamente.";
  if (refusedCode(status)) return "Código incorreto ou expirado. Confira e tente novamente.";
  return "Não foi possível confirmar agora. Tente novamente em instantes.";
}

/**
 * Sends the code of the pending sign-in (the two-factor cookie of `/sign-in/email`): the app's
 * code, or one of the backup codes. Resolves with the refusal, or `null` on success. `client` is
 * the one that sent the password.
 */
export async function verifySecondFactor(
  code: string,
  backup: boolean,
  client: Pick<typeof authClient, "twoFactor"> = authClient,
) {
  const result = backup
    ? await client.twoFactor.verifyBackupCode({ code: code.trim() })
    : await client.twoFactor.verifyTotp({ code });
  return result.error;
}

/**
 * The code field of the second step, with the switch to a backup code: the kind of code changes, and
 * the focus goes back to the field (#1138).
 */
export function SecondFactorField({
  id,
  code,
  setCode,
  backup,
  setBackup,
  error,
  disabled = false,
}: {
  id: string;
  code: string;
  setCode: (code: string) => void;
  backup: boolean;
  setBackup: (backup: boolean) => void;
  error?: string;
  disabled?: boolean;
}) {
  useStepFocus(String(backup), () => document.getElementById(id));
  return (
    <>
      <FormField
        id={id}
        label={backup ? "Código de recuperação" : "Código do aplicativo autenticador"}
        help={
          backup
            ? "Cada código de recuperação vale uma vez."
            : "Os seis dígitos que o aplicativo mostra agora."
        }
        error={error}
      >
        <Input
          {...controlProps(id, error, true)}
          name="code"
          autoComplete="one-time-code"
          inputMode={backup ? "text" : "numeric"}
          maxLength={backup ? 32 : undefined}
          value={code}
          disabled={disabled}
          onChange={(event) =>
            setCode(backup ? event.target.value : codeDigits(event.target.value, 6))
          }
        />
      </FormField>
      <Button
        key={String(backup)}
        type="button"
        variant="link"
        disabled={disabled}
        onClick={() => {
          setCode("");
          setBackup(!backup);
        }}
      >
        {backup ? "Usar o código do aplicativo" : "Usar um código de recuperação"}
      </Button>
    </>
  );
}
