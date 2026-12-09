import { Migrations } from "@convex-dev/migrations";
import { components } from "./_generated/api";
import schema from "./schema";

/**
 * Data migrations run by `@convex-dev/migrations`: the component records each one's cursor and
 * state, so a run resumes where it stopped and a finished one is skipped. They are internal and run
 * only by hand (docs/operacao/migracoes.md); the schema change that depends on one ships after it
 * finished on every deployment with data, and the migration leaves the code in that same change.
 */
export const migrations = new Migrations(components.migrations, { schema });
