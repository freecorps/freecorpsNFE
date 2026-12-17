import { describe, expect, it } from "vite-plus/test";
import {
  assertMitSources,
  assertSdkDeclarations,
  assertDeclaredMitScope,
} from "../lib/first-party-licenses.mjs";

describe("fronteira MIT do cliente SDK", () => {
  it("recusa cabeçalho próprio MIT que ampliaria a concessão sem atualizar a lista", () => {
    const own =
      "// SPDX-License-Identifier: MIT\n// Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA\n";
    expect(() => assertDeclaredMitScope("packages/fiscal-core/src/index.ts", own)).toThrow(
      "fora da lista",
    );
    expect(() => assertDeclaredMitScope("packages/sdk/src/index.ts", own)).not.toThrow();
    expect(() =>
      assertDeclaredMitScope(
        "third-party.ts",
        "// SPDX-License-Identifier: MIT\n// Copyright Another Author",
      ),
    ).not.toThrow();
  });
  it("aceita cliente e contratos externos sem abrir o motor", () => {
    expect(() =>
      assertMitSources(["packages/sdk/src/index.ts", "packages/contracts/src/external.ts"]),
    ).not.toThrow();
    expect(() =>
      assertSdkDeclarations(["types/sdk/src/index.d.ts", "types/contracts/src/webhooks.d.ts"]),
    ).not.toThrow();
  });
  it("recusa incorporar fonte fora da concessão MIT", () => {
    expect(() => assertMitSources(["packages/fiscal-core/src/index.ts"])).toThrow(
      "fora do escopo MIT",
    );
  });
});
