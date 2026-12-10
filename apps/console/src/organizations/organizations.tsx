import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../platform/convex/_generated/api";
export type Organization = NonNullable<FunctionReturnType<typeof api.organizations.context>>;
/**
 * HTML `pattern` of the organization address, mirroring the server rule. Browsers compile it
 * with the `v` flag, where a literal hyphen inside a class must be escaped.
 */
export const organizationSlugPattern = "[a-z0-9][a-z0-9\\-]{1,46}[a-z0-9]";
/** Address suggested from the name: lowercase, no accents, words joined by hyphens. */
export function suggestSlug(name: string) {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}
