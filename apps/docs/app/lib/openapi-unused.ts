// Stand-in for modules fumadocs-openapi imports at the top of its files but
// the API reference pages never run (vite.config.ts, `openapiSubstitutes`):
// the remark pipeline (descriptions go through description-markdown.tsx), the
// playground (disabled), the callbacks dialog (the contract has none) and the
// switch of the library's example column (api-page.tsx has its own). Kept out,
// they are about 45 KB compressed of the browser bundle. The prerender of all
// pages goes through these stubs too, so a page that starts to use one fails
// the build with the name of what it called.
function unavailable(name: string) {
  return () => {
    throw new Error(`${name} fora do bundle da referência da API (app/lib/openapi-unused.ts)`);
  };
}

const members = (name: string) =>
  new Proxy({}, { get: (_, member) => unavailable(`${name}.${String(member)}`) });

export default unavailable("Módulo da referência da API");
export const remark = unavailable("remark");
export const remarkGfm = unavailable("remark-gfm");
export const toJsx = unavailable("hast-to-jsx");
export const Dialog = members("Dialog");
export const Switch = members("Switch");
