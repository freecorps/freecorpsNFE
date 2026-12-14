// Shared by the prerender list (react-router.config.ts, plain Node) and the
// API reference pages (openapi.server.ts): one page per operation of the
// versioned contract, at /docs/api/<operationId in lower case>.
export type Spec = {
  paths: Record<string, Record<string, { operationId: string }>>;
};

export const apiSlug = (operationId: string) => operationId.toLowerCase();

// The page's meta description, for search results and link previews: the
// first sentence of the operation's description in the contract, without the
// Markdown code marks. Every operation describes a different effect, so the
// sentence tells the 61 pages apart; the scope, shared by many, stays on the
// page. An operation without a description falls back to its route.
export function apiDescription(operation: { description?: string }, method: string, path: string) {
  const text = (operation.description ?? "").replaceAll("`", "").trim();
  const sentence = text.match(/^.+?\.(?=\s|$)/)?.[0] ?? text;
  return sentence || `${method.toUpperCase()} ${path}.`;
}

export function apiOperations(spec: Spec) {
  return Object.entries(spec.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, op]) => ({ path, method, operationId: op.operationId })),
  );
}

// Sidebar groups by the first path segment. A segment missing here still
// gets its pages, under its own name, so a new resource never disappears.
const groups: [string, string[]][] = [
  ["Documentos", ["documents", "document-artifacts"]],
  ["Importação", ["imports", "import-upload"]],
  ["Operações", ["operations"]],
  ["Emissão NFS-e", ["issuances"]],
  ["Webhooks", ["webhook-endpoints", "webhook-deliveries"]],
  ["Exportação", ["exports", "export-parts", "export-download"]],
  ["Captura", ["connections"]],
  ["Empresas", ["companies"]],
  ["Consultas", ["registry", "references"]],
  ["Capacidades", ["capabilities"]],
];

export function apiGroup(path: string) {
  const segment = path.split("/")[2] ?? path;
  return groups.find(([, segments]) => segments.includes(segment))?.[0] ?? segment;
}

export const apiGroupOrder = groups.map(([name]) => name);
