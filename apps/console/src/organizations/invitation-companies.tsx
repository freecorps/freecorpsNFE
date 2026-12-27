import type { FunctionReturnType } from "convex/server";
import { useDeferredValue, useId, useState } from "react";
import {
  companySearchLimit,
  companySearchMaxLength,
  formatCnpj,
  invitationCompanyLimit,
  needsCompanyGrants,
} from "@freecorps/contracts/companies";
import type { MembershipRole } from "@freecorps/contracts/organizations";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { usePaginatedQuery, useQuery } from "../lib/convex-query";
import { plural } from "../lib/format";
import { useSettled } from "../lib/product-components";
import { More, useFilledPage } from "../lib/load-more";
import { Checkbox, FormField, Input } from "../ui/form";
import { Callout, Skeleton, SkeletonBlock, SkeletonText } from "../ui/layout";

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

/** Up to this many companies the choice is a grid; above it, a search over a list of fixed height. */
export const pickerGridLimit = 10;

/** Without `cnpj`: named by an earlier invitation, before the list brings the company itself. */
type PickerCompany = { id: Id<"companies">; name: string; cnpj?: string };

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
 * Above `pickerGridLimit` companies (#649) the choice is a search answered by the server
 * (`companies.search`, cut at `companySearchLimit`) over a list of fixed height, with the
 * companies already marked kept on top. `again` are the companies of the invitation being sent
 * again: a marked one the list does not bring (archived, or past its first page) still shows.
 */
export function InvitationCompanyPicker({
  organizationId,
  contextKey,
  role,
  selected,
  onChange,
  disabled,
  again = [],
}: {
  organizationId: Id<"organizations">;
  contextKey: string;
  role: MembershipRole;
  selected: Id<"companies">[];
  onChange: (companyIds: Id<"companies">[]) => void;
  disabled: boolean;
  again?: InvitationCompany[];
}) {
  const needs = needsCompanyGrants(role);
  const { results, status, loadMore } = useFilledPage(
    usePaginatedQuery(api.companies.list, needs ? { organizationId, contextKey } : "skip", {
      initialNumItems: 50,
    }),
  );
  const searchId = useId();
  const [text, setText] = useState("");
  const typed = useDeferredValue(text.trim());
  const found = useQuery(
    api.companies.search,
    needs && typed ? { organizationId, contextKey, text: typed } : "skip",
  );
  // The last answer stays on screen while the next one loads, so the list does not blink per key;
  // the count waits for the answer to the text typed now.
  const settled = useSettled(found, organizationId);
  const answer = typed ? settled : undefined;
  const searching = !!typed && found === undefined;
  // The marked companies by id, so they stay on top while the search shows others.
  const [marked, setMarked] = useState(
    () =>
      new Map<Id<"companies">, PickerCompany>(
        again.flatMap(({ companyId: id, name }) => (name === null ? [] : [[id, { id, name }]])),
      ),
  );
  if (!needs)
    return (
      <p className="gestao-help">Proprietários e administradores acessam todas as empresas.</p>
    );
  const full = selected.length >= invitationCompanyLimit;
  const many =
    results.length > pickerGridLimit || status === "CanLoadMore" || status === "LoadingMore";
  const toggle = (company: PickerCompany, checked: boolean) => {
    if (checked) setMarked((current) => new Map(current).set(company.id, company));
    onChange(checked ? [...selected, company.id] : selected.filter((id) => id !== company.id));
  };
  const choice = (company: PickerCompany) => {
    const checked = selected.includes(company.id);
    return (
      <div className="gestao-choice" key={company.id}>
        <Checkbox
          label={company.name}
          help={company.cnpj && formatCnpj(company.cnpj)}
          checked={checked}
          disabled={!checked && full}
          onChange={(event) => toggle(company, event.target.checked)}
        />
      </div>
    );
  };
  const known = new Map<Id<"companies">, PickerCompany>([
    ...marked,
    ...results.map((company) => [company.id, company] as const),
  ]);
  const markedCompanies = selected.flatMap((id) => {
    const company = known.get(id);
    return company ? [company] : [];
  });
  // Unmarked, one the list does not bring stays, to be marked again.
  const extras = [...marked.values()].filter(({ id }) => !results.some((row) => row.id === id));
  const listed = (typed ? (answer ?? []) : [...results, ...extras]).filter(
    (company) => !selected.includes(company.id),
  );
  return (
    <fieldset className="gestao-fieldset" disabled={disabled}>
      <legend>Empresas que a pessoa poderá acessar</legend>
      {status === "LoadingFirstPage" ? (
        <ChoicesSkeleton />
      ) : results.length === 0 && marked.size === 0 ? (
        <p className="gestao-help">
          Nenhuma empresa cadastrada. A pessoa entra sem acesso a empresas; conceda depois, em cada
          empresa.
        </p>
      ) : (
        <>
          {many ? (
            <>
              {markedCompanies.length ? (
                <div className="gestao-choices">{markedCompanies.map(choice)}</div>
              ) : null}
              <FormField id={searchId} label="Buscar empresa">
                <Input
                  id={searchId}
                  type="search"
                  value={text}
                  maxLength={companySearchMaxLength}
                  placeholder="Nome ou CNPJ"
                  autoComplete="off"
                  onChange={(event) => setText(event.target.value)}
                />
              </FormField>
              <div className="gestao-choices gestao-choices--scroll" aria-busy={searching}>
                {typed && answer === undefined ? (
                  <SkeletonBlock label="Buscando as empresas…" lines={2} />
                ) : listed.length ? (
                  listed.map(choice)
                ) : (
                  <p className="gestao-help">
                    {!typed || answer?.length
                      ? "As empresas desta lista já estão marcadas, no topo."
                      : "Nenhuma empresa encontrada com esse nome ou CNPJ."}
                  </p>
                )}
              </div>
              {typed ? (
                <p className="gestao-help" aria-live="polite">
                  {answer === undefined || searching
                    ? ""
                    : answer.length >= companySearchLimit
                      ? `A busca mostra até ${companySearchLimit} empresas. Refine para achar outra.`
                      : `${counted(answer.length, "empresa encontrada", "empresas encontradas")}.`}
                </p>
              ) : (
                <More list="empresas" status={status} results={results} loadMore={loadMore} />
              )}
            </>
          ) : (
            <div className="gestao-choices gestao-choices--scroll">
              {[...results, ...extras].map(choice)}
            </div>
          )}
          <p className="gestao-help" aria-live="polite">
            {selected.length === 0
              ? "Sem empresas marcadas, a pessoa entra sem acesso a nenhuma empresa até receber uma concessão."
              : full
                ? `Limite de ${invitationCompanyLimit} empresas por convite. Conceda as demais depois, em cada empresa.`
                : `${counted(selected.length, "empresa marcada", "empresas marcadas")}. O acesso é conferido de novo no aceite.`}
          </p>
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
  if (companyAccess === "all")
    return <span className="gestao-meta gestao-whole-words">Todas, pelo papel</span>;
  if (companies.length === 0)
    return <span className="gestao-meta gestao-whole-words">Nenhuma</span>;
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
        <Callout tone="warning" title="Você ainda não tem acesso a nenhuma empresa">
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
