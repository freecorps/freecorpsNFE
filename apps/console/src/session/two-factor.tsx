import { useEffect, useRef, useState, type FormEvent } from "react";
import { authClient } from "./auth";
import { codeDigits } from "./account-validation";
import { refusedCode, secondFactorMessage } from "./second-factor";
import { Button } from "../ui/button";
import { FormField, Input, useFieldErrors, useStepFocus } from "../ui/form";
import { CopyButton } from "../ui/copy-button";
import { Callout, Card } from "../ui/layout";

type Stage =
  | { kind: "idle" }
  | { kind: "password"; purpose: "enable" | "disable" | "codes" }
  | { kind: "scan"; uri: string; secret: string; backupCodes: string[] }
  | { kind: "codes"; backupCodes: string[]; after: "enable" | "codes" };

type CodesStage = Extract<Stage, { kind: "codes" }>;

/**
 * Backup codes still on screen. Confirming the app replaces the session, and a token swap
 * the server does not answer remounts the page; the codes stay here, in memory only, until the person dismisses them.
 * They come back only for the account that received them.
 */
let shownCodes: (CodesStage & { owner: string }) | null = null;

/**
 * Turning it off ends the session it was asked in, and the page is mounted again under the new
 * one: the outcome waits here for that mount, once, and only for the same account (#1138).
 */
let shownOutcome: { owner: string; message: string } | null = null;

function codesFor(userId: string): CodesStage | null {
  if (!shownCodes || !userId) return null;
  if (shownCodes.owner !== userId) {
    shownCodes = null;
    return null;
  }
  const { owner: _owner, ...stage } = shownCodes;
  return stage;
}

/** The refusal is about what was typed, not about the limit or the connection. */
const refusedInput = (status: number | undefined) =>
  status === 400 || status === 401 || status === 403;
function passwordError(status: number | undefined) {
  if (status === 429) return "Muitas tentativas. Aguarde alguns minutos e tente novamente.";
  if (refusedInput(status)) return "Senha incorreta. Confira e tente novamente.";
  return "Não foi possível concluir agora. Tente novamente em instantes.";
}

/** The QR code of the TOTP URI, drawn in the browser: the secret never leaves it. */
function TotpQr({ uri }: { uri: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let live = true;
    void import("qrcode")
      .then(({ toString }) => toString(uri, { type: "svg", margin: 1 }))
      .then((svg) => {
        if (live) setSrc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [uri]);
  return src ? (
    <img
      className="two-factor__qr"
      src={src}
      width={192}
      height={192}
      alt="QR code do autenticador"
    />
  ) : null;
}

/**
 * Optional second factor of the account: an authenticator app (TOTP) and ten single-use backup
 * codes. Enabling, disabling and new codes ask the password; enabling ends only after the first
 * code from the app confirms it.
 */
export function TwoFactorCard() {
  const { data } = authClient.useSession();
  const enabled = Boolean(data?.user.twoFactorEnabled);
  const userId = data?.user.id ?? "";
  const [stage, setStage] = useState<Stage>(() => codesFor(userId) ?? { kind: "idle" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const fields = useFieldErrors(busy);
  const title = useRef<HTMLHeadingElement>(null);
  // What the new step says first: the password to type, how to read the QR code (the field comes
  // after it), the warning about the backup codes; the card itself when it is over.
  const lead = useRef<HTMLDivElement>(null);
  useStepFocus(
    stage.kind === "idle" && message ? "done" : stage.kind,
    () =>
      stage.kind === "password"
        ? document.getElementById("two-factor-password")
        : (lead.current ?? title.current),
    // The page may mount again with the codes or the outcome to show (`shownCodes`, `shownOutcome`).
    "idle",
  );
  const refusedPassword = (status: number | undefined) =>
    setError(
      fields.place(refusedInput(status) ? "two-factor-password" : undefined, passwordError(status)),
    );
  // Leaving the page is not the swap of session: the outcome does not wait for another visit.
  useEffect(() => {
    const { pathname } = window.location;
    return () => {
      if (window.location.pathname !== pathname) shownOutcome = null;
    };
  }, []);
  // The session may arrive after the remount, or belong to someone else: show only their codes.
  useEffect(() => {
    if (!userId) return;
    if (shownOutcome?.owner === userId) setMessage(shownOutcome.message);
    shownOutcome = null;
    const codes = codesFor(userId);
    setStage((current) =>
      codes && current.kind === "idle"
        ? codes
        : !codes && current.kind === "codes"
          ? { kind: "idle" }
          : current,
    );
  }, [userId]);

  function reset(next: Stage = { kind: "idle" }) {
    shownOutcome = null;
    shownCodes = next.kind === "codes" && userId ? { ...next, owner: userId } : null;
    setStage(next);
    setPassword("");
    setCode("");
    setError("");
    fields.refuse({});
  }

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stage.kind !== "password") return;
    setError("");
    setMessage("");
    if (fields.refuse(password ? {} : { "two-factor-password": "Informe a senha da conta." }))
      return;
    setBusy(true);
    try {
      if (stage.purpose === "enable") {
        const result = await authClient.twoFactor.enable({ password });
        if (result.error || !result.data || !("totpURI" in result.data))
          return refusedPassword(result.error?.status);
        const secret = new URL(result.data.totpURI).searchParams.get("secret") ?? "";
        reset({
          kind: "scan",
          uri: result.data.totpURI,
          secret,
          backupCodes: result.data.backupCodes,
        });
      } else if (stage.purpose === "codes") {
        const result = await authClient.twoFactor.generateBackupCodes({ password });
        if (result.error || !result.data) return refusedPassword(result.error?.status);
        reset({ kind: "codes", backupCodes: result.data.backupCodes, after: "codes" });
      } else {
        const result = await authClient.twoFactor.disable({ password });
        if (result.error) return refusedPassword(result.error.status);
        reset();
        const outcome = "Verificação em duas etapas desativada. O login volta a pedir só a senha.";
        shownOutcome = { owner: userId, message: outcome };
        setMessage(outcome);
      }
    } catch {
      setError("Não foi possível conectar. Verifique sua conexão e tente novamente.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmApp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stage.kind !== "scan") return;
    setError("");
    if (
      fields.refuse(
        code.trim() ? {} : { "two-factor-code": "Informe o código do aplicativo autenticador." },
      )
    )
      return;
    setBusy(true);
    try {
      const result = await authClient.twoFactor.verifyTotp({ code });
      if (result.error)
        return setError(
          fields.place(
            refusedCode(result.error.status) ? "two-factor-code" : undefined,
            secondFactorMessage(result.error),
          ),
        );
      reset({ kind: "codes", backupCodes: stage.backupCodes, after: "enable" });
    } catch {
      setError("Não foi possível conectar. Verifique sua conexão e tente novamente.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="Verificação em duas etapas"
      titleRef={title}
      description="Além da senha, o login pede o código de um aplicativo autenticador. É opcional."
    >
      <div className="ui-stack">
        <p>
          {enabled
            ? "Ativa: cada login pede o código do aplicativo ou um código de recuperação."
            : "Desativada: o login pede só a senha."}
        </p>
        {stage.kind === "idle" ? (
          <div className="ui-actions">
            {enabled ? (
              <>
                <Button
                  variant="secondary"
                  onClick={() => reset({ kind: "password", purpose: "codes" })}
                >
                  Gerar novos códigos de recuperação
                </Button>
                <Button
                  variant="danger"
                  onClick={() => reset({ kind: "password", purpose: "disable" })}
                >
                  Desativar
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                onClick={() => reset({ kind: "password", purpose: "enable" })}
              >
                Ativar
              </Button>
            )}
          </div>
        ) : null}
        {stage.kind === "password" ? (
          <form
            key="password"
            className="ui-form"
            onSubmit={submitPassword}
            aria-busy={busy}
            {...fields.props}
          >
            <FormField
              id="two-factor-password"
              label="Senha da conta"
              help={
                stage.purpose === "codes"
                  ? "Os códigos de recuperação anteriores deixam de valer."
                  : undefined
              }
              error={fields.errors["two-factor-password"]}
            >
              <Input
                {...fields.control("two-factor-password", stage.purpose === "codes")}
                type="password"
                autoComplete="current-password"
                value={password}
                disabled={busy}
                onChange={(event) => setPassword(event.target.value)}
              />
            </FormField>
            <div className="ui-actions">
              <Button
                type="submit"
                variant={stage.purpose === "disable" ? "danger" : "primary"}
                loading={busy}
                loadingLabel="Confirmando…"
              >
                {stage.purpose === "enable"
                  ? "Continuar"
                  : stage.purpose === "codes"
                    ? "Gerar códigos"
                    : "Desativar"}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => reset()}>
                Cancelar
              </Button>
            </div>
          </form>
        ) : null}
        {stage.kind === "scan" ? (
          <form
            key="scan"
            className="ui-form"
            onSubmit={confirmApp}
            aria-busy={busy}
            {...fields.props}
          >
            <div ref={lead} tabIndex={-1}>
              Leia o QR code no aplicativo autenticador ou digite a chave. Depois, informe o código
              que ele mostrar para concluir. As outras sessões da sua conta são encerradas.
            </div>
            <TotpQr uri={stage.uri} />
            <p>
              Chave: <code className="two-factor__secret">{stage.secret}</code>
            </p>
            <FormField
              id="two-factor-code"
              label="Código do aplicativo autenticador"
              error={fields.errors["two-factor-code"]}
            >
              <Input
                {...fields.control("two-factor-code")}
                autoComplete="one-time-code"
                inputMode="numeric"
                value={code}
                disabled={busy}
                onChange={(event) => setCode(codeDigits(event.target.value, 6))}
              />
            </FormField>
            <div className="ui-actions">
              <Button type="submit" variant="primary" loading={busy} loadingLabel="Confirmando…">
                Concluir ativação
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => reset()}>
                Cancelar
              </Button>
            </div>
          </form>
        ) : null}
        {stage.kind === "codes" ? (
          <div className="ui-stack">
            <div ref={lead} tabIndex={-1}>
              <Callout tone="warning" title="Guarde estes códigos de recuperação">
                Cada um entra uma vez, se você perder o aplicativo. Eles não aparecem de novo.
              </Callout>
            </div>
            <ul className="two-factor__codes" aria-label="Códigos de recuperação">
              {stage.backupCodes.map((backupCode) => (
                <li key={backupCode}>
                  <code>{backupCode}</code>
                </li>
              ))}
            </ul>
            {/* Copying first: the other button takes the codes off the screen for good. */}
            <div className="ui-actions">
              <CopyButton value={stage.backupCodes.join("\n")} label="Copiar códigos" size="md" />
              <Button
                variant="primary"
                onClick={() => {
                  reset();
                  setMessage(
                    stage.after === "enable"
                      ? "Verificação em duas etapas ativa. As outras sessões da sua conta foram encerradas."
                      : "Novos códigos de recuperação gerados. Os anteriores deixaram de valer.",
                  );
                }}
              >
                Já guardei os códigos
              </Button>
            </div>
          </div>
        ) : null}
        {error ? (
          <Callout tone="danger" role="alert">
            {error}
          </Callout>
        ) : null}
        {message ? (
          <Callout tone="success" role="status">
            {message}
          </Callout>
        ) : null}
      </div>
    </Card>
  );
}
