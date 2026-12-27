import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useParams } from "@tanstack/react-router";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { canManageRole, type MembershipRole } from "@freecorps/contracts/organizations";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { usePaginatedQuery as useCachedPaginatedQuery } from "../lib/convex-query";
import { formatDateTime } from "../lib/format";
import { eventPeople } from "../lib/audit-people";
import { More } from "../lib/load-more";
import { Button, buttonClass } from "../ui/button";
import { DataTable, type Column } from "../ui/data-table";
import { ConfirmDialog } from "../ui/dialog";
import {
  FormField,
  Input,
  Select,
  controlProps,
  focusField,
  invalidFields,
  useFieldErrors,
} from "../ui/form";
import { usageAudience, usageErrorMessage } from "../billing/usage-messages";
import { errorCode } from "../lib/errors";
import { checkFields } from "../session/account-validation";
import { useRecentLogin } from "../session/recent-login";
import {
  Callout,
  Card,
  EmptyState,
  Page,
  PageHeader,
  SkeletonBlock,
  SkeletonText,
  StatusBadge,
  type Tone,
} from "../ui/layout";
import { Unavailable, useOrganizationScope } from "./organization-scope";
import { useNow } from "../lib/product-components";
import { UNGUARDED_CLOSURE_FROM } from "../../../../platform/convex/lib/unguardedClosure";
import {
  InvitationCompaniesSummary,
  InvitationCompanyPicker,
  sentMessage,
} from "./invitation-companies";
import { Feedback, Pending, RoleOptions, failure, textField, labels } from "./organization-forms";
import type { Organization } from "./organizations";
import { MEMBERS_PAGE_SIZE, membersArgs } from "../lib/page-queries";
import { focusLost, pageHeading } from "../lib/screen";
import { useOrganizationEntry } from "./organization-entry";
import { organizationDraftScope, sendDraft, textVersion, useFormDraft } from "../lib/form-drafts";
import { ShortDraftNotices } from "../lib/short-draft-notices";
/** `/app/$organizationSlug/settings/$section`: members and the organization's settings. */
export function OrganizationSettingsRoute() {
  const { org, contextKey } = useOrganizationScope();
  const { section } = useParams({ strict: false });
  // An unknown section is a missing page, not a permission matter.
  if (section !== "members" && section !== "organization")
    return (
      <Unavailable
        title="Página não encontrada"
        description="Confira o endereço ou escolha uma página no menu da organização."
        action={
          <Link
            className={buttonClass()}
            to="/app/$organizationSlug"
            params={{ organizationSlug: org.slug }}
            activeOptions={{ exact: true }}
          >
            Voltar à organização
          </Link>
        }
      />
    );
  if (section === "members" && org.capabilities.manageMembers)
    return <Members org={org} contextKey={contextKey} />;
  if (section === "organization" && org.capabilities.manageOrganization)
    return <Settings org={org} contextKey={contextKey} />;
  return <Denied org={org} />;
}
/** After giving up the own role here, the person goes on to a page they can see, with no refusal. */
function Denied({ org }: { org: Organization }) {
  const [demoted] = useState(() => tookOwnRole(org));
  useEffect(() => {
    if (demoted) ownRole = undefined;
  }, [demoted]);
  if (demoted)
    return (
      <>
        <Pending />
        <Navigate to="/app/$organizationSlug" params={{ organizationSlug: org.slug }} replace />
      </>
    );
  return (
    <Unavailable
      title="Página indisponível para seu papel"
      description="Escolha uma página no menu da organização."
    />
  );
}
type Member = FunctionReturnType<typeof api.organizations.members>["page"][number];
/** The person in the accessible names: two members may share a name, never the e-mail. */
const personOf = (member: Member) => `${member.name}, ${member.email}`;
/** What an owner loses with each role they may take instead; who gives it back is the same. */
const demotionLoss: Record<Exclude<MembershipRole, "owner">, string> = {
  admin:
    "Você continua na gestão da organização, mas deixa de gerir proprietários e administradores e de decidir o que é só do proprietário: ativar o Sandbox, aceitar os termos de uso, aceitar a perda de um intervalo na captura e encerrar a organização.",
  developer:
    "Você perde a gestão da organização, dos membros, do plano e das empresas, e deixa de ver documentos fiscais. Das integrações, ficam só os projetos que você criou, nas empresas com acesso concedido a você.",
  operator:
    "Você perde a gestão da organização, dos membros, do plano, das empresas e das integrações. Os documentos ficam só nas empresas com acesso concedido a você.",
  viewer:
    "Você perde a gestão da organização, dos membros, do plano, das empresas e das integrações, e deixa de operar documentos. A consulta fica só nas empresas com acesso concedido a você.",
};
/**
 * The person's own new role, for the page that mounts again with it: another version of the own
 * membership remounts the organization, and the announcement and the focus would go with it.
 */
let ownRole: { membershipId: string; role: MembershipRole } | undefined;
const tookOwnRole = (org: Organization) =>
  ownRole?.membershipId === org.membershipId && ownRole.role === org.role;
function MemberActions({
  member,
  org,
  own,
  onSave,
  onRemove,
}: {
  member: Member;
  org: Organization;
  /** The person's own row. */
  own: boolean;
  /**
   * The page changes the role and announces it: a success remounts this row. Nothing to wait for
   * when it asks first, on the person's own role.
   */
  onSave: (role: MembershipRole) => Promise<void> | undefined;
  onRemove: () => void;
}) {
  const person = personOf(member);
  const [role, setRole] = useState(member.role),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function save() {
    setError("");
    const saving = onSave(role);
    if (!saving) return;
    setBusy(true);
    try {
      await saving;
    } catch (error) {
      setError(failure(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="ui-stack">
      <div className="ui-actions">
        <label className="ui-visually-hidden" htmlFor={`role-${member.id}`}>
          Papel de {person}
        </label>
        <Select
          id={`role-${member.id}`}
          className="gestao-role-select"
          value={role}
          onChange={(e) => setRole(e.target.value as MembershipRole)}
          disabled={busy}
        >
          <RoleOptions actor={org.role} />
        </Select>
        <Button
          size="sm"
          loading={busy}
          loadingLabel="Salvando…"
          disabled={role === member.role}
          onClick={() => void save()}
        >
          {"Salvar papel "}
          <span className="ui-visually-hidden">de {person}</span>
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onRemove}>
          {own ? (
            "Sair da organização"
          ) : (
            <>
              {"Remover membro "}
              <span className="ui-visually-hidden">{person}</span>
            </>
          )}
        </Button>
      </div>
      <Feedback error={error} />
    </div>
  );
}
function Members({ org, contextKey }: { org: Organization; contextKey: string }) {
  const { results, status, loadMore } = useCachedPaginatedQuery(
    api.organizations.members,
    membersArgs({ org, contextKey }),
    { initialNumItems: MEMBERS_PAGE_SIZE },
  );
  const changeRole = useMutation(api.organizations.changeRole);
  const removeMember = useMutation(api.organizations.removeMember);
  const { guard, dialog } = useRecentLogin();
  // The invitation code only reaches the person by e-mail (#538): without account e-mail the
  // panel does not offer to send invitations. `undefined` while the answer has not arrived.
  const invitationEmail = useQuery(api.account.capabilities)?.invitationEmail;
  // The dialog and its focus target live here: on success the member's row disappears.
  const [removing, setRemoving] = useState<Member | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // The announcement and the way back of the focus live here too: the new version of the member
  // remounts the row, and with it the control the person had just used.
  const [saved, setSaved] = useState("");
  const navigate = useNavigate();
  const entry = useOrganizationEntry();
  const [demoting, setDemoting] = useState<Exclude<MembershipRole, "owner"> | null>(null);
  const [again, setAgain] = useState<{ count: number; invitation: Invitation } | null>(null);
  const [inviting, setInviting] = useState(false),
    [stillPending, setStillPending] = useState<Id<"invitations">>();
  const saving = useRef<Member | null>(null);
  async function saveRole(member: Member, role: MembershipRole) {
    saving.current = member;
    setSaved("");
    try {
      await guard(() =>
        changeRole({
          organizationId: org.id,
          membershipId: member.id,
          expectedVersion: member.version,
          role,
        }),
      );
      setSaved(`Papel atualizado: ${personOf(member)}, agora ${labels[role]}.`);
    } catch (error) {
      // Another row may be saving too, and its focus is still due.
      if (saving.current?.id === member.id) saving.current = null;
      throw error;
    }
  }
  useEffect(() => {
    const before = saving.current;
    const now = before && results.find((member) => member.id === before.id);
    if (!now || now.version === before.version) return;
    saving.current = null;
    if (focusLost())
      (document.getElementById(`role-${now.id}`) ?? list.current)?.focus({ preventScroll: true });
  }, [results]);
  /** Only an owner changes the own role (`canManageRole`), and every other role is below. */
  async function demote(role: Exclude<MembershipRole, "owner">) {
    const membershipId = org.membershipId;
    ownRole = { membershipId, role };
    try {
      await changeRole({
        organizationId: org.id,
        membershipId,
        expectedVersion: org.membershipVersion,
        role,
      });
    } catch (error) {
      ownRole = undefined;
      return failure(error);
    }
    // The page that mounts with the new role goes on: an administrator stays, the others leave.
    return "";
  }
  useEffect(() => {
    if (!tookOwnRole(org)) return;
    ownRole = undefined;
    // sync: o anúncio vem da página anterior, que saiu com a versão antiga do vínculo.
    setSaved(`Papel atualizado: você agora é ${labels[org.role]}.`);
    if (focusLost()) pageHeading()?.focus({ preventScroll: true });
  }, [org]);
  async function remove(member: Member) {
    try {
      await removeMember({
        organizationId: org.id,
        membershipId: member.id,
        expectedVersion: member.version,
      });
      if (member.id === org.membershipId) {
        // The organization leaves the screen at once, as when switching to another one.
        entry?.leave();
        void navigate({ to: "/app", replace: true });
      }
      return "";
    } catch (error) {
      return failure(error);
    }
  }
  const columns: Array<Column<Member>> = [
    {
      key: "person",
      header: "Pessoa",
      primary: true,
      placeholder: (
        <span className="gestao-person">
          <span className="gestao-person__avatar" />
          <span className="gestao-cell">
            <span>
              <SkeletonText width="9em" />
            </span>
            <span className="gestao-meta">
              <SkeletonText width="12em" />
            </span>
          </span>
        </span>
      ),
      cell: (member) => (
        <span className="gestao-person">
          <span className="gestao-person__avatar" aria-hidden="true">
            {member.name.trim().charAt(0).toUpperCase() || "?"}
          </span>
          <span className="gestao-cell">
            <span>
              {member.name}
              {member.id === org.membershipId ? " (você)" : ""}
            </span>
            <span className="gestao-meta">{member.email}</span>
          </span>
        </span>
      ),
    },
    {
      key: "role",
      header: "Papel",
      // The usual first page: the owner alone, with the badge and the last-owner note.
      placeholder: (
        <span className="gestao-cell">
          <StatusBadge>
            <SkeletonText width="5em" />
          </StatusBadge>
          <span className="gestao-meta">
            <SkeletonText width="8em" />
          </span>
        </span>
      ),
      cell: (member) => (
        <span className="gestao-cell">
          <StatusBadge tone={member.role === "owner" ? "info" : "neutral"}>
            {labels[member.role]}
          </StatusBadge>
          {member.role === "owner" && org.ownerCount === 1 ? (
            <span className="gestao-meta">Último proprietário</span>
          ) : null}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Ações",
      // The owner's note, which takes two lines on the phone.
      placeholder: (
        <span className="gestao-cell">
          <span className="gestao-meta">
            <SkeletonText width="12em" />
          </span>
          <span className="gestao-meta">
            <SkeletonText width="8em" />
          </span>
        </span>
      ),
      cell: (member) => {
        const lastOwner = member.role === "owner" && org.ownerCount === 1;
        return canManageRole(org.role, member.role) && !lastOwner ? (
          <MemberActions
            key={`${member.id}:${member.version}`}
            member={member}
            org={org}
            own={member.id === org.membershipId}
            onSave={(role) => {
              if (member.id !== org.membershipId || role === "owner") return saveRole(member, role);
              setDemoting(role);
              return undefined;
            }}
            onRemove={() => setRemoving(member)}
          />
        ) : (
          <span className="gestao-meta">
            {lastOwner
              ? "A equipe precisa de pelo menos um proprietário."
              : "Só um proprietário altera este papel."}
          </span>
        );
      },
    },
  ];
  return (
    <Page>
      <PageHeader
        title="Membros"
        description="Quem acessa a organização, com qual papel, e os convites em aberto. A equipe precisa manter pelo menos um proprietário."
      />
      <p role="status" className="ui-visually-hidden">
        {saved}
      </p>
      <div ref={list} tabIndex={-1}>
        <Card title="Pessoas com acesso" flush>
          <DataTable
            label="Membros"
            columns={columns}
            rows={results}
            rowKey={(member) => `${member.id}:${member.version}`}
            loading={
              status === "LoadingFirstPage" ? { label: "Carregando os membros…" } : undefined
            }
          />
          <div className="gestao-footer">
            <More list="membros" status={status} results={results} loadMore={loadMore} />
          </div>
        </Card>
      </div>
      {dialog}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        {...(removing?.id === org.membershipId
          ? {
              title: `Sair de ${org.name}?`,
              description:
                "É a sua própria conta. Você perde na hora o acesso à organização, às empresas e aos documentos dela, também nas telas que já tem abertas, e os convites que você enviou e ninguém aceitou deixam de valer. Para voltar, você precisa de um novo convite, e só outro proprietário pode convidar você de novo como proprietário.",
              confirmLabel: "Sair da organização",
              busyLabel: "Saindo…",
            }
          : {
              title: `Remover ${removing?.name ?? "este membro"}?`,
              description:
                "A pessoa perde o acesso a esta organização na hora, também nas telas que já tem abertas. Os convites pendentes para o e-mail dela são revogados; para voltar, ela precisa de um novo convite.",
              confirmLabel: "Confirmar remoção",
              busyLabel: "Removendo…",
            })}
        onConfirm={() => (removing ? remove(removing) : Promise.resolve(""))}
        returnFocusTo={() => list.current}
      />
      <ConfirmDialog
        open={demoting !== null}
        onOpenChange={(open) => {
          if (!open) setDemoting(null);
        }}
        title={`Mudar o seu papel para ${demoting ? labels[demoting] : ""}?`}
        description={`Você deixa de ser proprietário na hora. ${demoting ? demotionLoss[demoting] : ""} Os convites que você enviou e ninguém aceitou deixam de valer. Só outro proprietário pode devolver o seu papel.`}
        confirmLabel="Mudar meu papel"
        busyLabel="Mudando…"
        onConfirm={() => (demoting ? demote(demoting) : Promise.resolve(""))}
        returnFocusTo={() => list.current}
      />
      <InvitationForm
        key={again?.count}
        org={org}
        contextKey={contextKey}
        invitationEmail={invitationEmail}
        again={again?.invitation}
        busy={inviting}
        setBusy={setInviting}
        onStillPending={setStillPending}
      />
      <Invitations
        org={org}
        contextKey={contextKey}
        invitationEmail={invitationEmail}
        busy={inviting}
        stillPending={stillPending}
        onAgain={(invitation) =>
          setAgain((current) => ({ count: (current?.count ?? 0) + 1, invitation }))
        }
      />
    </Page>
  );
}
/** What the plan refuses here is the invitation: the common texts speak of documents. */
function sendFailure(error: unknown, org: Organization) {
  if (errorCode(error) === "QUOTA_EXCEEDED")
    return "A organização chegou ao limite de membros do plano, e o convite não foi enviado. Remova um membro ou mude o plano em Organização › Uso e plano.";
  const usage = usageErrorMessage(error, usageAudience(org));
  return usage ? `O convite não foi enviado. ${usage}` : failure(error);
}
function InvitationForm({
  org,
  contextKey,
  invitationEmail,
  again,
  busy,
  setBusy,
  onStillPending,
}: {
  org: Organization;
  contextKey: string;
  invitationEmail: boolean | undefined;
  /** The expired invitation to send again: the form opens with it, and only the person sends. */
  again: Invitation | undefined;
  /** Held by the page: another invitation to send again would replace this form midway. */
  busy: boolean;
  setBusy: (busy: boolean) => void;
  /** The server still accepts the invitation this console took for expired. */
  onStillPending: (invitationId: Id<"invitations">) => void;
}) {
  const send = useAction(api.invitations.send);
  const { guard, dialog } = useRecentLogin();
  const [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [emailValue, setEmailValue] = useState(again?.email ?? ""),
    [role, setRole] = useState<MembershipRole>(again?.role ?? "viewer"),
    [companyIds, setCompanyIds] = useState<Id<"companies">[]>(() =>
      (again?.companies ?? []).flatMap(({ companyId, name }) => (name === null ? [] : [companyId])),
    ),
    // Each invitation sent starts the company choice over, its search included.
    [sent, setSent] = useState(0);
  const fields = useFieldErrors(busy);
  useEffect(() => {
    if (again) focusField("invitation-email");
  }, [again]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!invitationEmail) return;
    setError("");
    setMessage("");
    const email = emailValue,
      refused = checkFields({ email }).email;
    if (
      fields.refuse(
        refused
          ? { "invitation-email": email.trim() ? refused : "Informe o e-mail da pessoa." }
          : {},
      )
    )
      return;
    setBusy(true);
    try {
      // The picker only offers companies for roles that need grants; the server checks again.
      const chosen = role === "owner" || role === "admin" ? [] : companyIds;
      const result = await guard(() =>
        send({ organizationId: org.id, email, role, companyIds: chosen }),
      );
      if (result.delivered) {
        setMessage(sentMessage(role, chosen.length));
        setEmailValue("");
        setRole("viewer");
        setCompanyIds([]);
        setSent((count) => count + 1);
      } else
        setError(
          "O envio não foi confirmado. O convite não concede acesso. Confira o e-mail e tente enviar novamente.",
        );
    } catch (error) {
      if (errorCode(error) === "INVITATION_PENDING" && email === again?.email)
        onStillPending(again.id);
      setError(
        fields.place(
          [
            "INVALID_EMAIL",
            "INVITATION_PENDING",
            "INVITATION_DAILY_LIMIT",
            "SELF_INVITATION",
          ].includes(errorCode(error))
            ? "invitation-email"
            : undefined,
          sendFailure(error, org),
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  // Drawn at once, in its final size, while the answer on account e-mail is on its way: only the
  // submit waits (#645). The panel that sends no e-mail swaps it for the notice below.
  if (invitationEmail === false)
    return (
      <Card title="Convidar uma pessoa">
        <Callout title="Este painel não envia convites">
          O código do convite só chega à pessoa por e-mail, e este painel não envia e-mails de
          conta. Para convidar alguém, peça a quem administra o painel que ative o envio de e-mails
          de conta.
        </Callout>
      </Card>
    );
  return (
    <Card
      title="Convidar uma pessoa"
      className="ui-card--split"
      description={
        // Until the answer arrives the promise of an e-mail only keeps its place, unseen.
        <span
          className={invitationEmail ? undefined : "ui-reserve"}
          aria-hidden={invitationEmail ? undefined : true}
        >
          O convite vale por 72 horas. O e-mail só será enviado quando você confirmar abaixo. Ele
          traz um link que abre o convite no painel e o código, para quem preferir colar.
        </span>
      }
    >
      {dialog}
      <form className="ui-form" onSubmit={submit} aria-busy={busy} {...fields.props}>
        <div className="gestao-inline-form">
          <FormField
            id="invitation-email"
            label="E-mail da pessoa"
            error={fields.errors["invitation-email"]}
          >
            <Input
              {...fields.control("invitation-email")}
              name="email"
              type="email"
              value={emailValue}
              onChange={(event) => setEmailValue(event.target.value)}
              maxLength={254}
              required
              disabled={busy}
              autoComplete="off"
            />
          </FormField>
          <div className="gestao-narrow">
            <FormField
              id="invitation-role"
              label="Papel no convite"
              help={
                org.role === "admin"
                  ? "Apenas proprietários podem conceder os papéis de administrador e proprietário."
                  : undefined
              }
            >
              <Select
                {...controlProps("invitation-role", undefined, org.role === "admin")}
                name="role"
                value={role}
                onChange={(event) => {
                  setRole(event.target.value as MembershipRole);
                  setMessage("");
                }}
                disabled={busy}
              >
                <RoleOptions actor={org.role} />
              </Select>
            </FormField>
          </div>
          <div className="ui-actions">
            <Button
              type="submit"
              variant="primary"
              icon="plus"
              loading={busy}
              loadingLabel="Enviando…"
              disabled={invitationEmail === undefined}
            >
              Enviar convite
            </Button>
            {invitationEmail === undefined && (
              <span className="ui-visually-hidden" role="status">
                Carregando as opções de convite…
              </span>
            )}
          </div>
        </div>
        <InvitationCompanyPicker
          key={sent}
          organizationId={org.id}
          contextKey={contextKey}
          role={role}
          selected={companyIds}
          onChange={setCompanyIds}
          disabled={busy}
          again={sent ? undefined : again?.companies}
        />
        <Feedback error={error} message={message} />
      </form>
    </Card>
  );
}
const invitationLabels: Record<string, [Tone, string]> = {
  sending: ["info", "Enviando"],
  pending: ["warning", "Pendente"],
  accepted: ["success", "Aceito"],
  expired: ["neutral", "Expirado"],
  revoked: ["neutral", "Revogado"],
  "delivery-failed": ["danger", "Envio não confirmado"],
};
type Invitation = FunctionReturnType<typeof api.invitations.list>["page"][number];
function Invitations({
  org,
  contextKey,
  invitationEmail,
  busy,
  stillPending,
  onAgain,
}: {
  org: Organization;
  contextKey: string;
  invitationEmail: boolean | undefined;
  busy: boolean;
  /** Refused as still open, so this computer's clock is ahead: "Revogar" comes back for it. */
  stillPending: Id<"invitations"> | undefined;
  onAgain: (invitation: Invitation) => void;
}) {
  const { results, status, loadMore } = useCachedPaginatedQuery(
    api.invitations.list,
    { organizationId: org.id, contextKey },
    { initialNumItems: 20 },
  );
  // The server's query never reads the clock (#45): the console says which open invitations are
  // past their validity, also when it passes with the page open.
  const isOpen = (i: Invitation) => i.status === "pending" || i.status === "sending";
  const now = useNow(results.filter(isOpen).map((i) => i.expiresAt));
  const standing = (i: Invitation) =>
    i.id !== stillPending && isOpen(i) && i.expiresAt <= now ? "expired" : i.status;
  const revoke = useMutation(api.invitations.revoke);
  const [revoking, setRevoking] = useState<Invitation | null>(null);
  const area = useRef<HTMLDivElement>(null);
  async function cancel(invitationId: Id<"invitations">) {
    try {
      await revoke({ organizationId: org.id, invitationId });
      return "";
    } catch (error) {
      return failure(error);
    }
  }
  const columns: Array<Column<Invitation>> = [
    { key: "email", header: "E-mail", primary: true, cell: (i) => i.email || "Conta excluída" },
    { key: "role", header: "Papel", cell: (i) => labels[i.role] },
    {
      key: "companies",
      header: "Empresas",
      cell: (i) => (
        <InvitationCompaniesSummary companyAccess={i.companyAccess} companies={i.companies} />
      ),
    },
    {
      key: "status",
      header: "Situação",
      cell: (i) => {
        const [tone, label] = invitationLabels[standing(i)] ?? ["neutral", i.status];
        return <StatusBadge tone={tone}>{label}</StatusBadge>;
      },
    },
    {
      key: "expires",
      header: "Validade",
      cell: (i) => <span className="gestao-time">{formatDateTime(i.expiresAt)}</span>,
    },
    {
      key: "actions",
      header: "Ações",
      cell: (i) => {
        const expired = standing(i) === "expired";
        // Sending again depends on the account e-mail, as the form above does.
        if (!isOpen(i) || !canManageRole(org.role, i.role) || (expired && !invitationEmail))
          return <span className="gestao-meta">—</span>;
        return expired ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAgain(i)}>
            {"Convidar de novo "}
            <span className="ui-visually-hidden">{i.email}</span>
          </Button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setRevoking(i)}>
            {"Revogar convite "}
            <span className="ui-visually-hidden">de {i.email || "conta excluída"}</span>
          </Button>
        );
      },
    },
  ];
  return (
    <div ref={area} tabIndex={-1}>
      <Card title="Convites" flush>
        {status === "LoadingFirstPage" ? (
          <div className="gestao-body">
            <SkeletonBlock label="Carregando os convites…" />
          </div>
        ) : (
          <DataTable
            label="Convites"
            columns={columns}
            rows={results}
            rowKey={(i) => i.id}
            empty={
              invitationEmail === false ? (
                <EmptyState
                  icon="users"
                  headingLevel={3}
                  title="Nenhum convite nesta organização"
                />
              ) : (
                <EmptyState
                  icon="users"
                  headingLevel={3}
                  title="Nenhum convite enviado nesta organização"
                  description="Os convites enviados aparecem aqui, com a situação de cada um."
                />
              )
            }
          />
        )}
        <div className="gestao-footer">
          <More list="convites" status={status} results={results} loadMore={loadMore} />
        </div>
      </Card>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={`Revogar o convite de ${revoking?.email || "esta pessoa"}?`}
        description={
          invitationEmail !== false
            ? "O link e o código deixam de valer na hora. Para convidar de novo, envie outro convite."
            : "O link e o código deixam de valer na hora."
        }
        confirmLabel="Confirmar revogação"
        busyLabel="Revogando…"
        onConfirm={() => (revoking ? cancel(revoking.id) : Promise.resolve(""))}
        returnFocusTo={() => area.current}
      />
    </div>
  );
}
const activityLabels = {
  "organization.created": "Organização criada",
  "organization.updated": "Organização atualizada",
  "organization.closure-requested": "Encerramento solicitado",
  "organization.terms-accepted": "Termos de uso aceitos",
  "organization.kept-active": "Organização mantida ativa",
  "member.role-changed": "Papel alterado",
  "member.removed": "Membro removido",
  "member.joined": "Convite aceito e acesso concedido",
  "member.email-changed": "E-mail de membro alterado",
  "invitation.created": "Convite criado",
  "invitation.revoked": "Convite revogado",
  "invitation.sent": "Convite enviado",
  "invitation.delivery-failed": "Envio não confirmado",
};
const NAME_LENGTH = "Informe um nome entre 2 e 80 caracteres.";
function Settings({ org, contextKey }: { org: Organization; contextKey: string }) {
  const update = useMutation(api.organizations.update);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const { results, status, loadMore } = useCachedPaginatedQuery(
    api.organizations.activity,
    { organizationId: org.id, contextKey },
    { initialNumItems: 20 },
  );
  // The new name survives a drop (#673); another session's rename meanwhile is a conflict. The
  // server keeps no version of the name, so the draft follows the saved name itself.
  const draft = useFormDraft("organization-name", organizationDraftScope(org), {
    version: textVersion(org.name),
    values: { name: org.name },
  });
  const waiting = draft.saving && !busy;
  const fields = useFieldErrors(busy);
  const unchanged = draft.values.name.trim() === org.name.trim();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || draft.saving || draft.conflict || unchanged) return;
    const { name } = draft.values;
    setError("");
    setMessage("");
    if (fields.refuse(name.trim().length < 2 ? { "settings-name": NAME_LENGTH } : {})) return;
    setBusy(true);
    try {
      await sendDraft(draft, () => update({ organizationId: org.id, name }), failure);
      setMessage("Nome da organização atualizado.");
    } catch (error) {
      setError(
        fields.place(
          errorCode(error) === "INVALID_NAME" ? "settings-name" : undefined,
          failure(error),
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page>
      <PageHeader
        title="Configurações"
        description="O nome, o que mudou no acesso e o encerramento da organização."
      />
      <Card
        title="Nome"
        description="Aparece no menu, nos convites e nos e-mails da organização."
        className="ui-card--split"
      >
        <form className="ui-form" onSubmit={submit} aria-busy={busy || waiting} {...fields.props}>
          <ShortDraftNotices
            draft={{
              ...draft,
              // The fields get other values without a change of their own.
              discard: () => {
                fields.refuse({});
                draft.discard();
              },
              takeTheirs: () => {
                fields.refuse({});
                draft.takeTheirs();
              },
            }}
            subject="o nome da organização"
            field={{ key: "name", label: "Nome da organização" }}
            waiting={waiting ? "Aguardando o servidor salvar o nome da organização." : null}
          />
          <div className="gestao-inline-form">
            <FormField
              id="settings-name"
              label="Nome da organização"
              error={fields.errors["settings-name"]}
            >
              <Input
                {...fields.control("settings-name", true)}
                name="name"
                value={draft.values.name}
                onChange={(event) => {
                  draft.edit({ name: event.target.value });
                  setMessage("");
                }}
                minLength={2}
                maxLength={80}
                required
                disabled={busy || waiting}
              />
            </FormField>
            <div className="ui-actions">
              <Button
                type="submit"
                variant="primary"
                loading={busy}
                loadingLabel="Salvando…"
                disabled={waiting || !!draft.conflict || unchanged}
              >
                Salvar nome
              </Button>
            </div>
          </div>
          {/* Below the row, so the button lines up with the field. */}
          <p id="settings-name-help" className="ui-help">
            Endereço permanente: <span className="ui-mono">/app/{org.slug}</span>
          </p>
          <Feedback error={error} message={message} />
        </form>
      </Card>
      <Card
        title="Atividade"
        description="As alterações de acesso e da organização, da mais recente à mais antiga."
        flush
      >
        {status === "LoadingFirstPage" ? (
          <div className="gestao-body">
            <SkeletonBlock label="Carregando a atividade…" />
          </div>
        ) : results.length ? (
          <ol className="gestao-list">
            {results.map((item) => (
              <li key={item.id}>
                <div className="gestao-row">
                  <p className="gestao-row__title">
                    {activityLabels[item.action]}
                    {item.beforeRole || item.afterRole ? (
                      <span className="gestao-meta">
                        {[item.beforeRole, item.afterRole]
                          .flatMap((role) => (role ? labels[role] : []))
                          .join(" → ")}
                      </span>
                    ) : null}
                  </p>
                  <time
                    className="gestao-meta gestao-time"
                    dateTime={new Date(item.createdAt).toISOString()}
                  >
                    {formatDateTime(item.createdAt)}
                  </time>
                </div>
                <span className="gestao-meta">{eventPeople(item)}</span>
              </li>
            ))}
          </ol>
        ) : (
          <EmptyState icon="inbox" headingLevel={3} title="Nenhuma atividade registrada" />
        )}
        <div className="gestao-footer">
          <More
            list="registros de atividade"
            status={status}
            results={results}
            loadMore={loadMore}
          />
        </div>
      </Card>
      {org.role === "owner" && <CloseOrganization org={org} />}
    </Page>
  );
}
function CloseOrganization({ org }: { org: Organization }) {
  const close = useMutation(api.organizationClosure.close);
  const { guard, dialog } = useRecentLogin();
  // The terms of use 1.5 turn the closure into the one without guard (#499) while the page is open.
  const unguarded = useNow(UNGUARDED_CLOSURE_FROM) >= UNGUARDED_CLOSURE_FROM;
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const fields = useFieldErrors(busy);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    const missing = { "close-confirmation": "Digite o endereço da organização para confirmar." };
    if (fields.refuse(invalidFields(event.currentTarget, missing))) return;
    setBusy(true);
    try {
      // The context subscription shows the closure as soon as it commits.
      await guard(() =>
        close({ organizationId: org.id, confirmation: textField(form, "confirmation") }),
      );
    } catch (error) {
      setError(
        fields.place(
          errorCode(error) === "CONFIRMATION_MISMATCH" ? "close-confirmation" : undefined,
          failure(error),
        ),
      );
      setBusy(false);
    }
  }
  return (
    <Card
      title="Encerrar organização"
      className="gestao-danger ui-card--split"
      description="Desativa as operações na hora e abre 30 dias para exportar os dados."
    >
      {dialog}
      <form className="ui-form" onSubmit={submit} aria-busy={busy} {...fields.props}>
        <p className="gestao-help">
          O encerramento desativa na hora as operações, os projetos, as chaves de API, os webhooks,
          os certificados e os convites. Durante 30 dias, proprietários e administradores podem
          exportar os dados.{" "}
          {unguarded
            ? "Em seguida, a organização e os dados dela, inclusive os documentos fiscais, são excluídos em até 7 dias: exporte antes os XMLs que precisar guardar. A guarda das notas exigida em lei é obrigação do emitente e do destinatário. A Freecorps conserva os registros comerciais, de cobrança e de acesso pelos prazos da política de privacidade."
            : "Em seguida, cadastro, membros, certificados, projetos e chaves são excluídos em até 7 dias. Documentos fiscais, operações e registros de cobrança continuam guardados pelos prazos legais."}
        </p>
        <FormField
          id="close-confirmation"
          label={
            <>
              Para confirmar, digite o endereço da organização:{" "}
              <span className="ui-mono">{org.slug}</span>
            </>
          }
          error={fields.errors["close-confirmation"]}
        >
          <Input
            {...fields.control("close-confirmation")}
            name="confirmation"
            className="ui-mono"
            autoComplete="off"
            required
            disabled={busy}
          />
        </FormField>
        <Feedback error={error} />
        <div>
          <Button type="submit" variant="danger" loading={busy} loadingLabel="Encerrando…">
            Encerrar organização
          </Button>
        </div>
      </form>
    </Card>
  );
}
