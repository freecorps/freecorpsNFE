import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { webhookEvents } from "@freecorps/contracts";
import { routes } from "@freecorps/contracts/external";
import { expect, it } from "vite-plus/test";
import { actionTitle } from "./operation-labels";

const convex = join(import.meta.dirname, "../../../../platform/convex");

/** Arquivos de produção do Convex: sem testes, gerados nem provas sintéticas (`testing/`). */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return ["_generated", "testing", "node_modules"].includes(entry.name) ? [] : sources(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

/** Os argumentos de cada chamada a `name(` no código, separados no nível de cima. */
function callArguments(source: string, name: string) {
  const calls: string[][] = [];
  for (const match of source.matchAll(new RegExp(`\\b${name}\\(`, "g"))) {
    const args: string[] = [];
    let depth = 0,
      quote = "",
      start = match.index + match[0].length;
    for (let at = start; at < source.length; at++) {
      const char = source[at]!;
      if (quote) {
        if (char === quote && source[at - 1] !== "\\") quote = "";
      } else if (char === '"' || char === "'" || char === "`") quote = char;
      else if ("([{".includes(char)) depth++;
      else if (depth > 0) {
        if (")]}".includes(char)) depth--;
      } else if (char === "," || char === ")") {
        args.push(source.slice(start, at).trim());
        start = at + 1;
        if (char === ")") break;
      }
    }
    calls.push(args);
  }
  return calls;
}

/**
 * As funções do backend que gravam em `operationalAudit`. As de ação completa recebem o nome por
 * extenso (`action: "export.requested"`, `companyAudit(…, "company.created")`); as de família
 * prefixam o argumento (`captureAudit(ctx, stream, "activated")` vira `capture.activated`).
 */
const fullWriters = ["recordAudit", "integrationAudit", "companyAudit", "audit"];
const familyWriters = [
  { name: "captureAudit", index: 2, family: "capture" },
  { name: "keyAudit", index: 3, family: "capture" },
  { name: "certificateAudit", index: 2, family: "certificate" },
  { name: "auditOperation", index: 2, family: "operation" },
];
function backendActions() {
  const found = new Set<string>();
  for (const file of sources(convex)) {
    const source = readFileSync(file, "utf8");
    for (const name of fullWriters)
      for (const args of callArguments(source, name))
        for (const [, action] of args.join(",").matchAll(/"([a-z_]+(?:\.[a-zA-Z_-]+)+)"/g))
          found.add(action!);
    // Só o literal que é o próprio argumento ou um ramo de `?:`, não o de uma comparação.
    for (const { name, index, family } of familyWriters)
      for (const args of callArguments(source, name))
        for (const [, suffix] of (args[index] ?? "").matchAll(/(?:^|[?:])\s*"([^"]+)"/g))
          found.add(`${family}.${suffix}`);
  }
  return found;
}

/**
 * Sufixos que chegam por constante ou variável (`captureAudit(ctx, stream, SOURCE_RETRY)`,
 * `alert.${state}`, o certificado por tarefa de `certificateUse.ts`), que a leitura acima não
 * resolve. Um sufixo novo entra aqui junto do título.
 */
const composed = [
  "alert.open",
  "alert.recovered",
  "certificate.nfse-transport",
  "certificate.nfse-production",
  "certificate.nfse-probe",
  "certificate.nfse-probe-production",
  "certificate.nfse-adhesion",
  "certificate.nfse-adhesion-production",
  "certificate.transport",
  "certificate.capture-production",
  "webhook.test",
  ...[
    "sync",
    "pause",
    "resume",
    "budget_deferred",
    "fiscal_halt_deferred",
    "terms_deferred",
    "query_deferred",
    "key_query_started",
    "recovery_backoff",
    "source_retry",
    "history_limited",
  ].map((suffix) => `capture.${suffix}`),
];

it("toda ação gravada pelo backend tem título no painel (#648)", () => {
  const found = backendActions();
  // A leitura do backend achou cada forma de gravar; um padrão quebrado não passa vazio.
  for (const action of [
    "export.requested",
    "issuance.fiscal_withdrawn",
    "company.created",
    "member.joined",
    "stripe.secret_set",
    "capture.activated",
    "capture.reconciliation_started",
    "capture.recovery_deferred",
    "certificate.upload",
    "operation.accepted",
    "nfe_issuance.cancelled",
  ])
    expect(found, action).toContain(action);
  expect(found).not.toContain("capture.consNSU");
  const actions = [
    ...found,
    ...composed,
    ...webhookEvents,
    ...Object.keys(routes).map((route) => `http.${route}`),
    "http.unmatched",
  ];
  const untitled = actions.filter((action) => !actionTitle(action));
  expect(untitled, "ação sem título em operation-labels.ts").toEqual([]);
  // O título é uma frase, nunca o código técnico.
  for (const action of actions) expect(actionTitle(action)).not.toMatch(/^[a-z]+\.[a-zA-Z_]/);
});

it("título de código gravado pela operação ou pela atenção da captura", () => {
  expect(actionTitle("operation.TRANSPORT_UNCERTAIN")).toBe(
    "Resultado do envio incerto; será reconciliado",
  );
  expect(actionTitle("operation.CODIGO_NOVO")).toBe("Operação mudou de estado");
  expect(actionTitle("capture.REPEATED_NSU")).toBe("Captura precisa de atenção");
  expect(actionTitle("capture.nova_etapa")).toBeUndefined();
  expect(actionTitle("custom.unknown_action")).toBeUndefined();
});

it("arquivar e reativar a empresa têm título próprio na auditoria (#1040)", () => {
  expect(actionTitle("company.archived")).toBe("Empresa arquivada");
  expect(actionTitle("company.reactivated")).toBe("Empresa reativada");
});
