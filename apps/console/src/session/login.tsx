import { useEffect, useState, type FormEvent } from "react";
import { useConvexAuth, useQuery } from "convex/react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { api } from "../../../../platform/convex/_generated/api";
import { authClient } from "./auth";
import { afterLoginHref, rememberEmail, rememberedEmail, safeRedirect } from "./session-handoff";
import { adClickId } from "../../../../platform/ad-click";
import { checkFields, fieldProps, focusFirstError, type FieldErrors } from "./account-validation";
import { AuthLayout } from "./auth-layout";
import { local } from "../lib/environment";
import { Pending } from "./session-layout";
import { Button } from "../ui/button";
import { Callout } from "../ui/layout";
import { FormField, Input, useFieldErrors, useStepFocus } from "../ui/form";
import { preloadWhenIdle } from "../lib/when-idle";
import {
  SecondFactorField,
  refusedCode,
  secondFactorMessage,
  verifySecondFactor,
} from "./second-factor";

/** Replaces the address with an internal one already checked (`safeRedirect`, `homeHref`). */
function NavigateHref({ href }: { href: string }) {
  const navigate = useNavigate();
  useEffect(() => {
    void navigate({ href, replace: true });
  }, [navigate, href]);
  return <Pending />;
}

/**
 * The sign-in's refusal, as the person can act on it. Only Better Auth's refusal of the
 * credentials asks to check e-mail and password. Any other refusal is of the server or of the way
 * to it: a 5xx, the Worker's or the auth route's own codes (`AUTH_*`, `INVALID_ORIGIN`, as
 * `auth-proxy.ts` and `lib/authRequest.ts` answer). It says the sign-in is unavailable, so nobody
 * resets a right password against a server that is down.
 */
const credentialCodes = new Set(["INVALID_EMAIL_OR_PASSWORD", "INVALID_EMAIL", "INVALID_PASSWORD"]);
export function loginFailure(error: { status?: number; code?: string }) {
  if (error.status === 429) return "Muitas tentativas. Aguarde alguns minutos e tente novamente.";
  if (error.code === "EMAIL_NOT_VERIFIED")
    return "Verifique seu e-mail antes de entrar. Use o link de verificação abaixo.";
  if (error.code ? credentialCodes.has(error.code) : error.status === 401)
    return "Não foi possível entrar. Confira seu e-mail e senha.";
  return "O login está indisponível agora. Aguarde alguns minutos e tente novamente.";
}

export function Login() {
  const capabilities = useQuery(api.account.capabilities);
  const { isAuthenticated, isLoading } = useConvexAuth();
  const search = useSearch({ strict: false }) as {
    redirect?: unknown;
    email?: unknown;
    gclid?: unknown;
  };
  const redirect = safeRedirect(search.redirect);
  // #425: the ad click of a guide's "Entrar" goes on to "Criar conta" and with this sign-in; the
  // server counts it only for an account created in the last days.
  const gclid = adClickId(search.gclid);
  const [email, setEmail] = useState(() => {
    const fromUrl = typeof search.email === "string" ? search.email.trim() : "";
    return rememberedEmail() || (fromUrl.length <= 254 ? fromUrl : "");
  });
  const [error, setError] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  // The wait for the session takes the place of the form on the first check and on the one after
  // signing in (`due` until it starts), and ends with it. Better Auth also asks again when the
  // person comes back to this tab, and without a session `isLoading` turns true anew: there the
  // form stays, with its focus and what was typed (#1196).
  const [wait, setWait] = useState<"due" | "on" | "off">(isLoading ? "on" : "off");
  // After the password of an account with a second factor: the code step of the same sign-in.
  const [secondStep, setSecondStep] = useState(false);
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState(false);
  const codeField = useFieldErrors(busy);
  useStepFocus(secondStep ? "code" : "password", () =>
    document.getElementById(secondStep ? "second-factor" : "email"),
  );
  // The shell and the organization's Início, where the sign-in leads, are their own chunks
  // (#566): they download while the person types, so entering does not wait for them.
  useEffect(
    () =>
      preloadWhenIdle(
        () => import("./protected-layout"),
        () => import("./console-home"),
        () => import("../organizations/organization-layout"),
        () => import("../organizations/organization-home"),
      ),
    [],
  );
  if (isLoading && wait === "due") setWait("on");
  if (!isLoading && wait === "on") setWait("off");
  if (isLoading && wait !== "off") return <Pending />;
  // Straight to the work: the page that sent the person here (with its query), the last
  // organization of this browser, or the console home, which finds the only one.
  if (isAuthenticated)
    // safeRedirect only lets through internal addresses of the console, built by it.
    return <NavigateHref href={afterLoginHref(redirect)} />;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const password = new FormData(element).get("password");
    if (typeof password !== "string") return;
    const found = checkFields({ email, password });
    setErrors(found);
    setError("");
    if (Object.keys(found).length) {
      focusFirstError(element, found);
      return;
    }
    setBusy(true);
    try {
      const result = await authClient.signIn.email({
        email: email.trim(),
        password,
        ...(gclid ? { fetchOptions: { query: { gclid } } } : {}),
      });
      if (!result.error && result.data && "twoFactorRedirect" in result.data) {
        setCode("");
        setBackup(false);
        codeField.refuse({});
        setSecondStep(true);
        return;
      }
      if (result.error) {
        rememberEmail(email);
        setError(loginFailure(result.error));
      } else setWait("due");
    } catch {
      setError("Não foi possível conectar. Verifique sua conexão e tente novamente.");
    } finally {
      setBusy(false);
    }
  }
  async function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const missing = backup
      ? "Informe um código de recuperação."
      : "Informe o código do aplicativo autenticador.";
    if (codeField.refuse(code.trim() ? {} : { "second-factor": missing })) return;
    setBusy(true);
    try {
      // Success sets the session: `isAuthenticated` then leads to the page above.
      const refusal = await verifySecondFactor(code, backup);
      if (refusal)
        setError(
          codeField.place(
            refusedCode(refusal.status) ? "second-factor" : undefined,
            secondFactorMessage(refusal.status),
          ),
        );
      else setWait("due");
    } catch {
      setError("Não foi possível conectar. Verifique sua conexão e tente novamente.");
    } finally {
      setBusy(false);
    }
  }
  const forward = { ...(redirect ? { redirect } : {}), ...(gclid ? { gclid } : {}) };
  if (secondStep)
    return (
      <AuthLayout>
        {/* A `key` per step: "Voltar" would become the submit button of the password form in the
            middle of its own click, and send it. */}
        <section key="code" className="auth-card" aria-labelledby="login-title">
          <p className="auth-card__eyebrow">Sua conta</p>
          <h1 id="login-title" className="auth-card__title">
            Confirme que é você
          </h1>
          <p className="auth-card__description">
            Sua conta usa verificação em duas etapas. Informe o código do aplicativo autenticador.
          </p>
          <form className="ui-form" onSubmit={submitCode} aria-busy={busy} {...codeField.props}>
            <SecondFactorField
              id="second-factor"
              code={code}
              setCode={setCode}
              backup={backup}
              setBackup={(next) => {
                setBackup(next);
                setError("");
                codeField.refuse({});
              }}
              error={codeField.errors["second-factor"]}
              disabled={busy}
            />
            {error && (
              <Callout tone="danger" role="alert">
                <p>{error}</p>
              </Callout>
            )}
            <Button
              type="submit"
              variant="primary"
              block
              loading={busy}
              loadingLabel="Confirmando…"
            >
              Confirmar e entrar
            </Button>
            <Button
              variant="ghost"
              block
              disabled={busy}
              onClick={() => {
                setSecondStep(false);
                setError("");
              }}
            >
              Voltar
            </Button>
          </form>
        </section>
      </AuthLayout>
    );
  return (
    <AuthLayout>
      <section key="password" className="auth-card" aria-labelledby="login-title">
        <p className="auth-card__eyebrow">Sua conta</p>
        <h1 id="login-title" className="auth-card__title">
          Entre no painel
        </h1>
        <p className="auth-card__description">
          {redirect?.startsWith("/accept-invitation")
            ? "Entre com o e-mail que recebeu o convite. Depois do login, você confere a organização e o papel antes de aceitar."
            : capabilities?.registration
              ? local
                ? "Use o e-mail e a senha da sua conta. Se ainda não tem uma, crie a sua abaixo."
                : "Use o e-mail e a senha da sua conta. Crie uma conta se o seu e-mail estiver autorizado neste painel."
              : "Use o e-mail e a senha da sua conta."}
        </p>
        <form className="ui-form" onSubmit={submit} aria-busy={busy} noValidate>
          <FormField id="email" label="E-mail" error={errors.email}>
            <Input
              id="email"
              name="email"
              type="email"
              autoComplete="username"
              placeholder="voce@empresa.com.br"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              maxLength={254}
              disabled={busy}
              {...fieldProps("email", errors, "email")}
            />
          </FormField>
          <FormField id="password" label="Senha" error={errors.password}>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              disabled={busy}
              {...fieldProps("password", errors, "password", error ? "login-error" : undefined)}
            />
          </FormField>
          {error && (
            <div id="login-error">
              <Callout tone="danger" role="alert">
                <p>{error}</p>
              </Callout>
            </div>
          )}
          <Button type="submit" variant="primary" block loading={busy} loadingLabel="Entrando…">
            Entrar no painel
          </Button>
        </form>
        {capabilities?.registration ? (
          <nav className="auth-links" aria-label="Conta">
            <Link to="/signup" search={forward} onClick={() => rememberEmail(email)}>
              Criar conta
            </Link>
            <Link to="/verify-email" search={forward} onClick={() => rememberEmail(email)}>
              Verificar e-mail
            </Link>
            <Link to="/forgot-password" search={forward} onClick={() => rememberEmail(email)}>
              Esqueci minha senha
            </Link>
          </nav>
        ) : capabilities ? (
          // Sem `registration`, o servidor não cria contas nem envia e-mails de conta (nem os
          // convites chegam por e-mail): só uma conta existente entra.
          <p className="auth-note">
            Este painel não aceita novas contas nem recupera a senha por e-mail. Entre com uma conta
            existente.
          </p>
        ) : null}
      </section>
    </AuthLayout>
  );
}
