import type { FunctionReturnType } from "convex/server";
import type { MembershipRole } from "@freecorps/contracts/organizations";
import type { api } from "../../../platform/convex/_generated/api";
import type { Organization } from "./organizations/organizations";

/**
 * The task the Início guides (#510): a closed list, with the URL value in Portuguese. The choice
 * is a preference of this browser, never access: the server computes every step (`tasks` of
 * `consoleHome.summary`) and checks every action again.
 */
export const consoleTasks = ["importar", "emitir", "capturar", "integrar"] as const;
export type ConsoleTask = (typeof consoleTasks)[number];
/** The key of each task in `consoleHome.summary.tasks`. */
export const summaryTask = {
  importar: "import",
  emitir: "issue",
  capturar: "capture",
  integrar: "integrate",
} as const satisfies Record<ConsoleTask, string>;

export const taskLabels: Record<ConsoleTask, string> = {
  importar: "Importar XML",
  emitir: "Emitir NFS-e (simulada)",
  capturar: "Capturar NF-e",
  integrar: "Integrar meu sistema",
};

/** A known task, or `undefined`: an unknown value is ignored. */
export function parseTask(value: unknown): ConsoleTask | undefined {
  return consoleTasks.find((task) => task === value);
}

/**
 * The search that carries a task to the next console address, or none: only a known task goes
 * on, so an unknown value stops at the first screen that reads it.
 */
export function taskSearch(value: unknown): { tarefa?: ConsoleTask } {
  const tarefa = parseTask(value);
  return tarefa ? { tarefa } : {};
}

/**
 * A page of the organization the entry opens instead of the Início (#758), a closed list like the
 * task: `plano` is Uso e plano, where the plan is chosen. Only a name, never a path, so the query
 * cannot point anywhere the console did not list; the page itself checks the member's role.
 */
export const consoleDestinations = ["plano"] as const;
export type ConsoleDestination = (typeof consoleDestinations)[number];
export function parseDestination(value: unknown): ConsoleDestination | undefined {
  return consoleDestinations.find((destination) => destination === value);
}

/** What the entry carries from the signup to the organization: a known task or destination. */
export type EntrySearch = { tarefa?: ConsoleTask; destino?: ConsoleDestination };
export function entrySearch(search: { tarefa?: unknown; destino?: unknown }): EntrySearch {
  const destino = parseDestination(search.destino);
  return { ...taskSearch(search.tarefa), ...(destino ? { destino } : {}) };
}

/**
 * `validateSearch` of the addresses the entry crosses on its way to the organization (`/console`,
 * `/app`): only a known `tarefa` and `destino`; anything else in the query (another `redirect`,
 * ids) is dropped.
 */
export const taskOnTheWay = (search: Record<string, unknown>): EntrySearch => entrySearch(search);

type OrganizationParams = { organizationSlug: string };
/**
 * The first address of the organization the entry opened or created: the destination's page, or
 * the Início with the task. The destination wins and the task is dropped, but only for who can
 * use the page: Uso e plano is for who manages the organization (owner, admin), so any other role
 * opens the Início. The page checks the role again on the server.
 */
export function organizationEntry(
  organizationSlug: string,
  entry: EntrySearch,
  manageOrganization: boolean,
):
  | { to: "/app/$organizationSlug/usage"; params: OrganizationParams }
  | { to: "/app/$organizationSlug"; params: OrganizationParams; search: { tarefa?: ConsoleTask } } {
  const params = { organizationSlug };
  if (entry.destino === "plano" && manageOrganization)
    return { to: "/app/$organizationSlug/usage", params };
  return { to: "/app/$organizationSlug", params, search: taskSearch(entry.tarefa) };
}

/**
 * The public entry of a task (landing, guides, e-mails): the signup, which returns through the
 * login redirect (`safeRedirect`) to `/console?tarefa=…`; the console home then opens the
 * organization the server finds with the same task. Never an organization or company id: the
 * organization is authorized by the server when the Início loads. Permanent once public
 * (docs/plataforma/PUBLIC.md).
 */
export function taskEntryHref(task: ConsoleTask) {
  return `/signup?${new URLSearchParams({ redirect: `/console?tarefa=${task}` })}`;
}

/**
 * The public entry of a destination (#758), with the same path as the task's: "Criar conta e
 * escolher o plano" of the pricing section ends the signup in Uso e plano. Permanent once public.
 */
export function destinationEntryHref(destination: ConsoleDestination) {
  return `/signup?${new URLSearchParams({ redirect: `/console?destino=${destination}` })}`;
}

/** The tasks the role works on: a developer reads the fiscal work through integrations. */
export const roleTasks = (role: MembershipRole): readonly ConsoleTask[] =>
  role === "developer" ? ["integrar"] : consoleTasks;
const defaultTask = (role: MembershipRole): ConsoleTask =>
  role === "developer" ? "integrar" : "importar";

export const taskStorageKey = (organizationSlug: string) => `fnfe:console-task:${organizationSlug}`;
export function rememberedTask(organizationSlug: string) {
  try {
    return parseTask(globalThis.localStorage?.getItem(taskStorageKey(organizationSlug)));
  } catch {
    return undefined;
  }
}
export function rememberTask(organizationSlug: string, task: ConsoleTask) {
  try {
    globalThis.localStorage?.setItem(taskStorageKey(organizationSlug), task);
  } catch {
    // Private mode or a full storage: the choice lasts while the page is open.
  }
}

/** `?tarefa=` wins, then this browser's last choice, then the role's default. */
export function chosenTask(
  role: MembershipRole,
  ...candidates: Array<ConsoleTask | undefined>
): ConsoleTask {
  const allowed = roleTasks(role);
  return candidates.find((task) => task && allowed.includes(task)) ?? defaultTask(role);
}

type Summary = FunctionReturnType<typeof api.consoleHome.summary>;
type Params = { organizationSlug: string };
/** A console address, ready for `<Link {...destination}>`. */
export type Destination =
  | { to: "/app/$organizationSlug/onboarding"; params: Params }
  | { to: "/app/$organizationSlug/companies"; params: Params }
  | {
      to: "/app/$organizationSlug/companies/$companyId";
      params: Params & { companyId: string };
      search: { aba: "certificado" | "fiscal" | "captura" };
    }
  | { to: "/app/$organizationSlug/imports"; params: Params; search: { company?: string } }
  | { to: "/app/$organizationSlug/documents"; params: Params; search: { company?: string } }
  | {
      to: "/app/$organizationSlug/issuances";
      params: Params;
      search: { company?: string; view?: "new" };
    }
  | {
      to: "/app/$organizationSlug/developer/$developerSection";
      params: Params & { developerSection: "projects" };
    };
type Step = NonNullable<Summary["tasks"][keyof Summary["tasks"]]>["steps"][number];
export type StepAction = Destination & { label: string };
/** Where a step the member can take now is done; `demo` is the demonstration company. */
export function stepAction(
  org: Organization,
  task: ConsoleTask,
  step: Step,
  demo: string | null,
): StepAction | null {
  const params = { organizationSlug: org.slug };
  const company = (aba: "certificado" | "fiscal" | "captura", label: string): StepAction =>
    step.companyId
      ? {
          to: "/app/$organizationSlug/companies/$companyId",
          params: { ...params, companyId: step.companyId },
          search: { aba },
          label,
        }
      : { to: "/app/$organizationSlug/companies", params, label };
  const integrations = (label: string): StepAction => ({
    to: "/app/$organizationSlug/developer/$developerSection",
    params: { ...params, developerSection: "projects" },
    label,
  });
  const actions: Record<Step["key"], () => StepAction | null> = {
    company: () =>
      task === "importar"
        ? { to: "/app/$organizationSlug/onboarding", params, label: "Abrir os primeiros passos" }
        : { to: "/app/$organizationSlug/companies", params, label: "Cadastrar a empresa" },
    permission: () => null,
    // The demonstration company's example is imported on the import screen, with one click.
    document: () => ({
      to: "/app/$organizationSlug/imports",
      params,
      search: { company: step.companyId ?? undefined },
      label:
        step.companyId && step.companyId === demo ? "Importar o XML de exemplo" : "Importar XML",
    }),
    certificate: () => company("certificado", "Enviar o certificado"),
    profile: () => company("fiscal", "Configurar o perfil"),
    authorize: () => company("captura", "Autorizar a captura"),
    start: () => company("captura", "Iniciar a captura"),
    project: () => integrations("Criar o projeto"),
    key: () => integrations("Criar a chave"),
  };
  return actions[step.key]();
}
