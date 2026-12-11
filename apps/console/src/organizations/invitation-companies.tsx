import type { FunctionReturnType } from "convex/server";
import {
  formatCnpj,
  invitationCompanyLimit,
  needsCompanyGrants,
} from "@freecorps/contracts/companies";
import type { MembershipRole } from "@freecorps/contracts/organizations";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { usePaginatedQuery } from "../lib/convex-query";
import { plural } from "../lib/format";
import { More } from "../lib/load-more";
import { Checkbox } from "../ui/form";
import { Callout, Skeleton, SkeletonText } from "../ui/layout";

// The companies of an invitation (#32): the choice when inviting, the summary in the list and
// on the acceptance screen, and the result of the acceptance. The server decides what is
// granted; these only show the intent and the answer.

type InvitationCompany = FunctionReturnType<
  typeof api.invitations.list
>["page"][number]["companies"][number];
type CompanyAccess = FunctionReturnType<
  typeof api.invitations.list
>["page"][number]["companyAccess"];
export type Accepted = FunctionReturnType<typeof api.invitations.accept>;

const allCompanies = "Todas as empresas da organização, pelo papel.";
const noCompanies =
  "Nenhuma. A pessoa entra sem ver empresas até um proprietário ou administrador conceder o acesso em cada empresa.";

/** "1 empresa", "3 empresas": o número e a palavra na forma de `plural`. */
const counted = (count: number, one: string, many: string) =>
  `${count} ${plural(count, one, many)}`;

/**
 * The picker while the companies load: the scroll box of the choices at its full height and the
 * line below it, so the list arrives without pushing the invitations card out of place (#645).
 */
function ChoicesSkeleton() {
  // Two children of the fieldset, as the list and its line below are, so its gap applies too.
  return (
    <>
      <div className="gestao-choices gestao-choices--scroll gestao-choices--loading" role="status">
        <span className="ui-visually-hidden">Carregando as empresas…</span>
        {Array.from({ length: 12 }, (_, index) => (
          <div className="gestao-choice" key={index} aria-hidden="true">
            <span className="ui-checkbox">
              <Skeleton width={16} height={16} />
              <span>
                <SkeletonText width="9em" />
                <span className="ui-checkbox__help">
                  <SkeletonText width="8em" />
                </span>
              </span>
            </span>
          </div>
        ))}
      </div>
      <p className="gestao-help" aria-hidden="true">
        <SkeletonText width="20em" />
      </p>
    </>
  );
}
/**
 * The companies the invited person will reach, for a role that needs grants. Owner and admin
 * reach every company; for them the choice does not appear, so it never reads as a limit.
 */
export function InvitationCompanyPicker({
  organizationId,
  contextKey,
  role,
  selected,
  onChange,
  disabled,
}: {
  organizationId: Id<"organizations">;
  contextKey: string;
  role: MembershipRole;
  selected: Id<"companies">[];
  onChange: (companyIds: Id<"companies">[]) => void;
  disabled: boolean;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.companies.list,
    needsCompanyGrants(role) ? { organizationId, contextKey } : "skip",
    { initialNumItems: 50 },
  );
  if (!needsCompanyGrants(role))
    return (
      <p className="gestao-help">Proprietários e administradores acessam todas as empresas.</p>
    );
  const full = selected.length >= invitationCompanyLimit;
  return (
    <fieldset className="gestao-fieldset" disabled={disabled}>
      <legend>Empresas que a pessoa poderá acessar</legend>
      {status === "LoadingFirstPage" ? (
        <ChoicesSkeleton />
      ) : results.length === 0 ? (
        <p className="gestao-help">
          Nenhuma empresa cadastrada. A pessoa entra sem acesso a empresas; conceda depois, em cada
          empresa.
        </p>
      ) : (
        <>
          <div className="gestao-choices gestao-choices--scroll">
            {results.map((company) => {
              const checked = selected.includes(company.id);
              return (
                <div className="gestao-choice" key={company.id}>
                  <Checkbox
                    label={company.name}
                    help={formatCnpj(company.cnpj)}
                    checked={checked}
                    disabled={!checked && full}
                    onChange={(event) =>
                      onChange(
                        event.target.checked
                          ? [...selected, company.id]
                          : selected.filter((id) => id !== company.id),
                      )
                    }
                  />
                </div>
              );
            })}
          </div>
          <p className="gestao-help" aria-live="polite">
            {selected.length === 0
              ? "Sem empresas marcadas, a pessoa entra sem acesso a nenhuma empresa até receber uma concessão."
              : full
                ? `Limite de ${invitationCompanyLimit} empresas por convite. Conceda as demais depois, em cada empresa.`
                : `${counted(selected.length, "empresa marcada", "empresas marcadas")}. O acesso é conferido de novo no aceite.`}
          </p>
          <More status={status} loadMore={loadMore} />
        </>
      )}
    </fieldset>
  );
}

/** The confirmation after sending, saying what the acceptance will grant. */
export function sentMessage(role: MembershipRole, companies: number) {
  const base = "Convite enviado. A pessoa deverá entrar com este e-mail verificado para aceitar.";
  if (!needsCompanyGrants(role)) return `${base} O papel dá acesso a todas as empresas.`;
  return companies
    ? `${base} No aceite, recebe acesso a ${counted(companies, "empresa", "empresas")} que ainda existir${companies === 1 ? "" : "em"}.`
    : `${base} O convite não inclui empresas: depois do aceite, conceda o acesso em cada empresa.`;
}

/** The companies of an invitation in one line, for the list of invitations. */
export function InvitationCompaniesSummary({
  companyAccess,
  companies,
}: {
  companyAccess: CompanyAccess;
  companies: InvitationCompany[];
}) {
  if (companyAccess === "all") return <span className="gestao-meta">Todas, pelo papel</span>;
  if (companies.length === 0) return <span className="gestao-meta">Nenhuma</span>;
  const removed = companies.filter((company) => company.name === null).length;
  return (
    <span className="gestao-cell">
      <span>
        {companies.flatMap((company) => (company.name === null ? [] : [company.name])).join(", ") ||
          "Nenhuma disponível"}
      </span>
      {removed ? (
        <span className="gestao-meta">
          {counted(
            removed,
            "empresa removida não será concedida",
            "empresas removidas não serão concedidas",
          )}
        </span>
      ) : null}
    </span>
  );
}

/** The companies on the acceptance screen, before the person confirms. */
export function previewCompanies(companyAccess: CompanyAccess, companies: InvitationCompany[]) {
  if (companyAccess === "all") return allCompanies;
  // Names repeat across companies (only the CNPJ is unique), so the list is keyed by id.
  const names = companies.flatMap(({ companyId, name }) =>
    name === null ? [] : [{ companyId, name }],
  );
  const removed = companies.length - names.length;
  if (names.length === 0 && removed === 0) return noCompanies;
  return (
    <>
      {names.length ? (
        <ul className="gestao-list">
          {names.map(({ companyId, name }) => (
            <li key={companyId}>{name}</li>
          ))}
        </ul>
      ) : null}
      {removed ? (
        <span className="gestao-meta">
          {counted(
            removed,
            "empresa do convite não existe mais e não será concedida.",
            "empresas do convite não existem mais e não serão concedidas.",
          )}
        </span>
      ) : null}
    </>
  );
}

/** What the acceptance granted and what it left out, as the server answered. */
export function AcceptedCompanies({ result }: { result: Accepted }) {
  if (result.companyAccess === "all")
    return (
      <Callout tone="success">Seu papel dá acesso a todas as empresas da organização.</Callout>
    );
  return (
    <div className="ui-stack">
      {result.granted.length ? (
        <Callout tone="success" title="Acesso concedido às empresas">
          <ul className="gestao-list">
            {result.granted.map((company) => (
              <li key={company.companyId}>{company.name}</li>
            ))}
          </ul>
        </Callout>
      ) : (
        <Callout tone="warning" title="Você ainda não tem acesso a nenhuma empresa.">
          Peça a um proprietário ou administrador da organização que conceda o acesso às empresas
          com que você vai trabalhar.
        </Callout>
      )}
      {result.dropped.length ? (
        <Callout tone="warning">
          {counted(
            result.dropped.length,
            "empresa do convite foi removida da organização e não foi concedida.",
            "empresas do convite foram removidas da organização e não foram concedidas.",
          )}
        </Callout>
      ) : null}
    </div>
  );
}
