import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAction, useConvexConnectionState, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import { isUsageCode } from "../billing/usage-messages";
import { errorCode } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import { Button } from "../ui/button";
import { FormField, Input, controlProps, useStepFocus } from "../ui/form";
import { Card, DescriptionList, Page, PageHeader, SkeletonBlock } from "../ui/layout";
import {
  invitationCodePattern,
  normalizeInvitationCode,
  takePendingInvitation,
} from "../session/session-handoff";
import { AcceptedCompanies, previewCompanies, type Accepted } from "./invitation-companies";
import { Pending, Feedback, failure, labels } from "./organization-forms";

type Joined = { organizationName: string; result: Accepted };
/**
 * What a reconnection may not take away (#1402). It mounts the screen again to ask the server
 * once more: the code goes back to a new preview, and the acceptance, which the server answers
 * only once, comes back as it was. In memory only, and only for the account it belongs to.
 */
let kept: {
  owner: string;
  token: string;
  /** An acceptance was sent and the connection may have dropped before its answer. */
  unanswered: boolean;
  joined: Joined | null;
} | null = null;
/** The screen mounted now: an acceptance may be answered after a remount. */
let show: (joined: Joined) => void = () => undefined;
function keptFor(owner: string) {
  return kept?.owner === owner ? kept : null;
}
/**
 * The code a screen that just mounted opens with. Another account's memory ends here, so a late
 * answer to it finds nothing to fill.
 */
function openingCode(owner: string) {
  kept = keptFor(owner);
  return takePendingInvitation() || (kept?.token ?? "");
}

/**
 * The plan and the archive are the organization's business: the invited person only reads whom to
 * talk to. `null` for a refusal that is not about them.
 */
function organizationRefusal(code: string) {
  if (!isUsageCode(code) && code !== "ORGANIZATION_ARCHIVED") return null;
  return code === "QUOTA_EXCEEDED"
    ? "A organização chegou ao limite de membros, e sua entrada não foi confirmada. Fale com quem convidou você. Quando houver vaga, confirme de novo aqui."
    : "A organização não pode receber novos membros agora, e sua entrada não foi confirmada. Fale com quem convidou você.";
}

/** `unanswered`: an earlier acceptance of this same invitation went without an answer. */
function refusal(error: unknown, unanswered: boolean) {
  return unanswered && errorCode(error) === "INVITATION_UNAVAILABLE"
    ? "Não recebemos a resposta do aceite, e este convite não está mais disponível. Sua entrada pode ter valido: confira se a organização aparece na sua lista."
    : failure(error);
}

export function AcceptInvitation() {
  const connection = useConvexConnectionState();
  // The account the server confirmed, already subscribed by `ProtectedLayout`.
  const owner = useQuery(api.access.session)?.email;
  // Leaving the page is not a reconnection: nothing waits for another visit.
  useEffect(() => {
    const { pathname } = window.location;
    return () => {
      if (window.location.pathname !== pathname) kept = null;
    };
  }, []);
  return connection.isWebSocketConnected && owner ? (
    <InvitationAcceptance key={`${owner}:${connection.connectionCount}`} owner={owner} />
  ) : (
    <Pending />
  );
}
function InvitationAcceptance({ owner }: { owner: string }) {
  const preview = useAction(api.invitations.preview),
    accept = useAction(api.invitations.accept),
    navigate = useNavigate();
  // The code from the e-mail link, handed over once from memory (never storage or the URL).
  // After a reconnection, the code this screen had already checked.
  const [opened] = useState(() => openingCode(owner));
  const [token, setToken] = useState(opened),
    [details, setDetails] = useState<FunctionReturnType<typeof api.invitations.preview> | null>(
      null,
    );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [fieldError, setFieldError] = useState("");
  // The acceptance answer, with the companies granted and dropped, shown before leaving (#32).
  const [accepted, setAccepted] = useState(() => keptFor(owner)?.joined ?? null);
  useEffect(() => {
    show = setAccepted;
    // The answer may have arrived between the first render and this effect.
    const joined = keptFor(owner)?.joined;
    if (joined) setAccepted(joined);
  }, [owner]);
  const step = accepted
    ? "accepted"
    : details
      ? "details"
      : busy && opened && !error
        ? "checking"
        : "code";
  // Reading the title is what announces the organization found and the acceptance: a live region
  // on top of the focus would say the same twice.
  const title = useRef<HTMLHeadingElement>(null);
  // The page may mount again with the acceptance to show (`kept`).
  useStepFocus(step, () => title.current ?? document.getElementById("invitation-code"), "code");
  async function check(code: string) {
    const normalized = normalizeInvitationCode(code);
    setError("");
    setFieldError("");
    if (!normalized) {
      setFieldError("Cole o código do convite ou abra o link recebido por e-mail.");
      return;
    }
    if (!invitationCodePattern.test(normalized)) {
      setFieldError(
        "O código tem 64 caracteres, com números e letras de a até f. Confira se foi copiado inteiro.",
      );
      return;
    }
    setBusy(true);
    if (keptFor(owner)?.token !== normalized)
      kept = { owner, token: normalized, unanswered: false, joined: null };
    try {
      setToken(normalized);
      setDetails(await preview({ token: normalized }));
    } catch (error) {
      setError(refusal(error, keptFor(owner)?.unanswered ?? false));
    } finally {
      setBusy(false);
    }
  }
  // Opened from the link: show the organization and the role right away, still asking to confirm.
  const previewLink = useEffectEvent(check);
  useEffect(() => {
    if (opened && !keptFor(owner)?.joined) void previewLink(opened);
  }, [opened, owner]);
  async function inspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await check(token);
  }
  async function confirm(organizationName: string) {
    setBusy(true);
    setError("");
    const unanswered = keptFor(owner)?.unanswered ?? false;
    const attempt = (kept = { owner, token, unanswered: true, joined: null });
    try {
      const joined = { organizationName, result: await accept({ token }) };
      // The person left the page meanwhile, or moved to another code: the answer stays out. A
      // second acceptance of the same one does not hide the first, which is the one that counted.
      if (keptFor(owner)?.token !== token) return;
      kept = { owner, token: "", unanswered: false, joined };
      setToken("");
      setDetails(null);
      show(joined);
    } catch (error) {
      const code = errorCode(error);
      const reason = organizationRefusal(code);
      // A coded refusal answers this attempt, not an earlier one: only the organization's own prove
      // that the invitation is still pending. Without a code, the answer may be lost on the way.
      if (code && kept === attempt) kept = { ...attempt, unanswered: !reason && unanswered };
      // The invitation is still valid: the organization stays, and the person may try again.
      if (!reason) setDetails(null);
      setError(reason ?? refusal(error, unanswered));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page>
      <PageHeader
        title="Aceitar convite"
        description="Use o mesmo e-mail que recebeu o convite e confira a organização e o papel antes de aceitar."
      />
      <div className="gestao-narrow-page">
        {accepted ? (
          <Card
            key="accepted"
            titleRef={title}
            title={`Você entrou em ${accepted.organizationName}`}
            description="O acesso abaixo vale a partir de agora."
          >
            <div className="ui-stack">
              <AcceptedCompanies result={accepted.result} />
              <div className="ui-actions">
                <Button
                  variant="primary"
                  onClick={() =>
                    void navigate({
                      to: "/app/$organizationSlug",
                      params: { organizationSlug: accepted.result.slug },
                    })
                  }
                >
                  Ir para a organização
                </Button>
              </div>
            </div>
          </Card>
        ) : details ? (
          <Card
            key="details"
            titleRef={title}
            title={details.organizationName}
            description="Confira antes de aceitar."
          >
            <div className="ui-stack">
              <DescriptionList
                items={[
                  { term: "Papel", value: labels[details.role] },
                  {
                    term: "Empresas",
                    value: previewCompanies(details.companyAccess, details.companies),
                  },
                  { term: "Válido até", value: formatDateTime(details.expiresAt) },
                ]}
              />
              <Feedback error={error} />
              <div className="ui-actions">
                <Button
                  variant="primary"
                  loading={busy}
                  loadingLabel="Aceitando…"
                  onClick={() => void confirm(details.organizationName)}
                >
                  Confirmar participação
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    kept = null;
                    setError("");
                    setToken("");
                    setDetails(null);
                  }}
                >
                  Cancelar
                </Button>
              </div>
            </div>
          </Card>
        ) : step === "checking" ? (
          <Card>
            <SkeletonBlock label="Conferindo o convite…" />
          </Card>
        ) : (
          <Card title="Conferir o código" description="Cole o código recebido por e-mail.">
            <form className="ui-form" onSubmit={inspect} aria-busy={busy} noValidate>
              <Feedback error={error} />
              <FormField
                id="invitation-code"
                label="Código do convite"
                error={fieldError}
                help="O link do e-mail já abre o convite. Se preferir, cole aqui o código de 64 caracteres. Ele vale uma vez e não fica salvo no navegador."
              >
                <Input
                  {...controlProps("invitation-code", fieldError, true)}
                  type="text"
                  className="ui-mono"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  maxLength={80}
                  disabled={busy}
                />
              </FormField>
              <div>
                <Button type="submit" variant="primary" loading={busy} loadingLabel="Conferindo…">
                  Conferir convite
                </Button>
              </div>
            </form>
          </Card>
        )}
      </div>
    </Page>
  );
}
