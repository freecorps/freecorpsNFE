import { Link } from "@tanstack/react-router";
import type { Organization } from "./organizations";
import { Icon, type IconName } from "../ui/icons";

/** A tela aberta: a vista da organização ou `settings:<seção>`. */
export type CurrentView = string;
export type Destination = {
  key: string;
  label: string;
  icon: IconName;
  group: "Consultas" | "Organização" | null;
  to: string;
  params: Record<string, string>;
  /** Tecla depois de `G` que abre o destino ("G D" leva a Documentos). */
  shortcut: string;
  /** Termos extras para a busca da paleta. */
  keywords?: string;
  current: (view: CurrentView) => boolean;
};

/**
 * Destinos da organização, por papel, na ordem do uso diário:
 *
 * 1. O trabalho, sem rótulo: Início (as pendências), Documentos (onde tudo chega: importação,
 *    captura e emissão), Importar XML, Emissões NFS-e e Empresas (certificado e captura, que
 *    param o trabalho quando vencem).
 * 2. Consultas, para qualquer membro: o DANFE e as tabelas de municípios e NCM. Nenhuma lê dado
 *    fiscal da organização (#296).
 * 3. Organização, o que se ajusta de vez em quando: integrações, membros, uso, exportação
 *    completa, suporte e configurações.
 *
 * Só aparece o que o papel usa; o servidor continua negando o resto (esconder o item é
 * orientação, não proteção). O developer trabalha pelas integrações e não lê documentos,
 * importações, emissões ou exportações no console (ADR 0005), então para ele Integrações sobe
 * para o trabalho. Importar exige um papel que opera documentos. Exportações ficam para quem lê
 * documentos: quem lê uma nota pode exportá-la. A lateral e a paleta usam esta mesma lista.
 */
export function organizationDestinations(org: Organization): Destination[] {
  const params = { organizationSlug: org.slug };
  const { capabilities } = org;
  const is =
    (...views: string[]) =>
    (view: CurrentView) =>
      views.includes(view);
  const work: Destination[] = [
    {
      key: "overview",
      shortcut: "i",
      label: "Início",
      icon: "home",
      group: null,
      to: "/app/$organizationSlug",
      params,
      keywords: "resumo pendências prontidão",
      // Os primeiros passos moram dentro do Início.
      current: is("overview", "onboarding"),
    },
  ];
  if (capabilities.readDocuments) {
    work.push({
      key: "documents",
      shortcut: "d",
      label: "Documentos",
      icon: "document",
      group: null,
      to: "/app/$organizationSlug/documents",
      params,
      keywords: "notas nfe nf-e nfs-e xml recebidas capturadas",
      current: is("documents"),
    });
    if (capabilities.operateDocuments)
      work.push({
        key: "imports",
        shortcut: "x",
        label: "Importar XML",
        icon: "upload",
        group: null,
        to: "/app/$organizationSlug/imports",
        params,
        keywords: "enviar arquivos lote importações",
        current: is("imports"),
      });
    work.push({
      key: "issuances",
      shortcut: "e",
      label: "Emissões NFS-e",
      icon: "receipt",
      group: null,
      to: "/app/$organizationSlug/issuances",
      params,
      keywords: "nfse emitir notas serviço dps",
      current: is("issuances"),
    });
    work.push({
      key: "nfe-issuances",
      shortcut: "n",
      label: "Emissões NF-e",
      icon: "receipt",
      group: null,
      to: "/app/$organizationSlug/nfe-issuances",
      params,
      keywords: "nfe nf-e modelo 55 emitir sandbox produto mercadoria",
      current: is("nfe-issuances"),
    });
  }
  work.push({
    key: "companies",
    shortcut: "c",
    label: "Empresas",
    icon: "building",
    group: null,
    to: "/app/$organizationSlug/companies",
    params,
    keywords: "cnpj certificado a1 captura perfil",
    current: is("companies"),
  });
  const integrations: Destination | null = capabilities.manageIntegrations
    ? {
        key: "developer",
        shortcut: "k",
        label: "Projetos",
        icon: "code",
        group: capabilities.readDocuments ? "Organização" : null,
        to: "/app/$organizationSlug/developer/$developerSection",
        params: { ...params, developerSection: "projects" },
        keywords: "api projetos chaves webhooks stripe desenvolvedor",
        current: is("developer"),
      }
    : null;
  if (integrations && !integrations.group) work.push(integrations);

  const lookups: Destination[] = [
    {
      key: "danfe",
      shortcut: "f",
      label: "Consultar DANFE",
      icon: "search",
      group: "Consultas",
      to: "/app/$organizationSlug/imports/danfe",
      params,
      keywords: "chave de acesso portal nf-e código de barras foto",
      current: is("danfe"),
    },
    {
      key: "references",
      shortcut: "r",
      label: "Tabelas de referência",
      icon: "book",
      group: "Consultas",
      to: "/app/$organizationSlug/references",
      params,
      keywords: "ibge municípios ncm cfop tabelas referências códigos",
      current: is("references"),
    },
  ];

  const organization: Destination[] = [];
  if (integrations?.group) organization.push(integrations);
  if (capabilities.manageMembers)
    organization.push({
      key: "members",
      shortcut: "m",
      label: "Membros",
      icon: "users",
      group: "Organização",
      to: "/app/$organizationSlug/settings/$section",
      params: { ...params, section: "members" },
      keywords: "convites convidar pessoas papéis equipe",
      current: is("settings:members"),
    });
  if (capabilities.manageOrganization)
    organization.push({
      key: "usage",
      shortcut: "u",
      label: "Uso e plano",
      icon: "gauge",
      group: "Organização",
      to: "/app/$organizationSlug/usage",
      params,
      keywords: "consumo cota limites plano assinatura cobrança",
      current: is("usage"),
    });
  if (capabilities.readDocuments)
    organization.push({
      key: "exports",
      shortcut: "b",
      label: "Exportações",
      icon: "download",
      group: "Organização",
      to: "/app/$organizationSlug/exports",
      params,
      keywords: "baixar pacote backup todos os documentos",
      current: is("exports"),
    });
  if (capabilities.manageOrganization)
    organization.push(
      {
        key: "operations",
        shortcut: "s",
        label: "Operação e suporte",
        icon: "lifebuoy",
        group: "Organização",
        to: "/app/$organizationSlug/operations",
        params,
        keywords: "auditoria referência monitor alertas ocorrência",
        current: is("operations"),
      },
      {
        key: "settings",
        shortcut: "o",
        label: "Configurações",
        icon: "settings",
        group: "Organização",
        to: "/app/$organizationSlug/settings/$section",
        params: { ...params, section: "organization" },
        keywords: "nome encerrar organização",
        current: is("settings:organization"),
      },
    );
  return [...work, ...lookups, ...organization];
}

/**
 * O atalho do item, que aparece ao passar o mouse ou focar. Decorativo: o leitor de tela já
 * ouve o nome do destino, e a lista completa dos atalhos está no diálogo do `?`.
 */
export function ShortcutHint({ keys }: { keys: string[] }) {
  return (
    <span className="app-nav__keys" aria-hidden="true">
      {keys.map((key) => (
        <kbd key={key} className="ui-kbd">
          {key.toLocaleUpperCase("pt-BR")}
        </kbd>
      ))}
    </span>
  );
}

/** Lateral da organização: o trabalho do dia, sem rótulo, e os grupos Consultas e Organização. */
export function OrganizationNavigation({
  org,
  current,
  onNavigate,
}: {
  org: Organization;
  current: CurrentView;
  onNavigate?: () => void;
}) {
  const destinations = organizationDestinations(org);
  const groups = new Map<Destination["group"], Destination[]>();
  for (const destination of destinations)
    groups.set(destination.group, [...(groups.get(destination.group) ?? []), destination]);
  return (
    <nav className="app-nav" aria-label="Navegação da organização">
      {[...groups.entries()].map(([group, items]) => (
        <div className="app-nav__group" key={group ?? "start"}>
          {group && <p className="app-nav__label">{group}</p>}
          {items.map((item) => (
            <Link
              key={item.key}
              // Destinos montados acima a partir das rotas declaradas em routes.tsx.
              to={item.to as "/app/$organizationSlug"}
              params={item.params as { organizationSlug: string }}
              className="app-nav__item"
              // O router marcaria "Início" em toda subpágina; quem decide é `current`.
              activeOptions={{ exact: true, includeSearch: false }}
              aria-current={item.current(current) ? "page" : undefined}
              onClick={onNavigate}
            >
              <Icon name={item.icon} />
              <span className="app-nav__text">{item.label}</span>
              <ShortcutHint keys={["G", item.shortcut]} />
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}
