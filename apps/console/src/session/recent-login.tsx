import { useCallback, useEffect, useId, useRef, useState } from "react";
import { authClient, createSideLogin } from "./auth";
import { errorCode } from "../lib/errors";
import { ConfirmDialog } from "../ui/dialog";
import { FormField, Input, focusField } from "../ui/form";
import { SecondFactorField, secondFactorMessage, verifySecondFactor } from "./second-factor";

/** Code the server answers when the action needs a password login from the last 15 minutes. */
export const RECENT_LOGIN_REQUIRED = "RECENT_LOGIN_REQUIRED";
export { RECENT_LOGIN_MESSAGE } from "../lib/errors";
/** How long the dialog waits for Convex to switch to the new session before retrying anyway. */
const SESSION_SWITCH_MS = 5_000;

/**
 * Wraps an action that the server refuses without a recent login (`requireRecentLogin`). On that refusal it asks the password again, logs in with it, and retries the
 * action once. Render `dialog` next to the form that calls `guard`.
 */
export function useRecentLogin() {
  const { data } = authClient.useSession();
  const email = data?.user.email ?? "";
  const sessionId = data?.session.id ?? null;
  const fieldId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [asking, setAsking] = useState(false);
  // An account with a second factor: after the password, the same dialog asks the code.
  const [step, setStep] = useState<"password" | "code">("password");
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState(false);
  const login = useRef<ReturnType<typeof createSideLogin> | null>(null);
  const keepOpen = useRef(false);
  const answer = useRef<((confirmed: boolean) => void) | null>(null);
  const switched = useRef<{ from: string | null; resolve: () => void } | null>(null);

  // Convex sends calls with the new session's token only after the provider sees it; the retry
  // waits for that switch, then for the provider's own effect in the same commit.
  useEffect(() => {
    const waiting = switched.current;
    if (waiting && sessionId !== waiting.from) {
      switched.current = null;
      setTimeout(waiting.resolve, 0);
    }
  }, [sessionId]);

  // The code step takes the place of the password inside the dialog, which holds the focus.
  useEffect(() => {
    if (step === "code") focusField(fieldId);
  }, [step, fieldId]);

  const guard = useCallback(async <T,>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (errorCode(error) !== RECENT_LOGIN_REQUIRED) throw error;
      const confirmed = await new Promise<boolean>((resolve) => {
        answer.current = resolve;
        setPassword("");
        setCode("");
        setBackup(false);
        setStep("password");
        setAsking(true);
      });
      if (!confirmed) throw error;
      return run();
    }
  }, []);

  function settle(confirmed: boolean) {
    answer.current?.(confirmed);
    answer.current = null;
  }

  async function confirm() {
    if (step === "password" ? !password : !code.trim()) return "Preencha o campo para continuar.";
    const switchedSession = new Promise<void>((resolve) => {
      switched.current = { from: sessionId, resolve };
      setTimeout(resolve, SESSION_SWITCH_MS);
    });
    try {
      if (step === "code" && login.current) {
        const refusal = await verifySecondFactor(code, backup, login.current.client);
        if (refusal) {
          switched.current = null;
          return secondFactorMessage(refusal.status);
        }
        login.current.adopt();
        await switchedSession;
        setPassword("");
        setCode("");
        settle(true);
        return "";
      }
      login.current = createSideLogin();
      const result = await login.current.client.signIn.email({ email, password });
      if (!result.error && result.data && "twoFactorRedirect" in result.data) {
        switched.current = null;
        keepOpen.current = true;
        setStep("code");
        return "";
      }
      if (result.error) {
        switched.current = null;
        if (result.error.status === 429)
          return "Muitas tentativas. Aguarde alguns minutos e tente novamente.";
        if (result.error.status === 401 || result.error.status === 403)
          return "Senha incorreta. Confira e tente novamente.";
        return "Não foi possível confirmar agora. Tente novamente em instantes.";
      }
      login.current.adopt();
    } catch {
      switched.current = null;
      return "Não foi possível conectar. Verifique sua conexão e tente novamente.";
    }
    await switchedSession;
    setPassword("");
    settle(true);
    return "";
  }

  const dialog = (
    <ConfirmDialog
      open={asking}
      onOpenChange={(open) => {
        // The password opened the code step: the dialog stays for it.
        if (!open && keepOpen.current) {
          keepOpen.current = false;
          return;
        }
        setAsking(open);
        if (!open) {
          setPassword("");
          settle(false);
        }
      }}
      title="Confirme a senha da sua conta"
      description="Por segurança, esta ação pede um login feito nos últimos 15 minutos."
      confirmLabel="Confirmar e continuar"
      busyLabel="Confirmando…"
      tone="primary"
      initialFocus={() => field.current}
      confirmDisabled={step === "password" ? !password : !code.trim()}
      onConfirm={confirm}
    >
      {step === "password" ? (
        <FormField id={fieldId} label="Senha da conta">
          <Input
            ref={field}
            id={fieldId}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </FormField>
      ) : (
        <SecondFactorField
          id={fieldId}
          code={code}
          setCode={setCode}
          backup={backup}
          setBackup={setBackup}
        />
      )}
    </ConfirmDialog>
  );
  return { guard, dialog };
}
