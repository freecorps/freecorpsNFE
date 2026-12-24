import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAction, useConvexConnectionState } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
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
export function AcceptInvitation() {
  const connection = useConvexConnectionState();
  return connection.isWebSocketConnected ? (
    <InvitationAcceptance key={connection.connectionCount} />
  ) : (
    <Pending />
  );
}
function InvitationAcceptance() {
  const preview = useAction(api.invitations.preview),
    accept = useAction(api.invitations.accept),
    navigate = useNavigate();
  // The code from the e-mail link, handed over once from memory (never storage or the URL).
  const [opened] = useState(takePendingInvitation);
  const [token, setToken] = useState(opened),
    [details, setDetails] = useState<FunctionReturnType<typeof api.invitations.preview> | null>(
      null,
    );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [fieldError, setFieldError] = useState("");
  // The acceptance answer, with the companies granted and dropped, shown before leaving (#32).
  const [accepted, setAccepted] = useState<{ organizationName: string; result: Accepted } | null>(
    null,
  );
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
  useStepFocus(step, () => title.current ?? document.getElementById("invitation-code"));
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
    try {
      setToken(normalized);
      setDetails(await preview({ token: normalized }));
    } catch (error) {
      setError(failure(error));
    } finally {
      setBusy(false);
    }
  }
  // Opened from the link: show the organization and the role right away, still asking to confirm.
  const previewLink = useEffectEvent(check);
  useEffect(() => {
    if (opened) void previewLink(opened);
  }, [opened]);
  async function inspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await check(token);
  }
  async function confirm(organizationName: string) {
    setBusy(true);
    setError("");
    try {
      const result = await accept({ token });
      setToken("");
      setAccepted({ organizationName, result });
      setDetails(null);
    } catch (error) {
      setDetails(null);
      setError(failure(error));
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
