import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { nfeCodeLabel, nfeCodes } from "./nfe-codes";

const root = join(import.meta.dirname, "../../../..");

/**
 * O que monta, transmite, lê e grava a emissão, o cancelamento e a inutilização: o código que um
 * destes arquivos escreve chega à emissão, à inutilização ou à operação, e a tela o mostra.
 */
const sources = [
  "platform/convex/nfeIssuanceWorker.ts",
  "platform/convex/nfeEventWorker.ts",
  "platform/convex/nfeIssuanceProcessing.ts",
  "platform/convex/nfeEventProcessing.ts",
  "packages/fiscal-nfe/src/issuance.ts",
  ...globSync("packages/fiscal-nfe/src/issuance/*.ts", { cwd: root }),
];

/** Escritos ali, mas nunca gravados: cada um com o motivo. Um código novo ganha texto, não entra aqui. */
const neverShown = new Set([
  // `sefaz.ts` lança e o leitor do mesmo arquivo devolve `NFE_RESPONSE_INVALID` ou outro código.
  "NFE_AUTHORITY_RESPONSE_INVALID",
  // Exceções fora do desfecho da tentativa: a operação se recupera com `EXECUTION_LOST`.
  "NFE_AUTHORITY_REQUEST_INVALID",
  "NFE_ISSUANCE_NOT_DECIDED",
  "NFE_CANCELLATION_NOT_REGISTERED",
  "NFE_VOIDING_NOT_REGISTERED",
]);

it("todo NFE_* que a emissão, o cancelamento e a inutilização gravam tem texto (#1256)", () => {
  const written = new Set(
    sources.flatMap((file) =>
      [...readFileSync(join(root, file), "utf8").matchAll(/["'`](NFE_[A-Z0-9_]+)["'`]/g)].map(
        ([, code]) => code!,
      ),
    ),
  );
  // A leitura achou um código de cada camada; um padrão quebrado não passa vazio.
  for (const code of [
    "NFE_SUBMIT_TIMEOUT",
    "NFE_VOIDING_TIMEOUT",
    "NFE_TRANSPORT_DISABLED",
    "NFE_ISSUE_TOTAL_MISMATCH",
    "NFE_CONSULT_UNCERTAIN",
  ])
    expect(written, code).toContain(code);
  const shown = [...written].filter((code) => !neverShown.has(code));
  expect(
    shown.filter((code) => nfeCodeLabel(code) === code),
    "código sem texto em nfe-codes.ts",
  ).toEqual([]);
  // Nem sobra: texto de código que ninguém mais grava, ou exceção que deixou de existir.
  expect(Object.keys(nfeCodes).filter((code) => !written.has(code))).toEqual([]);
  expect([...neverShown].filter((code) => !written.has(code))).toEqual([]);
});
