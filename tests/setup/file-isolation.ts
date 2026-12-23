import { afterAll, beforeAll, vi } from "vite-plus/test";

/**
 * Nos projetos sem isolamento por arquivo (`shared` em
 * scripts/lib/test-projects.mjs), um worker roda vários arquivos em sequência
 * e mantém os módulos carregados. Este setup devolve ao arquivo seguinte o
 * worker como um worker novo o receberia: `process.env` original, globais de `vi.stubGlobal`
 * desfeitos e spies restaurados. Uma atribuição direta em `globalThis` fica:
 * apagar globais novos quebraria módulos já carregados que definem um global
 * uma vez, ao serem importados. Os hooks de setup rodam por arquivo, e o
 * `afterAll` daqui roda depois dos do próprio arquivo. Os timers ficam com
 * `pending-timers.ts`, que vale também nos projetos isolados.
 */
const state = globalThis as typeof globalThis & {
  __fnfeTestBuildSha?: string | null;
};

let env: NodeJS.ProcessEnv = {};
beforeAll(() => {
  env = { ...process.env };
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  state.__fnfeTestBuildSha = null;
  if (typeof document !== "undefined") {
    document.body.innerHTML = "";
    document.head.innerHTML = "";
  }
  if (typeof localStorage !== "undefined") localStorage.clear();
  if (typeof sessionStorage !== "undefined") sessionStorage.clear();
  // No lugar, sem trocar o objeto que módulos já carregados podem guardar.
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
});
