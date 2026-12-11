/**
 * The sections of a project, in the order of its tabs. Without dependencies: the route tree
 * (`routes.tsx`) names the tab from them without downloading the project's screens.
 */
export const projectSections = [
  ["projects", "Empresas e acesso"],
  ["keys", "Chaves de API"],
  ["webhooks", "Webhooks"],
  ["stripe", "Stripe"],
  ["quickstart", "Primeira chamada"],
] as const;
export type ProjectSection = (typeof projectSections)[number][0];
