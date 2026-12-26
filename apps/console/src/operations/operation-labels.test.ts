import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webhookEvents } from "@freecorps/contracts";
import { routes } from "@freecorps/contracts/external";
import { expect, it } from "vite-plus/test";
import { convexSources, recordedAudit } from "../../test/recorded-audit";
import { actionTitle, auditCodeLabel } from "./operation-labels";

const convex = join(import.meta.dirname, "../../../../platform/convex");

/** A leitura compila `platform/convex` com o TypeScript, segundos que a máquina cheia multiplica. */
const COMPILE_MS = 60_000;
const backend = lazy(() => recordedAudit(convexSources(convex)));
function lazy<T>(read: () => T) {
  let value: T | undefined;
  return () => (value ??= read());
}

/** As ações gravadas; a que só a execução conhece fica em `dynamic`. */
function actionsOf(audit: ReturnType<typeof recordedAudit>) {
  const actions = audit.flatMap((entry) => entry.actions);
  return {
    known: [...new Set(actions.filter((item) => !item.dynamic).map(({ value }) => value))],
    // O código de uma pausa (`operation.<código>`) tem título de reserva, e as rotas da REST se
    // conferem pelo contrato. Outra ação que só a execução conhece não teria como ser conferida.
    unreadable: actions
      .filter((item) => item.dynamic)
      .filter(({ value, dynamic }) =>
        value === "http.*"
          ? false
          : !(dynamic!.isCode && /^(operation|capture)\.[A-Z0-9_]*\*$/.test(value)),
      )
      .map(({ value, dynamic, at }) => `${value} (${dynamic!.text}) em ${at}`),
  };
}

it(
  "toda ação gravada pelo backend tem título no painel (#648)",
  () => {
    const { known, unreadable } = actionsOf(backend());
    expect(unreadable, "ação que a leitura não resolve").toEqual([]);
    // A leitura achou cada forma de gravar; um padrão quebrado não passa vazio.
    for (const action of [
      "export.requested",
      "issuance.fiscal_withdrawn",
      "company.created",
      "member.joined",
      "stripe.secret_set",
      "alert.recovered",
      "webhook.test",
      "capture.reconciliation_started",
      "capture.source_retry",
      "capture.terms_deferred",
      "certificate.nfse-adhesion-production",
      "certificate.nfse-capture-production",
      "certificate.manifest-production",
      "certificate.nfe-transport",
      "operation.accepted",
      "operation.CAPTURE_RELEASE_WITHDRAWN",
    ])
      expect(known, action).toContain(action);
    const actions = [
      ...known,
      ...webhookEvents,
      ...Object.keys(routes).map((route) => `http.${route}`),
      "http.unmatched",
    ];
    const untitled = actions.filter((action) => !actionTitle(action));
    expect(untitled, "ação sem título em operation-labels.ts").toEqual([]);
    // O título é uma frase, nunca o código técnico.
    for (const action of actions) expect(actionTitle(action)).not.toMatch(/^[a-z]+\.[a-zA-Z_]/);
  },
  COMPILE_MS,
);

it("a trilha só se grava por recordAudit, que a leitura segue", () => {
  const writers = convexSources(convex).filter((file) =>
    /\.insert\(\s*"operationalAudit"/.test(readFileSync(file, "utf8")),
  );
  expect(writers).toEqual([join(convex, "lib/operationalAudit.ts")]);
});

it(
  "todo código que o backend grava por constante tem texto no painel (#1245)",
  () => {
    const codes = new Map<string, string>();
    for (const { actions, codes: written } of backend())
      for (const { value: action } of actions) {
        // O passo da operação e a atenção da captura levam o código no próprio nome.
        const step = /^(?:operation|capture)\.([A-Z0-9_]+)$/.exec(action)?.[1];
        const own = written.filter((item) => !item.dynamic).map(({ value }) => value);
        for (const code of step ? [step, ...own] : own) codes.set(`${action} ${code}`, code);
      }
    for (const pair of [
      "operation.CAPTURE_RELEASE_WITHDRAWN CAPTURE_RELEASE_WITHDRAWN",
      "certificate.nfse-capture-production authorized",
      "alert.open cursor",
    ])
      expect([...codes.keys()], pair).toContain(pair);
    const raw = [...codes].filter(
      ([pair, code]) => auditCodeLabel(pair.slice(0, pair.indexOf(" ")), code) === code,
    );
    expect([...new Set(raw.map(([, code]) => code))], "código sem texto no painel").toEqual([]);
  },
  COMPILE_MS,
);

it("a leitura acha a ação que chega por constante, função ou tipo, e acusa a que não resolve", () => {
  const dir = mkdtempSync(join(tmpdir(), "recorded-audit-"));
  try {
    const file = join(dir, "writer.ts");
    writeFileSync(
      file,
      `
      declare function recordAudit(ctx: unknown, input: { action: string; code?: string }): void;
      function certificateAudit(ctx: unknown, action: string, result: string) {
        recordAudit(ctx, { action: \`certificate.\${action}\`, code: result });
      }
      const NEW = "new-suffix";
      const pick = (production: boolean) => (production ? "picked-production" : "picked");
      declare const decision: { audit: "typed_one" | "typed_two" };
      declare const args: { anything: string; code: string };
      declare const flag: boolean;
      function reassigned(ctx: unknown, action: string) {
        if (flag) action = \`\${action}-production\`;
        recordAudit(ctx, { action });
      }
      reassigned(0, "x.reassigned");
      let later: string | null = null;
      if (flag) later = "x.later";
      if (later) recordAudit(0, { action: later });
      recordAudit(0, { action: "x.base", ...(flag ? { action: "x.spread" } : {}) });
      const entry = { action: "x.entry" };
      entry.action = "x.changed";
      recordAudit(0, entry);
      const alias = recordAudit;
      alias(0, { action: "x.alias" });
      const rest = ["x.rest"] as [string];
      reassigned(0, ...rest);
      function pause(ctx: unknown, code: string) {
        recordAudit(ctx, { action: \`operation.\${code}\` });
      }
      pause(0, "PAUSED");
      pause(0, args.code);
      const paused = pause;
      let step = "x.step";
      declare const next: { step: string };
      if (flag) ({ step } = next);
      recordAudit(0, { action: step });
      certificateAudit(0, NEW, "authorized");
      certificateAudit(0, pick(true), "denied");
      certificateAudit(0, decision.audit, "denied");
      certificateAudit(0, args.anything, args.code);
      `,
    );
    const { known, unreadable } = actionsOf(recordedAudit([file], { noLib: true }));
    expect(known.sort()).toEqual([
      "certificate.new-suffix",
      "certificate.picked",
      "certificate.picked-production",
      "certificate.typed_one",
      "certificate.typed_two",
      "operation.PAUSED",
      "x.base",
      "x.changed",
      "x.entry",
      "x.later",
      "x.reassigned",
      "x.reassigned-production",
      "x.spread",
      "x.step",
    ]);
    expect(unreadable.map((line) => line.slice(0, line.indexOf(" em ")))).toEqual([
      "certificate.* (args.anything)",
      "* (reassigned(0, ...rest))",
      "*-production (reassigned(0, ...rest))",
      "operation.* (pause)",
      "* (next)",
      "* (recordAudit)",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("o uso do certificado diz de qual captura, evento ou emissão é (#1245)", () => {
  expect(actionTitle("certificate.capture-production")).toBe(
    "Certificado usado na captura de NF-e em produção",
  );
  expect(actionTitle("certificate.nfse-capture-production")).toBe(
    "Certificado usado na captura de NFS-e em produção",
  );
  expect(actionTitle("certificate.manifest-production")).toBe(
    "Certificado usado na Ciência da Operação em produção",
  );
  expect(actionTitle("certificate.nfe-transport")).toBe(
    "Certificado usado na emissão NF-e em homologação",
  );
});

it("o registro com nome que o backend não grava mais continua com título", () => {
  expect(actionTitle("issuance.production_enabled")).toBe("Emissão em produção liberada");
  expect(actionTitle("issuance.production_disabled")).toBe("Emissão em produção bloqueada");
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
