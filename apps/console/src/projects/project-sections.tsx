import { Link } from "@tanstack/react-router";
import type { Organization } from "../organizations/organizations";
import { Callout } from "../ui/layout";
import type { ProjectSection } from "./project-section-names";

/** Failure of an action, announced next to the form that caused it. */
export function Feedback({ error }: { error: string }) {
  return error ? (
    <Callout tone="danger" role="alert">
      {error}
    </Callout>
  ) : null;
}
export { projectSections, type ProjectSection } from "./project-section-names";
/** Link to another section of the same project, used by the in-page orientations. */
export function SectionLink({
  org,
  projectId,
  section,
  children,
}: {
  org: Organization;
  projectId: string;
  section: ProjectSection;
  children: string;
}) {
  return (
    <Link
      className="ui-link"
      to="/app/$organizationSlug/developer/$developerSection/$projectId"
      params={{ organizationSlug: org.slug, developerSection: section, projectId }}
    >
      {children}
    </Link>
  );
}
