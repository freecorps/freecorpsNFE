import { Suspense, lazy, useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { api } from "../../../../platform/convex/_generated/api";
import { Icon, type IconName } from "../ui/icons";
import { Menu, MenuHeader, MenuItem, MenuSeparator } from "../ui/menu";
import type { Organization } from "./organizations";
import { clock, pendingTarget, type Pending } from "./pending-items";

const loadBellItems = () => import("./bell-items");
const BellItems = lazy(loadBellItems);

type NewAction = { key: string; label: string; icon: IconName; run: () => void };

/**
 * O que se cria de qualquer tela, pelo papel: emitir, importar, consultar o DANFE e convidar.
 * Esconder a ação é só orientação; cada tela e o servidor conferem o papel de novo. Com uma ação
 * só, o botão não aparece: o item da lateral já leva a ela.
 */
export function useNewActions(org: Organization): NewAction[] {
  const navigate = useNavigate();
  const params = { organizationSlug: org.slug };
  const actions: NewAction[] = [];
  if (org.capabilities.operateDocuments)
    actions.push(
      {
        key: "issuance",
        label: "Emitir NFS-e",
        icon: "receipt",
        run: () =>
          void navigate({
            to: "/app/$organizationSlug/issuances",
            params,
            search: { view: "new" },
          }),
      },
      {
        key: "import",
        label: "Importar XML",
        icon: "upload",
        run: () => void navigate({ to: "/app/$organizationSlug/imports", params }),
      },
    );
  actions.push({
    key: "danfe",
    label: "Consultar DANFE",
    icon: "search",
    run: () => void navigate({ to: "/app/$organizationSlug/imports/danfe", params }),
  });
  if (org.capabilities.manageMembers)
    actions.push({
      key: "invite",
      label: "Convidar pessoa",
      icon: "users",
      run: () =>
        void navigate({
          to: "/app/$organizationSlug/settings/$section",
          params: { ...params, section: "members" },
        }),
    });
  return actions;
}

function NewMenu({ org }: { org: Organization }) {
  const actions = useNewActions(org);
  if (actions.length < 2) return null;
  return (
    <Menu
      triggerClassName="app-new"
      trigger={
        <>
          <Icon name="plus" />
          <span className="app-nav__text">Novo</span>
          <Icon name="chevronDown" className="app-new__chevron" />
        </>
      }
    >
      {actions.map((action) => (
        <MenuItem key={action.key} icon={action.icon} onSelect={action.run}>
          {action.label}
        </MenuItem>
      ))}
    </Menu>
  );
}

const urgent = (item: Pending) =>
  item.kind.startsWith("certificate") || item.kind.startsWith("capture");
const countLabel = (count: number) =>
  count === 0 ? "nada pede ação" : count === 1 ? "1 pendência" : `${count} pendências`;

/**
 * O sino, no topo da lateral ao lado da organização: as pendências da organização (`consoleHome.alerts`), as mesmas do Início, em
 * qualquer tela. O número diz quantas pedem ação; abrir lista as mais urgentes e leva direto a
 * cada uma. A consulta não lê documentos, então nota nova não a refaz. Some para quem não lê o
 * trabalho fiscal no console (o developer acompanha pelas integrações).
 */
export function AlertsBell({ org, contextKey }: { org: Organization; contextKey: string }) {
  const navigate = useNavigate();
  // The shell stays mounted for hours: the clock (rounded to the hour) moves on, so a
  // certificate that expired or a month that turned shows here as on the Início.
  const [{ monthStart, asOf }, setNow] = useState(clock);
  useEffect(() => {
    const id = setInterval(() => {
      const next = clock();
      setNow((prev) =>
        prev.asOf === next.asOf && prev.monthStart === next.monthStart ? prev : next,
      );
    }, 60_000);
    return () => clearInterval(id);
  }, []);
  const alerts = useQuery(api.consoleHome.alerts, {
    organizationId: org.id,
    monthStart,
    asOf,
    contextKey,
  });
  const total = alerts?.total ?? 0;
  const more = alerts ? total - alerts.pending.length : 0;
  const shown = total > 9 ? "9+" : String(total);
  const hot = !!alerts?.pending.some(urgent);
  // With something to show, the item texts load ahead, so the open bell lists them at once.
  useEffect(() => {
    if (total > 0) void loadBellItems();
  }, [total]);
  return (
    <Menu
      placement="bottom-end"
      triggerClassName="app-bell"
      triggerLabel={
        alerts ? `Alertas: ${countLabel(total)}${alerts.partial ? " ou mais" : ""}` : "Alertas"
      }
      trigger={
        <>
          <Icon name="bell" />
          <span className="app-nav__text">Alertas</span>
          {total > 0 && (
            <span className="app-bell__count" data-urgent={hot || undefined} aria-hidden="true">
              {shown}
            </span>
          )}
        </>
      }
      header={
        <MenuHeader>
          <strong>Alertas</strong>
          <span>
            {!alerts
              ? "Conferindo…"
              : total === 0
                ? "Nada pede ação agora."
                : more > 0
                  ? `${countLabel(total)}${alerts.partial ? " ou mais" : ""}; aqui as ${alerts.pending.length} mais urgentes.`
                  : `${countLabel(total)}${alerts.partial ? " ou mais" : ""}, as urgentes primeiro.`}
          </span>
        </MenuHeader>
      }
    >
      {!!alerts?.pending.length && (
        <Suspense fallback={null}>
          <BellItems
            pending={alerts.pending}
            onPick={(item) => void navigate(pendingTarget(org, item))}
          />
        </Suspense>
      )}
      {!!alerts?.pending.length && <MenuSeparator />}
      <MenuItem
        icon="home"
        onSelect={() =>
          void navigate({ to: "/app/$organizationSlug", params: { organizationSlug: org.slug } })
        }
      >
        Abrir o Início
      </MenuItem>
    </Menu>
  );
}

/** Abaixo da busca: criar algo novo, pelo papel. */
export function SidebarTools({ org }: { org: Organization }) {
  return (
    <div className="app-tools">
      <NewMenu org={org} />
    </div>
  );
}
