import { vi } from "vite-plus/test";

/**
 * Permite que cada teste de `platform` e `benchmark` defina `buildSha` por
 * `stubBuildSha` (`tests/helpers/platform.ts`) sem chamar `vi.mock("./buildInfo")`
 * no topo do arquivo, mantendo o arquivo nos workers compartilhados. Por padrão
 * devolve `null`, o mesmo valor de `platform/convex/buildInfo.ts`.
 */
vi.mock("../../platform/convex/buildInfo", () => ({
  get buildSha() {
    return (
      (globalThis as typeof globalThis & { __fnfeTestBuildSha?: string | null })
        .__fnfeTestBuildSha ?? null
    );
  },
}));
