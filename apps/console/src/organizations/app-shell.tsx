import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Link, useNavigate, useParams, useRouter, useRouterState } from "@tanstack/react-router";
import { usePaginatedQuery, useQuery } from "convex/react";
import { membershipRoleLabels } from "@freecorps/contracts/organizations";
import { api } from "../../../../platform/convex/_generated/api";
import type { Organization } from "./organizations";
import {
  OrganizationEntryProvider,
  pageContextKey,
  useOpenOrganizationEntry,
  useRoutedOrganizationView,
} from "./organization-entry";
import {
  OrganizationNavigation,
  ShortcutHint,
  organizationDestinations,
  type CurrentView,
} from "./organization-navigation";
import type { ShortcutSection } from "./shortcuts-help";
import { AlertsBell, SidebarTools } from "./sidebar-tools";
import { modalOpen, useKeyBindings } from "../ui/shortcuts";
import { Icon } from "../ui/icons";
import { IconButton } from "../ui/button";
import { EnvironmentStamp } from "../lib/environment-stamp";
import { ProductEnvironmentProvider, useProductEnvironment } from "../lib/product-environment";
import { environmentNames, type Deployment, type ProductEnvironment } from "../lib/deployment";
import { Skeleton } from "../ui/layout";
import { QUERY_CACHE_EXPIRATION_MS } from "../lib/convex-query";
import { Menu, MenuGroup, MenuHeader, MenuItem, MenuRadioItem, MenuSeparator } from "../ui/menu";
import { themeLabels, useTheme } from "../ui/theme";
import { focusableIn, holdPopup, lockDocumentScroll, trapTab } from "../ui/focus";
import { HomeLink } from "./home-link";
import { themeIcon } from "../ui/theme-icons";
import { preloadInTurn, preloadWhenIdle } from "../lib/when-idle";
import { leaveForm, samePath } from "../lib/leave-guard";
import { menuPageChunks } from "./menu-preload";

/**
 * A organização aberta no shell: a entrada que o próprio shell abre para o endereço do router
 * (`organization-entry.tsx`) quando o servidor a autorizou. O shell só desenha o seletor, o menu
 * por papel e os atalhos. Navegar entre páginas da mesma organização só troca o item marcado; ao
 * trocar de organização, sair dela ou perder a conexão, volta a `null` no mesmo render em que a
 * página muda, e o menu da organização some junto com o conteúdo.
 */
export type ShellOrganization = {
  org: Organization;
  contextKey: string;
  current: CurrentView;
  /** Chamado antes de trocar de organização: a página desmonta formulários e consultas. */
  onSwitch: () => void;
};

export type ShellAccount = { name: string; role: string };
export type ShellTools = {
  diagnostics: boolean;
  prototype: boolean;
  components: boolean;
};

const initial = (text: string) => (text.trim()[0] ?? "?").toLocaleUpperCase("pt-BR");

/**
 * O caminho do início da seção aberta: trocar de ambiente volta para ele, porque o registro, o
 * filtro ou o formulário aberto pertencem ao ambiente anterior. `settings` e `developer` têm a
 * subseção no caminho; o resto, só a seção. Fora de uma organização, nada muda.
 */
export function sectionRoot(pathname: string): string | null {
  const match = /^\/app\/([^/]+)(?:\/([^/]+)(?:\/([^/]+))?)?/.exec(pathname);
  if (!match) return null;
  const [, slug, section, sub] = match;
  if (!section) return `/app/${slug}`;
  if ((section === "settings" || section === "developer") && sub)
    return `/app/${slug}/${section}/${sub}`;
  return `/app/${slug}/${section}`;
}

/**
 * O único indicador de ambiente do console, fixo na lateral. Com Produção oferecida (ADR 0007),
 * é também o seletor: um botão por ambiente, e o console inteiro passa a mostrar e operar o
 * escolhido. Trocar volta para o início da seção aberta, menos quando o endereço aberto já é do
 * ambiente escolhido (`env=`, no aviso de `OtherEnvironment`): ele fica, com os filtros.
 */
export function EnvironmentBadge({
  label,
  version,
  deployment,
}: {
  label?: string;
  version: string;
  deployment?: Deployment;
}) {
  const { environment, offered, choose } = useProductEnvironment();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const address = useRouterState({
    select: (state) => (state.location.search as { env?: string }).env,
  });
  const release = `Versão ${version.slice(0, 7)}`;
  const selectable = (deployment?.confirmed ?? true) && !!offered && offered.length > 1;
  function select(next: ProductEnvironment, chosen?: () => void) {
    if (next === environment) return;
    const root = address === next ? null : sectionRoot(pathname);
    leaveForm(
      () => {
        choose(next);
        if (root) void navigate({ href: root });
        chosen?.();
      },
      !!root && samePath(root, pathname),
    );
  }
  if (!selectable)
    return (
      <p className="app-env" title={label ? `${label} · ${release}` : release}>
        <EnvironmentStamp label={label} deployment={deployment} chosen={environment} />
      </p>
    );
  // The stamp is the switch: the lit half says where the console is, the line below what it
  // means. Arrows move between the two, like any radio group.
  const index = offered.indexOf(environment);
  return (
    <div
      className="app-env-card"
      data-environment={environment}
      title={label ? `${label} · ${release}` : release}
    >
      <div
        className="app-env-toggle"
        role="radiogroup"
        aria-label="Ambiente do painel"
        style={{ "--env-index": index } as CSSProperties}
        onKeyDown={(event) => {
          const step =
            event.key === "ArrowRight" || event.key === "ArrowDown"
              ? 1
              : event.key === "ArrowLeft" || event.key === "ArrowUp"
                ? -1
                : 0;
          if (!step) return;
          event.preventDefault();
          const next = offered[(index + step + offered.length) % offered.length];
          if (!next) return;
          const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("button");
          select(next, () => buttons[offered.indexOf(next)]?.focus());
        }}
      >
        <span className="app-env-toggle__thumb" aria-hidden="true" />
        {offered.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={environment === option}
            tabIndex={environment === option ? 0 : -1}
            data-environment={option}
            className="app-env-toggle__option"
            onClick={() => select(option)}
          >
            <span className="app-env-toggle__dot" aria-hidden="true" />
            {environmentNames[option]}
          </button>
        ))}
      </div>
      <p className="app-env-card__detail" key={environment} aria-live="polite">
        {environment === "production"
          ? "Notas reais, com validade fiscal"
          : "Emissão sem validade fiscal"}
        {label ? <span className="app-env-card__profile">{label}</span> : null}
      </p>
    </div>
  );
}

/**
 * O ambiente na lateral recolhida: a cor e a sigla de quem está aberto. Trocar de ambiente é
 * decisão que pede a frase do que ele significa, então o toque expande a lateral, onde está o
 * seletor completo. A faixa de Produção no topo continua valendo.
 */
function EnvironmentRail({ onExpand }: { onExpand: () => void }) {
  const { environment } = useProductEnvironment();
  const name = environmentNames[environment];
  return (
    <button
      type="button"
      className="app-env-rail"
      data-environment={environment}
      aria-label={`Ambiente: ${name}. Expandir menu para trocar`}
      title={name}
      onClick={onExpand}
    >
      <span className="app-env-rail__dot" aria-hidden="true" />
      <span aria-hidden="true">{environment === "production" ? "PRD" : "SBX"}</span>
    </button>
  );
}

function AccountMenu({
  account,
  version,
  invitations,
  onSignOut,
  signingOut,
}: {
  account: ShellAccount;
  version: string;
  invitations: boolean;
  onSignOut: () => void;
  signingOut: boolean;
}) {
  const navigate = useNavigate();
  const theme = useTheme();
  return (
    <Menu
      placement="top-start"
      matchWidth
      triggerClassName="app-account"
      trigger={
        <>
          <span className="app-avatar" aria-hidden="true">
            {initial(account.name)}
          </span>
          <span className="app-switcher__text">
            <strong title={account.name}>{account.name}</strong> <span>{account.role}</span>
          </span>{" "}
          <span className="ui-visually-hidden">(menu da conta)</span>
          <Icon name="chevronsUpDown" />
        </>
      }
      header={
        <MenuHeader>
          <strong>{account.name}</strong>
          <span>Versão {version.slice(0, 7)}</span>
        </MenuHeader>
      }
    >
      <MenuGroup label="Tema">
        {(["light", "dark", "system"] as const).map((option) => (
          <MenuRadioItem
            key={option}
            icon={themeIcon[option]}
            checked={theme.preference === option}
            onSelect={() => theme.setPreference(option)}
          >
            {themeLabels[option]}
          </MenuRadioItem>
        ))}
      </MenuGroup>
      <MenuSeparator />
      <MenuItem icon="layers" onSelect={() => void navigate({ to: "/app" })}>
        Todas as organizações
      </MenuItem>
      {invitations && (
        <MenuItem icon="users" onSelect={() => void navigate({ to: "/accept-invitation" })}>
          Aceitar convite
        </MenuItem>
      )}
      <MenuItem icon="settings" onSelect={() => void navigate({ to: "/account" })}>
        Minha conta
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon="logout" onSelect={onSignOut} disabled={signingOut}>
        {signingOut ? "Saindo…" : "Sair"}
      </MenuItem>
    </Menu>
  );
}

/**
 * A lateral enquanto o servidor confere a sessão: a moldura, sem nenhum dado privado. Só aparece
 * quando este navegador guarda uma sessão (`session-hint.ts`); sem ela, a conferência continua
 * em tela cheia.
 */
function PendingNavigation() {
  return (
    <div className="app-nav" aria-hidden="true">
      <div className="app-nav__group">
        {["70%", "55%", "62%", "48%", "66%", "52%"].map((width, index) => (
          <span key={index} className="app-nav__placeholder">
            <Skeleton width={width} />
          </span>
        ))}
      </div>
    </div>
  );
}
function PendingAccount() {
  return (
    <div className="app-account app-account--pending" aria-hidden="true">
      <span className="app-avatar" />
      <Skeleton width="60%" />
    </div>
  );
}

/**
 * How long the switcher keeps its list after the person stops using it: the minute the
 * organization's query cache keeps a page. Closing and reopening within it shows every page
 * already loaded, with no "Carregando…" (#627).
 */
export const SWITCHER_LIST_HOLD_MS = QUERY_CACHE_EXPIRATION_MS;

/**
 * Seletor de organização no topo da lateral ("Equipe Ipê ▾"). A lista só é assinada enquanto a
 * pessoa vai usá-la: o menu aberto, ou o ponteiro ou o foco no botão, que a pedem antes do clique
 * (#567), e por `SWITCHER_LIST_HOLD_MS` depois. Soltar a assinatura descarta as páginas que
 * "Carregar mais" trouxe, então ela fica um pouco além do interesse (#627). O botão mostra a
 * organização atual, que já vem do contexto.
 */
function OrganizationSwitcher({ value }: { value: ShellOrganization }) {
  const { org, contextKey, onSwitch } = value;
  const navigate = useNavigate();
  const [subscribed, setSubscribed] = useState(false);
  const release = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onInterest = useCallback((interested: boolean) => {
    clearTimeout(release.current);
    if (interested) setSubscribed(true);
    else release.current = setTimeout(() => setSubscribed(false), SWITCHER_LIST_HOLD_MS);
  }, []);
  useEffect(() => () => clearTimeout(release.current), []);
  const { results, status, loadMore } = usePaginatedQuery(
    api.organizations.listMine,
    subscribed ? { contextKey } : "skip",
    { initialNumItems: 20 },
  );
  // The current organization comes from the context and stays first, the same item while the
  // list loads: the focus the menu gave it on opening is not lost when the list arrives.
  const others = results.filter((item) => item.slug !== org.slug);
  return (
    <Menu
      matchWidth
      triggerClassName="app-switcher"
      onInterest={onInterest}
      trigger={
        <>
          <span className="app-mark" aria-hidden="true">
            {initial(org.name)}
          </span>
          <span className="app-switcher__text">
            <span className="ui-visually-hidden">Organização atual:</span>{" "}
            <strong title={org.name}>{org.name}</strong>{" "}
            <span>{membershipRoleLabels[org.role]}</span>
          </span>
          <Icon name="chevronsUpDown" />
        </>
      }
    >
      <MenuGroup label="Organizações">
        <MenuRadioItem
          checked
          value={org.slug}
          meta={membershipRoleLabels[org.role]}
          detail={`endereço ${org.slug}`}
          onSelect={() => undefined}
        >
          {org.name}
        </MenuRadioItem>
        {others.map((item) => (
          <MenuRadioItem
            key={item.id}
            checked={false}
            value={item.slug}
            meta={membershipRoleLabels[item.role]}
            detail={`endereço ${item.slug}`}
            onSelect={() =>
              leaveForm(() => {
                onSwitch();
                void navigate({
                  to: "/app/$organizationSlug",
                  params: { organizationSlug: item.slug },
                });
              })
            }
          >
            {item.name}
          </MenuRadioItem>
        ))}
        {status === "LoadingFirstPage" && (
          <MenuItem disabled onSelect={() => undefined}>
            Carregando…
          </MenuItem>
        )}
        {(status === "CanLoadMore" || status === "LoadingMore") && (
          <MenuItem keepOpen disabled={status === "LoadingMore"} onSelect={() => loadMore(20)}>
            {status === "LoadingMore" ? (
              "Carregando…"
            ) : (
              <>
                {"Carregar mais "}
                <span className="ui-visually-hidden">organizações</span>
              </>
            )}
          </MenuItem>
        )}
      </MenuGroup>
      <MenuSeparator />
      <MenuItem
        icon="layers"
        onSelect={() =>
          leaveForm(() => {
            onSwitch();
            void navigate({ to: "/app" });
          })
        }
      >
        Todas as organizações
      </MenuItem>
    </Menu>
  );
}

function Brand() {
  return (
    <HomeLink className="app-brand" aria-label="Freecorps Fiscal, início">
      <span className="app-mark" aria-hidden="true">
        f
      </span>
      <span>
        freecorps <span className="app-brand__product">fiscal</span>
      </span>
    </HomeLink>
  );
}

/** Destinos sem organização: a lista, os convites e as ferramentas da plataforma. */
function GeneralNavigation({
  tools,
  invitations,
  onNavigate,
}: {
  tools: ShellTools;
  invitations: boolean;
  onNavigate: () => void;
}) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const current = (path: string) => (pathname === path ? "page" : undefined);
  return (
    <nav className="app-nav" aria-label="Navegação do painel">
      <div className="app-nav__group">
        <Link
          to="/app"
          activeOptions={{ exact: true }}
          className="app-nav__item"
          aria-current={current("/app")}
          onClick={onNavigate}
        >
          <Icon name="layers" />
          <span className="app-nav__text">Organizações</span>
        </Link>
        {invitations && (
          <Link
            to="/accept-invitation"
            className="app-nav__item"
            aria-current={current("/accept-invitation")}
            onClick={onNavigate}
          >
            <Icon name="users" />
            <span className="app-nav__text">Aceitar convite</span>
          </Link>
        )}
      </div>
      <PlatformTools tools={tools} onNavigate={onNavigate} />
    </nav>
  );
}
function PlatformTools({ tools, onNavigate }: { tools: ShellTools; onNavigate: () => void }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  if (!tools.diagnostics && !tools.prototype && !tools.components) return null;
  return (
    <div className="app-nav__group">
      <p className="app-nav__label">Plataforma</p>
      {tools.diagnostics && (
        <Link
          to="/console/diagnostico"
          className="app-nav__item"
          aria-current={pathname === "/console/diagnostico" ? "page" : undefined}
          onClick={onNavigate}
        >
          <Icon name="gauge" />
          <span className="app-nav__text">Diagnóstico</span>
        </Link>
      )}
      {tools.prototype && (
        <Link
          to="/console/prototipo/$screen"
          params={{ screen: "onboarding" }}
          search={{ role: "owner" }}
          className="app-nav__item"
          aria-current={pathname.startsWith("/console/prototipo") ? "page" : undefined}
          onClick={onNavigate}
        >
          <Icon name="layers" />
          <span className="app-nav__text">Protótipo</span>
        </Link>
      )}
      {tools.components && (
        <Link
          to="/console/componentes"
          className="app-nav__item"
          aria-current={pathname === "/console/componentes" ? "page" : undefined}
          onClick={onNavigate}
        >
          <Icon name="code" />
          <span className="app-nav__text">Componentes</span>
        </Link>
      )}
    </div>
  );
}

export type ShellActions = {
  collapsed: boolean;
  toggleSidebar: () => void;
  openShortcuts: () => void;
};
/**
 * The command palette and the shortcuts help, in their own chunk (#566): asked when the browser is
 * idle after the shell appears, or at the first use, never before the page.
 */
const loadPalette = () => import("./shell-palette");
/**
 * How long the organization's first page has the network to itself before the menu's pages start
 * downloading: on a slow 4G, the Início's code and data arrive within it (#605).
 */
export const menuPreloadDelayMs = 2000;
const ShellPalette = lazy(() => loadPalette().then((m) => ({ default: m.ShellPalette })));
const loadShortcutsHelp = () => import("./shortcuts-help");
const ShortcutsHelp = lazy(() => loadShortcutsHelp().then((m) => ({ default: m.ShortcutsHelp })));

const SIDEBAR_KEY = "freecorps:sidebar";
/** A lateral recolhida (só ícones) é uma preferência deste navegador, lembrada entre visitas. */
function useCollapsedSidebar() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return globalThis.localStorage?.getItem(SIDEBAR_KEY) === "collapsed";
    } catch {
      return false;
    }
  });
  const toggle = useCallback(() => {
    setCollapsed((value) => {
      const next = !value;
      try {
        if (next) globalThis.localStorage?.setItem(SIDEBAR_KEY, "collapsed");
        else globalThis.localStorage?.removeItem(SIDEBAR_KEY);
      } catch {
        // Sem armazenamento: vale até recarregar.
      }
      return next;
    });
  }, []);
  return [collapsed, toggle] as const;
}

const wideScreen = () =>
  typeof window.matchMedia !== "function" || window.matchMedia("(min-width: 961px)").matches;

const sandboxDeployment: Deployment = {
  environment: "sandbox",
  confirmed: true,
};

/**
 * A moldura da casca, marcada com o ambiente escolhido: Produção pinta o filete do modo fiscal, e o
 * Sandbox ganha uma faixa fixa no topo, como o modo de teste de um gateway de pagamento, para
 * ninguém confundir a emissão simulada com a real em nenhuma tela.
 */
function ShellFrame({
  drawer,
  collapsed,
  children,
}: {
  drawer: boolean;
  collapsed: boolean;
  children: ReactNode;
}) {
  const { environment } = useProductEnvironment();
  return (
    <div
      className="app-shell"
      data-drawer={drawer ? "open" : "closed"}
      data-sidebar={collapsed ? "collapsed" : "expanded"}
      data-environment={environment}
    >
      {environment === "sandbox" && <SandboxBanner />}
      {children}
    </div>
  );
}

/** A faixa do Sandbox. Fala da emissão, não das notas: uma NF-e real importada continua valendo (#108). */
function SandboxBanner() {
  return (
    <div className="app-env-banner">
      <span className="app-env-banner__name">Sandbox</span>
      <span className="app-env-banner__message">
        <span className="app-env-banner__long">
          Você está testando no Sandbox. A emissão é simulada e não tem validade fiscal.
        </span>
        <span className="app-env-banner__short">Emissão simulada, sem validade fiscal</span>
      </span>
    </div>
  );
}

const isMac = () =>
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Casca do console autenticado: lateral com seletor de organização, busca (⌘K), navegação por
 * papel, ambiente e conta. Abaixo de 960 px a lateral vira gaveta, com foco preso enquanto
 * aberta; navegar, Esc ou tocar fora fecham. Sem `account`, a sessão ainda está sendo conferida:
 * a lateral mostra só a marca, o ambiente e espaços reservados, e o conteúdo é o aviso de espera.
 * É o mesmo componente da casca pronta, então nada remonta quando o servidor responde.
 */
export function AppShell({
  account,
  tools,
  environment,
  deployment,
  version,
  onSignOut,
  signingOut,
  children,
}: {
  account: ShellAccount | null;
  tools: ShellTools;
  /** Perfil técnico do console (`deploymentLabel`); ausente no perfil `installation`. */
  environment?: string;
  /** Ambiente do deployment, para o selo; sem ele, o sandbox. */
  deployment?: Deployment;
  version: string;
  onSignOut: () => void;
  signingOut: boolean;
  children: ReactNode;
}) {
  const entry = useOpenOrganizationEntry(!!account);
  const view = useRoutedOrganizationView();
  const { section } = useParams({ strict: false });
  const organization: ShellOrganization | null =
    entry?.org && !entry.leaving
      ? {
          org: entry.org,
          contextKey: entry.contextKey,
          current: view === "settings" ? `settings:${section ?? ""}` : view,
          onSwitch: entry.leave,
        }
      : null;
  // A closed organization only serves its context and its export (ORGANIZATIONS.md,
  // "Encerramento"): the shell asks nothing else of it, or its refusal would replace the closure
  // notice with the error page (#524). The environment selector stays while the export lasts,
  // since the export page sends the environment chosen there.
  const closure = organization?.org.closure ?? null;
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  useEffect(() => (palette ? holdPopup(() => setPalette(false)) : undefined), [palette]);
  // A paleta continua montada depois de fechar, até a saída terminar (`onExited`).
  const [paletteMounted, setPaletteMounted] = useState(false);
  if (palette && !paletteMounted) setPaletteMounted(true);
  const paletteExited = useCallback(() => setPaletteMounted(false), []);
  // The palette and the help arrive while the browser is idle, so the first "/" or "?" opens them
  // at once.
  useEffect(() => preloadWhenIdle(loadPalette, loadShortcutsHelp), []);
  const navigate = useNavigate();
  const sidebar = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  // Invitations only reach people by e-mail (#538): without account e-mail the panel creates
  // none, so "Aceitar convite" leaves the menus. Only an explicit `false` hides it; the route
  // stays reachable for links already sent. Asked only with the account, never during the wait.
  const capabilities = useQuery(api.account.capabilities, account ? {} : "skip");
  const invitations = capabilities?.invitationEmail !== false;
  const [collapsed, toggleCollapsed] = useCollapsedSidebar();
  const [help, setHelp] = useState(false);
  const toggleSidebar = useCallback(() => {
    // Abaixo de 960 px a lateral é gaveta: o mesmo gesto a abre.
    if (wideScreen()) toggleCollapsed();
    else setDrawer((open) => !open);
  }, [toggleCollapsed]);
  const openShortcuts = useCallback(() => setHelp(true), []);
  const actions = useMemo(
    () => ({ collapsed, toggleSidebar, openShortcuts }),
    [collapsed, toggleSidebar, openShortcuts],
  );
  const destinationOrg = organization?.org;
  const destinations = useMemo(
    () => (destinationOrg ? organizationDestinations(destinationOrg) : []),
    [destinationOrg],
  );
  // The menu's pages download while the browser is idle, one at a time and in the menu's order,
  // so the first tap on each opens it without its chunk on the way (#605). They start after the
  // page on screen had its time to arrive, and only their code: their queries wait for the
  // navigation.
  const router = useRouter();
  useEffect(
    () =>
      destinations.length
        ? preloadInTurn(menuPageChunks(router, destinations), menuPreloadDelayMs)
        : undefined,
    [router, destinations],
  );
  useKeyBindings(
    {
      single: {
        "?": openShortcuts,
        "[": toggleSidebar,
        "/": () => setPalette(true),
      },
      go: Object.fromEntries(
        destinations.map((destination) => [
          destination.shortcut,
          () =>
            void navigate({
              to: destination.to as "/app/$organizationSlug",
              params: destination.params as { organizationSlug: string },
            }),
        ]),
      ),
    },
    !!account,
  );
  const shortcutSections = useMemo<ShortcutSection[]>(
    () => [
      {
        title: "Geral",
        rows: [
          { keys: [isMac() ? "⌘" : "Ctrl", "K"], label: "Buscar ou ir para", or: "/" },
          { keys: ["["], label: "Recolher ou expandir o menu lateral" },
          { keys: ["?"], label: "Mostrar estes atalhos" },
        ],
      },
      ...(destinations.length
        ? [
            {
              title: "Ir para",
              rows: destinations.map((destination) => ({
                keys: ["G", destination.shortcut.toLocaleUpperCase("pt-BR")],
                label: destination.label,
                sequence: true,
              })),
            },
          ]
        : []),
    ],
    [destinations],
  );
  // The menu button sits in the topbar, which is `inert` while the drawer is open: give the
  // focus back only after the drawer has closed.
  const returnFocus = useRef(false);
  const closeDrawer = useCallback((focusMenuButton = false) => {
    returnFocus.current = focusMenuButton;
    setDrawer(false);
  }, []);
  useEffect(() => {
    if (drawer || !returnFocus.current) return;
    returnFocus.current = false;
    menuButton.current?.focus();
  }, [drawer]);

  // A gaveta fecha ao navegar, no mesmo render que troca a página, e quando a tela volta a ser
  // larga.
  const [drawerPath, setDrawerPath] = useState(pathname);
  if (drawerPath !== pathname) {
    setDrawerPath(pathname);
    setDrawer(false);
  }
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const wide = window.matchMedia("(min-width: 961px)");
    const onChange = () => wide.matches && setDrawer(false);
    wide.addEventListener?.("change", onChange);
    return () => wide.removeEventListener?.("change", onChange);
  }, []);
  // Aberta, a gaveta recebe o foco e trava a rolagem da página atrás dela.
  useEffect(() => {
    if (!drawer) return;
    focusableIn(sidebar.current)[0]?.focus();
    return lockDocumentScroll();
  }, [drawer]);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k" &&
        !event.isComposing
      ) {
        event.preventDefault();
        // Over another layer, a command would leave the question it asks without an answer.
        if (palette || !modalOpen()) setPalette(!palette);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [palette]);

  const shortcut = isMac() ? "⌘K" : "Ctrl K";
  const title = organization?.org.name ?? "Freecorps Fiscal";
  return (
    <OrganizationEntryProvider value={entry}>
      <ProductEnvironmentProvider
        organizationId={organization?.org.id}
        deployment={deployment ?? sandboxDeployment}
        enabled={!!account && (!closure || closure.state === "closing")}
      >
        <ShellFrame drawer={drawer} collapsed={collapsed}>
          <header className="app-topbar" inert={drawer || undefined}>
            <IconButton
              ref={menuButton}
              icon="menu"
              label="Abrir menu"
              aria-expanded={drawer}
              aria-controls="app-sidebar"
              onClick={() => setDrawer(true)}
            />
            <span className="app-topbar__title">{title}</span>
            <IconButton
              icon="search"
              label={`Buscar ou ir para (${shortcut})`}
              onClick={() => setPalette(true)}
            />
          </header>
          <div className="app-scrim" aria-hidden="true" onClick={() => closeDrawer(true)} />
          <aside
            ref={sidebar}
            id="app-sidebar"
            className="app-sidebar"
            aria-label="Menu do painel"
            onKeyDown={(event) => {
              if (!drawer) return;
              if (event.key === "Escape") {
                event.stopPropagation();
                closeDrawer(true);
              } else trapTab(event, sidebar.current);
            }}
          >
            <div className="app-head">
              {organization ? <OrganizationSwitcher value={organization} /> : <Brand />}
              {account && !closure && organization?.org.capabilities.readDocuments && (
                <AlertsBell
                  org={organization.org}
                  contextKey={pageContextKey(organization.contextKey, organization.org)}
                />
              )}
            </div>
            <button type="button" className="app-search" onClick={() => setPalette(true)}>
              <Icon name="search" />
              <span className="app-nav__text">Buscar ou ir para…</span>
              <kbd className="ui-kbd" aria-hidden="true">
                {shortcut}
              </kbd>
              <span className="ui-visually-hidden"> ({shortcut})</span>
            </button>
            {account && organization && !closure && <SidebarTools org={organization.org} />}
            <div className="app-sidebar__scroll">
              {!account ? (
                <PendingNavigation />
              ) : organization ? (
                <>
                  <OrganizationNavigation
                    org={organization.org}
                    current={organization.current}
                    onNavigate={() => setDrawer(false)}
                  />
                  {(tools.diagnostics || tools.prototype || tools.components) && (
                    <nav className="app-nav" aria-label="Ferramentas da plataforma">
                      <PlatformTools tools={tools} onNavigate={() => setDrawer(false)} />
                    </nav>
                  )}
                </>
              ) : (
                <GeneralNavigation
                  tools={tools}
                  invitations={invitations}
                  onNavigate={() => setDrawer(false)}
                />
              )}
            </div>
            <div className="app-sidebar__footer">
              <button type="button" className="app-collapse" onClick={toggleCollapsed}>
                <Icon name="sidebar" />
                <span className="app-nav__text">
                  {collapsed ? "Expandir menu" : "Recolher menu"}
                </span>
                <ShortcutHint keys={["["]} />
              </button>
              <EnvironmentRail onExpand={toggleCollapsed} />
              <EnvironmentBadge label={environment} version={version} deployment={deployment} />
              {account ? (
                <AccountMenu
                  account={account}
                  version={version}
                  invitations={invitations}
                  onSignOut={onSignOut}
                  signingOut={signingOut}
                />
              ) : (
                <PendingAccount />
              )}
            </div>
          </aside>
          <main className="app-main" id="main" tabIndex={-1} inert={drawer || undefined}>
            <div className="app-main__inner">{children}</div>
          </main>
        </ShellFrame>
      </ProductEnvironmentProvider>
      {/* One boundary each: the help arriving never hides an open palette, nor the reverse. */}
      <Suspense fallback={null}>
        {paletteMounted && (
          <ShellPalette
            open={palette}
            organization={organization}
            invitations={invitations}
            actions={actions}
            onClose={() => setPalette(false)}
            onExited={paletteExited}
          />
        )}
      </Suspense>
      <Suspense fallback={null}>
        {help && <ShortcutsHelp open onClose={() => setHelp(false)} sections={shortcutSections} />}
      </Suspense>
    </OrganizationEntryProvider>
  );
}
