// Plugin oxlint com as regras do AGENTS.md que viraram verificação mecânica.
// Registrado em `lint.jsPlugins` do vite.config.ts; cada regra tem o seu teste
// ao lado e a sua seção em docs/desenvolvimento/lint.md.
import { definePlugin } from "vite-plus/lint/plugins";
import noBareRejectsThrow from "./rules/no-bare-rejects-throw.mjs";
import noFetchRedirectError from "./rules/no-fetch-redirect-error.mjs";
import noFindByTimeout from "./rules/no-find-by-timeout.mjs";
import noFloatFiscalValues from "./rules/no-float-fiscal-values.mjs";
import noProcessEnv from "./rules/no-process-env.mjs";
import noUnreasonedStateSync from "./rules/no-unreasoned-state-sync.mjs";
import noWallClockInTests from "./rules/no-wall-clock-in-tests.mjs";
import requireAccessHelperInConvexFunctions from "./rules/require-access-helper-in-convex-functions.mjs";
import requireConvexErrorInPublicFunctions from "./rules/require-convex-error-in-public-functions.mjs";
import requireDisposableRender from "./rules/require-disposable-render.mjs";
import requireSuppressionReason from "./rules/require-suppression-reason.mjs";

export default definePlugin({
  meta: { name: "freecorps" },
  rules: {
    "no-bare-rejects-throw": noBareRejectsThrow,
    "no-fetch-redirect-error": noFetchRedirectError,
    "no-find-by-timeout": noFindByTimeout,
    "no-float-fiscal-values": noFloatFiscalValues,
    "no-process-env": noProcessEnv,
    "no-unreasoned-state-sync": noUnreasonedStateSync,
    "require-access-helper-in-convex-functions": requireAccessHelperInConvexFunctions,
    "require-convex-error-in-public-functions": requireConvexErrorInPublicFunctions,
    "no-wall-clock-in-tests": noWallClockInTests,
    "require-disposable-render": requireDisposableRender,
    "require-suppression-reason": requireSuppressionReason,
  },
});
