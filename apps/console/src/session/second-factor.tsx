import { authClient } from "./auth";
import { Button } from "../ui/button";
import { FormField, Input } from "../ui/form";

/** What a refused second-factor code means to the person. */
export function secondFactorMessage(status: number | undefined) {
  if (status === 429)
    return "Muitas tentativas. A verificação fica bloqueada por alguns minutos; aguarde e tente novamente.";
  if (status === 400 || status === 401)
    return "Código incorreto ou expirado. Confira e tente novamente.";
  return "Não foi possível confirmar agora. Tente novamente em instantes.";
}

/**
 * Sends the code of the pending sign-in (the two-factor cookie of `/sign-in/email`): the app's
 * code, or one of the backup codes. Resolves with the error to show, empty on success.
 */
export async function verifySecondFactor(code: string, backup: boolean) {
  const result = backup
    ? await authClient.twoFactor.verifyBackupCode({ code: code.trim() })
    : await authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, "") });
  return result.error ? secondFactorMessage(result.error.status) : "";
}

/** The code field of the second step, with the switch to a backup code. */
export function SecondFactorField({
  id,
  code,
  setCode,
  backup,
  setBackup,
  disabled = false,
}: {
  id: string;
  code: string;
  setCode: (code: string) => void;
  backup: boolean;
  setBackup: (backup: boolean) => void;
  disabled?: boolean;
}) {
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
      >
        <Input
          id={id}
          name="code"
          autoComplete="one-time-code"
          inputMode={backup ? "text" : "numeric"}
          maxLength={backup ? 32 : 8}
          value={code}
          disabled={disabled}
          onChange={(event) => setCode(event.target.value)}
        />
      </FormField>
      <Button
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
