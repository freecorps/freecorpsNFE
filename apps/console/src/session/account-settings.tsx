import { REFUSED_FALLBACK, errorAvailableAt, errorCode, messageForError } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import { useNow } from "../lib/product-components";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { membershipRoleLabels } from "@freecorps/contracts/organizations";
import { api } from "../../../../platform/convex/_generated/api";
import { authClient } from "./auth";
import { forgetOrganization, rememberEmail } from "./session-handoff";
import { Button, buttonClass } from "../ui/button";
import { FormField, Input, invalidFields, useFieldErrors, useStepFocus } from "../ui/form";
import { checkFields, codeDigits } from "./account-validation";
import { Callout, Card, Page, PageHeader, SkeletonBlock } from "../ui/layout";
import { discardDrafts } from "../lib/form-drafts";
import { useRecentLogin } from "./recent-login";
import { TwoFactorCard } from "./two-factor";

const messages: Record<string, string> = {
  INVALID_NAME: "Informe um nome entre 2 e 100 caracteres.",
  INVALID_EMAIL: "Confira o e-mail. Use o formato nome@empresa.com.br.",
  EMAIL_UNCHANGED: "Este já é o e-mail da sua conta.",
  CONFIRMATION_MISMATCH: "Digite o e-mail da conta exatamente como aparece acima.",
  ACCOUNT_HAS_MEMBERSHIPS:
    "Sua conta ainda participa de uma organização em atividade. Saia dela antes de excluir a conta.",
  // Replaced by `failure` when the server gives the deadline.
  ACCOUNT_AWAITS_PURGE:
    "Sua organização já foi encerrada, e a conta só pode ser excluída depois que os dados dela saírem. Ainda não há data certa para isso.",
  RATE_LIMITED:
    "Muitas tentativas. Aguarde antes de tentar novamente: os códigos por e-mail têm limite por minuto e por dia.",
  EMAIL_UNVERIFIED: "Verifique seu e-mail antes de continuar.",
  UNAUTHENTICATED: "Sua sessão terminou. Entre novamente para continuar.",
};
const outcomes = {
  invalid: "Código incorreto. Confira o último código recebido no novo e-mail.",
  expired: "O código expirou. Peça um novo código.",
  exhausted: "Tentativas esgotadas. Peça um novo código.",
  unavailable: "Este e-mail já é usado por outra conta. Escolha outro endereço.",
} as const;
function failure(error: unknown) {
  const purgeBy = errorAvailableAt(error);
  if (errorCode(error) === "ACCOUNT_AWAITS_PURGE" && purgeBy !== null)
    return `Sua organização já foi encerrada, e a conta só pode ser excluída depois que os dados dela saírem, com prazo até ${formatDateTime(purgeBy)}.`;
  return messageForError(
    error,
    messages,
    "Não foi possível concluir agora. Confira sua conexão e tente novamente.",
    REFUSED_FALLBACK,
  );
}
function text(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}
function Feedback({ error, message = "" }: { error: string; message?: string }) {
  return (
    <>
      {error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}
      {message && (
        <Callout tone="success" role="status">
          {message}
        </Callout>
      )}
    </>
  );
}

/**
 * The account's own data (D02): name, login e-mail and deletion. Every change is checked again
 * by `platform/convex/account.ts`; the e-mail change and the deletion end the sessions, so the
 * page signs out and goes to the login.
 */
export function AccountSettings() {
  const session = useQuery(api.access.session, {});
  return (
    <Page>
      <PageHeader
        title="Minha conta"
        description="Seu nome, o e-mail de acesso, a senha, a verificação em duas etapas e a exclusão da conta."
      />
      <div className="gestao-narrow-page gestao-narrow-page--cards">
        {session ? (
          <>
            <NameCard name={session.name} />
            <EmailCard email={session.email} />
            <PasswordCard email={session.email} />
            <TwoFactorCard />
            <DeleteCard email={session.email} />
          </>
        ) : (
          <Card>
            <SkeletonBlock label="Carregando sua conta…" />
          </Card>
        )}
      </div>
    </Page>
  );
}

function useLeave() {
  const convex = useConvex(),
    navigate = useNavigate();
  return async (email?: string) => {
    // The server already ended the sessions; this clears what the browser still holds.
    await authClient.signOut().catch(() => undefined);
    forgetOrganization();
    discardDrafts();
    convex.clearAuth();
    await navigate({ to: "/login", search: email ? { email } : {} });
  };
}

function NameCard({ name }: { name: string }) {
  const rename = useMutation(api.account.rename);
  const [draft, setDraft] = useState({ saved: name, value: name });
  if (draft.saved !== name) setDraft({ saved: name, value: name });
  const unchanged = draft.value.trim() === name.trim();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const fields = useFieldErrors(busy);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || unchanged) return;
    setError("");
    setMessage("");
    const refused = checkFields({ name: draft.value }).name;
    if (fields.refuse(refused ? { "account-name": refused } : {})) return;
    setBusy(true);
    try {
      await rename({ name: draft.value });
      setMessage("Nome atualizado na conta e nas organizações de que você participa.");
    } catch (error) {
      setError(
        fields.place(
          errorCode(error) === "INVALID_NAME" ? "account-name" : undefined,
          failure(error),
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title="Nome" description="Aparece para os membros das suas organizações.">
      <form className="ui-form" onSubmit={submit} aria-busy={busy} {...fields.props}>
        <FormField id="account-name" label="Nome" error={fields.errors["account-name"]}>
          <Input
            {...fields.control("account-name")}
            name="name"
            value={draft.value}
            onChange={(event) => {
              setDraft({ saved: name, value: event.target.value });
              setMessage("");
            }}
            autoComplete="name"
            minLength={2}
            maxLength={100}
            required
            disabled={busy}
          />
        </FormField>
        <Feedback error={error} message={message} />
        <div>
          <Button
            type="submit"
            variant="primary"
            disabled={unchanged}
            loading={busy}
            loadingLabel="Salvando…"
          >
            Salvar nome
          </Button>
        </div>
      </form>
    </Card>
  );
}

function EmailCard({ email }: { email: string }) {
  // Without account e-mail no invitation reaches this address (#538) and the change code never
  // reaches the new one (#628). Only an explicit `false` changes the card; while the answer has not
  // arrived it stays as it was.
  const capabilities = useQuery(api.account.capabilities);
  const invitationEmail = capabilities?.invitationEmail,
    emailChange = capabilities?.emailChange !== false;
  const request = useAction(api.account.requestEmailChange),
    confirm = useMutation(api.account.confirmEmailChange),
    leave = useLeave();
  const { guard, dialog } = useRecentLogin();
  const [next, setNext] = useState(""),
    [sent, setSent] = useState(false),
    [code, setCode] = useState("");
  useStepFocus(sent ? "code" : "email", () =>
    document.getElementById(sent ? "account-email-code" : "account-email"),
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const fields = useFieldErrors(busy);
  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const refused = checkFields({ email: next }).email;
    if (
      fields.refuse(
        refused ? { "account-email": next.trim() ? refused : "Informe o novo e-mail." } : {},
      )
    )
      return;
    setBusy(true);
    try {
      await guard(() => request({ email: next }));
      setSent(true);
      setCode("");
      setMessage(
        "Se o endereço puder ser usado, ele recebe um código de oito dígitos, válido por dez minutos.",
      );
    } catch (error) {
      setError(
        fields.place(
          ["INVALID_EMAIL", "EMAIL_UNCHANGED"].includes(errorCode(error))
            ? "account-email"
            : undefined,
          failure(error),
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const refused = checkFields({ otp: code }).otp;
    if (fields.refuse(refused ? { "account-email-code": refused } : {})) return;
    setBusy(true);
    try {
      const outcome = await guard(() => confirm({ code }));
      if (outcome === "changed") {
        await leave(next.trim().toLowerCase());
        return;
      }
      if (outcome !== "invalid") setSent(false);
      setError(
        fields.place(outcome === "invalid" ? "account-email-code" : undefined, outcomes[outcome]),
      );
    } catch (error) {
      setError(failure(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card
      title="E-mail de acesso"
      description={`${
        invitationEmail === false
          ? "É o seu login."
          : "É o seu login e o endereço que recebe os convites."
      }${emailChange ? " A troca exige um código enviado ao novo endereço, avisa o e-mail atual e encerra as sessões abertas." : ""}`}
    >
      <div className="ui-stack">
        <dl className="ui-field">
          <dt className="ui-label">E-mail atual</dt>
          <dd className="ui-mono">{email}</dd>
        </dl>
        {!emailChange ? (
          <Callout title="Este painel não troca o e-mail de acesso">
            A troca exige um código enviado ao novo endereço, e este painel não envia e-mails de
            conta. Para usar outro endereço, peça a quem administra o painel que ative o envio de
            e-mails de conta.
          </Callout>
        ) : sent ? (
          <form key="code" className="ui-form" onSubmit={verify} aria-busy={busy} {...fields.props}>
            <FormField
              id="account-email-code"
              label={`Código enviado para ${next.trim().toLowerCase()}`}
              help="Depois da troca, entre novamente com o novo e-mail. Convites pendentes para o endereço anterior deixam de valer."
              error={fields.errors["account-email-code"]}
            >
              <Input
                {...fields.control("account-email-code", true)}
                className="ui-mono"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(event) => setCode(codeDigits(event.target.value, 8))}
                required
                disabled={busy}
              />
            </FormField>
            <Feedback error={error} message={message} />
            <div className="ui-actions">
              <Button type="submit" variant="primary" loading={busy} loadingLabel="Confirmando…">
                Confirmar troca
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setSent(false);
                  setError("");
                  setMessage("");
                }}
              >
                Usar outro e-mail
              </Button>
            </div>
          </form>
        ) : (
          <form key="email" className="ui-form" onSubmit={ask} aria-busy={busy} {...fields.props}>
            <FormField
              id="account-email"
              label="Novo e-mail"
              error={fields.errors["account-email"]}
            >
              <Input
                {...fields.control("account-email")}
                type="email"
                autoComplete="email"
                maxLength={254}
                value={next}
                onChange={(event) => setNext(event.target.value)}
                required
                disabled={busy}
              />
            </FormField>
            <Feedback error={error} message={message} />
            <div>
              <Button type="submit" variant="primary" loading={busy} loadingLabel="Enviando…">
                Enviar código
              </Button>
            </div>
          </form>
        )}
        {dialog}
      </div>
    </Card>
  );
}

/** The password changes only through the e-mail recovery (`auth.ts`): here is the way to it. */
function PasswordCard({ email }: { email: string }) {
  const recovery = useQuery(api.account.capabilities)?.emailRecovery;
  return (
    <Card
      title="Senha"
      description={
        recovery === false
          ? undefined
          : "A troca é feita com um código enviado ao e-mail de acesso e encerra todas as sessões abertas, inclusive esta."
      }
    >
      {recovery === false ? (
        <Callout title="Este painel não troca a senha">
          A troca exige um código enviado ao e-mail de acesso, e este painel não envia e-mails de
          conta. Para trocar a senha, peça a quem administra o painel que ative o envio de e-mails
          de conta.
        </Callout>
      ) : (
        <div>
          <Link
            className={buttonClass({ variant: "primary" })}
            to="/forgot-password"
            onClick={() => rememberEmail(email)}
          >
            Trocar senha
          </Link>
        </div>
      )}
    </Card>
  );
}

type Blocker = FunctionReturnType<typeof api.account.deletion>["blockers"][number];

function BlockerRow({ item, children }: { item: Blocker; children?: ReactNode }) {
  return (
    <li>
      <div className="gestao-row">
        <p className="gestao-row__title">
          <Link
            className="ui-link--action"
            to="/app/$organizationSlug"
            params={{ organizationSlug: item.slug }}
          >
            {item.name}
          </Link>
          <span className="gestao-meta">
            {membershipRoleLabels[item.role]}
            {item.onlyOwner ? " · único proprietário" : ""} · endereço {item.slug}
          </span>
        </p>
      </div>
      {children}
    </li>
  );
}

/** When the purge of a closed organization ends the membership, without promising a missed date. */
function PurgeDeadline({
  closure,
  role,
}: {
  closure: NonNullable<Blocker["closure"]>;
  role: Blocker["role"];
}) {
  const now = useNow([closure.exportUntil, closure.purgeBy]);
  const purgeBy = formatDateTime(closure.purgeBy);
  const exportUntil = formatDateTime(closure.exportUntil);
  // The same who-exports as the notice of the closed organization (`manageOrganization`).
  const exporting =
    role === "owner" || role === "admin"
      ? `Exportação disponível até ${exportUntil}.`
      : `Proprietários e administradores podem exportar os dados até ${exportUntil}.`;
  return (
    <p className="ui-help">
      {closure.waiting
        ? "A exclusão dos dados espera o fim de um processo do arquivo econômico e ainda não tem data certa."
        : now >= closure.purgeBy
          ? `A exclusão dos dados passou do prazo, que era ${purgeBy}, e ainda não tem data certa.`
          : now >= closure.exportUntil
            ? `A exclusão dos dados já começou, com prazo até ${purgeBy}.`
            : `${exporting} Em seguida os dados são excluídos, com prazo até ${purgeBy}.`}
    </p>
  );
}

/** What each organization still asks before the account can go: leave it, or only wait (#1364). */
function Blockers({ blockers, more }: { blockers: Blocker[]; more: boolean }) {
  const open = blockers.filter((item) => !item.closure);
  const closed = blockers.filter((item) => item.closure);
  return (
    <div className="ui-stack">
      {open.length > 0 && (
        <>
          <Callout tone="warning">
            Antes de excluir a conta, saia de todas as organizações{closed.length ? " ativas" : ""}.
            Um proprietário ou administrador remove você em Membros. Se você é o único proprietário,
            transfira a propriedade ou encerre a organização.
          </Callout>
          <ul className="gestao-list">
            {open.map((item) => (
              <BlockerRow key={item.organizationId} item={item} />
            ))}
          </ul>
        </>
      )}
      {closed.length > 0 && (
        <>
          <Callout
            tone="info"
            title={closed.length === 1 ? "Organização já encerrada" : "Organizações já encerradas"}
          >
            Não é preciso encerrar de novo nem sair. Sua participação continua durante o prazo de
            exportação e termina com a exclusão dos dados da organização. Depois disso, ela não
            impede mais a exclusão da conta.
          </Callout>
          <ul className="gestao-list">
            {closed.map((item) => (
              <BlockerRow key={item.organizationId} item={item}>
                <PurgeDeadline closure={item.closure!} role={item.role} />
              </BlockerRow>
            ))}
          </ul>
        </>
      )}
      {more && <p className="ui-help">Há mais organizações além destas.</p>}
    </div>
  );
}

function DeleteCard({ email }: { email: string }) {
  const deletion = useQuery(api.account.deletion, {}),
    remove = useMutation(api.account.remove),
    leave = useLeave();
  const { guard, dialog } = useRecentLogin();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const fields = useFieldErrors(busy);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    const missing = { "account-delete-confirmation": "Digite o e-mail da conta para confirmar." };
    if (fields.refuse(invalidFields(event.currentTarget, missing))) return;
    setBusy(true);
    try {
      await guard(() => remove({ confirmation: text(form, "confirmation") }));
      await leave();
    } catch (error) {
      setError(
        fields.place(
          errorCode(error) === "CONFIRMATION_MISMATCH" ? "account-delete-confirmation" : undefined,
          failure(error),
        ),
      );
      setBusy(false);
    }
  }
  return (
    <Card
      title="Excluir conta"
      className="gestao-danger"
      description="A exclusão apaga a conta, as sessões e a senha. Nas organizações de que você participou, seu nome passa a aparecer como Conta excluída, sem e-mail; papel e datas ficam no histórico delas. Os registros de acesso seguem o prazo legal de seis meses."
    >
      {dialog}
      {deletion === undefined ? (
        <SkeletonBlock label="Conferindo suas organizações…" lines={2} />
      ) : deletion.blockers.length ? (
        <Blockers blockers={deletion.blockers} more={deletion.more} />
      ) : (
        <form className="ui-form" onSubmit={submit} aria-busy={busy} {...fields.props}>
          <FormField
            id="account-delete-confirmation"
            label={
              <>
                Para confirmar, digite o e-mail da conta: <span className="ui-mono">{email}</span>
              </>
            }
            error={fields.errors["account-delete-confirmation"]}
          >
            <Input
              {...fields.control("account-delete-confirmation")}
              name="confirmation"
              className="ui-mono"
              autoComplete="off"
              required
              disabled={busy}
            />
          </FormField>
          <Feedback error={error} />
          <div>
            <Button type="submit" variant="danger" loading={busy} loadingLabel="Excluindo…">
              Excluir conta
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
