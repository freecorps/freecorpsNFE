/**
 * ADR 0014, §4 and §5; terms of use 1.5, section 9; privacy policy 1.2 (#499): from this instant
 * every closure deletes the fiscal documents at the end of its export window, with no D01 guard
 * (`withoutGuard`). The owner's closure, Freecorps' closure and the closure of an organization
 * that only had Sandbox keep their 30 days to export; a closure requested before it stays under
 * D01 until the maintainer runs `legacyClosures:unguard`. Midnight in Brasília, 30 days after the
 * terms entered the console on 09/12/2026. Kept free of server imports: the console reads it to
 * say what its closure deletes.
 */
export const UNGUARDED_CLOSURE_FROM = Date.parse("2027-01-08T00:00:00-03:00");
