// Shared by the prerender list (react-router.config.ts, plain Node) and the
// API reference pages (openapi.server.ts): one page per operation of the
// versioned contract, at /docs/api/<operationId in lower case>.
export type Spec = {
  tags?: { name: string }[];
  paths: Record<string, Record<string, { operationId: string; tags?: string[] }>>;
};

export const apiSlug = (operationId: string) => operationId.toLowerCase();

// The page's meta description, for search results and link previews: the
// first sentence of the operation's description in the contract, without the
// Markdown code marks. Every operation describes a different effect, so the
// sentence tells the 63 pages apart; the scope, shared by many, stays on the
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

// Sidebar of the reference: one separator per tag of the contract, in the
// order of its root `tags`, operations in contract order. contracts:generate
// refuses an operation without a tag; the build stops here too instead of
// hiding a page from the sidebar.
export function apiSidebar(spec: Spec) {
  const order = (spec.tags ?? []).map(({ name }) => name);
  const byTag = new Map<string, string[]>(order.map((name) => [name, []]));
  for (const [path, methods] of Object.entries(spec.paths))
    for (const [method, op] of Object.entries(methods)) {
      const pages = byTag.get(op.tags?.[0] ?? "");
      if (!pages) throw new Error(`Operação sem tag do contrato: ${method.toUpperCase()} ${path}`);
      pages.push(apiSlug(op.operationId));
    }
  return [...byTag].flatMap(([name, pages]) => (pages.length ? [`---${name}---`, ...pages] : []));
}
