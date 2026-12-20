import type { AnyRoute, AnyRouter } from "@tanstack/react-router";
import type { Destination } from "./organization-navigation";

type ChunkRouter = Pick<AnyRouter, "routesByPath" | "loadRouteChunk">;

/** The route of each destination, once per route; a destination the tree does not know is skipped. */
export function menuPageRoutes(
  router: Pick<ChunkRouter, "routesByPath">,
  destinations: readonly Pick<Destination, "to">[],
) {
  const byPath = router.routesByPath as Record<string, AnyRoute | undefined>;
  const routes = new Set<AnyRoute>();
  for (const { to } of destinations) {
    const route = byPath[to];
    if (route) routes.add(route);
  }
  return [...routes];
}

/**
 * The code of every page in the organization's menu, for the shell to ask while the browser is
 * idle (#605). On a phone there is no hover to start `defaultPreload: "intent"`, so the first tap
 * on each page used to wait for its chunk. Only the route's code: `loadRouteChunk` runs no
 * `loader`, so no query is subscribed ahead (the loaders' head start stays on hover, focus and the
 * navigation itself).
 */
export function menuPageChunks(
  router: ChunkRouter,
  destinations: readonly Pick<Destination, "to">[],
) {
  return menuPageRoutes(router, destinations).map(
    (route) => () => router.loadRouteChunk(route) ?? Promise.resolve(),
  );
}
