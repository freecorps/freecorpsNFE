import { lazyRouteComponent } from "@tanstack/react-router";
import { offlineAware } from "./connection";

/**
 * A route's code in its own chunk. Offline, a download that fails stays in the console as the
 * route's error, which retries when the network comes back, instead of the router's reload that
 * would end on the browser's error page (#664).
 */
export const routeComponent: typeof lazyRouteComponent = (importer, exportName) =>
  lazyRouteComponent(offlineAware(importer), exportName);

const failedSections = new Set<() => unknown>();
/**
 * A section of a page in its own chunk (#1022), with the same treatment of a failed download.
 * Render it inside a `Suspense`, or the whole page gives way to the route's pending screen. To
 * download it ahead, call the importer, not `preload`: a failure nobody saw yet must not wait here
 * for the person to open the section.
 */
export const pageSection: typeof lazyRouteComponent = (importer, exportName) => {
  const Section = routeComponent(
    () =>
      importer().catch((error: unknown) => {
        failedSections.add(() => (Section as { preload?: () => unknown }).preload?.());
        throw error;
      }),
    exportName,
  );
  return Section;
};
/** Downloads again the sections that failed: the router only asks again for a route's own code. */
export function retrySections() {
  const again = [...failedSections];
  failedSections.clear();
  for (const ask of again) ask();
}
