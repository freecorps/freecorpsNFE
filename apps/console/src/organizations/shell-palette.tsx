import { useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import { usePaginatedQuery } from "convex/react";
import { membershipRoleLabels } from "@freecorps/contracts/organizations";
import { api } from "../../../../platform/convex/_generated/api";
import { organizationDestinations } from "./organization-navigation";
import { CommandPalette, type Command } from "../ui/command-palette";
import { themeLabels, useTheme } from "../ui/theme";
import type { ShellActions, ShellOrganization } from "./app-shell";
import { themeIcon } from "../ui/theme-icons";
import { leaveForm } from "../lib/leave-guard";

/**
 * Comandos da paleta: os mesmos destinos da lateral, com o atalho de cada um, as ações rápidas,
 * as outras organizações, a lateral, os atalhos e o tema. Montada só com a paleta aberta e durante a
 * saída dela (`onExited`), então a lista de organizações só é pedida quando alguém vai usá-la.
 */
export function ShellPalette({
  open,
  organization,
  invitations,
  actions,
  onClose,
  onExited,
}: {
  open: boolean;
  organization: ShellOrganization | null;
  invitations: boolean;
  actions: ShellActions;
  onClose: () => void;
  onExited: () => void;
}) {
  const navigate = useNavigate();
  const { results } = usePaginatedQuery(
    api.organizations.listMine,
    organization ? { contextKey: organization.contextKey } : "skip",
    { initialNumItems: 20 },
  );
  const commands = useCommands(organization, invitations, actions);
  const switching = useMemo(
    () =>
      organization
        ? results
            .filter((item) => item.slug !== organization.org.slug)
            .map((item): Command => ({
              id: `org:${item.slug}`,
              label: item.name,
              group: "Trocar de organização",
              icon: "layers",
              keywords: `organização trocar ${membershipRoleLabels[item.role]} ${item.slug}`,
              // O endereço separa organizações de mesmo nome (#649).
              hint: `${membershipRoleLabels[item.role]} · endereço ${item.slug}`,
              run: () =>
                leaveForm(() => {
                  organization.onSwitch();
                  void navigate({
                    to: "/app/$organizationSlug",
                    params: { organizationSlug: item.slug },
                  });
                }),
            }))
        : [],
    [organization, results, navigate],
  );
  // As outras organizações entram antes das preferências, depois do que é desta.
  const all = useMemo(() => {
    const at = commands.findIndex((command) => command.group === "Painel");
    return at < 0
      ? [...commands, ...switching]
      : [...commands.slice(0, at), ...switching, ...commands.slice(at)];
  }, [commands, switching]);
  return <CommandPalette open={open} onClose={onClose} onExited={onExited} commands={all} />;
}

/** Comandos da paleta: os mesmos destinos da lateral, as ações rápidas e o tema. */
function useCommands(
  organization: ShellOrganization | null,
  invitations: boolean,
  actions: ShellActions,
): Command[] {
  const navigate = useNavigate();
  const theme = useTheme();
  return useMemo(() => {
    const commands: Command[] = [];
    if (organization) {
      const { org, current } = organization;
      // A closed organization creates nothing (#529): the palette keeps only its navigation.
      if (org.capabilities.operateDocuments && !org.closure)
        commands.push(
          {
            id: "action:issuance",
            label: "Nova emissão NFS-e",
            group: "Ações",
            icon: "plus",
            keywords: "emitir nfse nota serviço",
            run: () =>
              void navigate({
                to: "/app/$organizationSlug/issuances",
                params: { organizationSlug: org.slug },
                search: { view: "new" },
              }),
          },
          {
            id: "action:import",
            label: "Importar XML",
            group: "Ações",
            icon: "upload",
            keywords: "enviar arquivo nfe",
            run: () =>
              void navigate({
                to: "/app/$organizationSlug/imports",
                params: { organizationSlug: org.slug },
              }),
          },
        );
      for (const destination of organizationDestinations(org))
        commands.push({
          id: `go:${destination.key}`,
          label: destination.label,
          group: `Ir para · ${org.name}`,
          icon: destination.icon,
          keywords: destination.keywords,
          hint: destination.current(current) ? "Aberta" : undefined,
          shortcut: ["G", destination.shortcut.toLocaleUpperCase("pt-BR")],
          run: () =>
            void navigate({
              to: destination.to as "/app/$organizationSlug",
              params: destination.params as { organizationSlug: string },
            }),
        });
    }
    commands.push(
      {
        id: "go:organizations",
        label: "Todas as organizações",
        group: "Painel",
        icon: "layers",
        keywords: "trocar organização lista",
        run: () =>
          leaveForm(() => {
            organization?.onSwitch();
            void navigate({ to: "/app" });
          }),
      },
      ...(invitations
        ? [
            {
              id: "go:invitation",
              label: "Aceitar convite",
              group: "Painel",
              icon: "users",
              keywords: "código entrar organização",
              run: () => void navigate({ to: "/accept-invitation" }),
            } satisfies Command,
          ]
        : []),
      {
        id: "shell:sidebar",
        label: actions.collapsed ? "Expandir menu lateral" : "Recolher menu lateral",
        group: "Preferências",
        icon: "sidebar",
        keywords: "lateral menu barra esconder mostrar ícones",
        shortcut: ["["],
        run: actions.toggleSidebar,
      },
      {
        id: "shell:shortcuts",
        label: "Atalhos de teclado",
        group: "Preferências",
        icon: "keyboard",
        keywords: "teclas ajuda atalho",
        shortcut: ["?"],
        run: actions.openShortcuts,
      },
      ...(["light", "dark", "system"] as const).map((option): Command => ({
        id: `theme:${option}`,
        label: `Tema: ${themeLabels[option]}`,
        group: "Preferências",
        icon: themeIcon[option],
        keywords: "aparência cor modo claro escuro sistema",
        hint: theme.preference === option ? "Atual" : undefined,
        run: () => theme.setPreference(option),
      })),
    );
    return commands;
  }, [organization, invitations, actions, navigate, theme]);
}
