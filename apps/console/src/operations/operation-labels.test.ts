import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webhookEvents } from "@freecorps/contracts";
import { routes } from "@freecorps/contracts/external";
import { expect, it } from "vite-plus/test";
import { convexSources, readBackend } from "../../test/recorded-audit";
import { actionTitle, auditCodeLabel, operationCodeLabel, UNDESCRIBED } from "./operation-labels";

const root = join(import.meta.dirname, "../../../..");
const convex = join(root, "platform/convex");
/** Os pacotes pela fonte, como no `vite.config.ts`: o erro deles leva o código que o worker devolve. */
const packages = ["fiscal-core", "fiscal-nfe", "fiscal-nfse"].map((name) => ({
  name: `@freecorps/${name}`,
  src: join(root, "packages", name, "src"),
}));

/** A leitura compila as fontes com o TypeScript, segundos que a máquina cheia multiplica. */
const COMPILE_MS = 180_000;
const backend = lazy(() =>
  readBackend([convex, ...packages.map(({ src }) => src)].flatMap(convexSources), {
    paths: Object.fromEntries(
      packages.flatMap(({ name, src }) => [
        [name, [join(src, "index.ts")]],
        [`${name}/*`, [join(src, "*.ts")]],
      ]),
    ),
  }),
);
/** O mesmo leitor num arquivo só, `box.ts`. */
function readFixture(source: string) {
  const dir = mkdtempSync(join(tmpdir(), "recorded-audit-"));
  try {
    const file = join(dir, "box.ts");
    writeFileSync(file, source);
    return readBackend([file], { noLib: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function lazy<T>(read: () => T) {
  let value: T | undefined;
  return () => (value ??= read());
}

/** As ações gravadas; a que só a execução conhece fica em `dynamic`. */
function actionsOf(audit: ReturnType<typeof readBackend>["audit"]) {
  // `operation.` sem passo é o `?? ""` de um lote que a pausa sempre preenche.
  const actions = audit.flatMap((entry) => entry.actions).filter((x) => x.value !== "operation.");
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
    const { known, unreadable } = actionsOf(backend().audit);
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

/** Um `cStat` da SEFAZ que nenhum texto próprio conhece: a família tem texto e mostra o número. */
const UNKNOWN_STATUS = "987";
/**
 * O que a leitura deixa em aberto, por arquivo e expressão. Com `status`, o valor é um número do
 * fisco ou do HTTP. Com `why`, o código se lê noutro lugar. Um código novo ganha texto, não entra
 * aqui.
 */
const open: { at: RegExp; text: RegExp; status?: true; why?: string }[] = [
  { at: /captureProcessing/, text: /^batch\.status$/, status: true },
  { at: /webhook/, text: /new Promise<\{ status: number/, status: true },
  {
    at: /lib\/manifestation|manifestationProcessing/,
    text: /[sS]tatus$/,
    status: true,
  },
  {
    at: /lib\/manifestationValues/,
    text: /codeOf/,
    why: "o número do fisco ou o `unreadable` e o `failure`, lidos em `manifestationWorker.ts`",
  },
  { at: /\/(documents|exportSource)\.ts/, text: /./, why: "a leitura do documento, sem operação" },
  { at: /nfeEvent|nfeIssuance/, text: /./, why: "NFE_*: `nfe-codes.test.ts` lê os arquivos" },
  { at: /operations\.ts/, text: /^result\.code$/, why: "o desfecho, lido onde o worker o monta" },
  { at: /issuanceWorker/, text: /^await nacional\./, why: "lido em `fiscal-nfse/src/nacional.ts`" },
  { at: /issuanceWorker/, text: /^prep\.code$/, why: "a rejeição já gravada, que passou por aqui" },
  { at: /manifestationProcessing/, text: /^step\.code$/, why: "lido em `lib/manifestation.ts`" },
  {
    at: /manifestationProcessing/,
    text: /nfeManifestationSends/,
    why: "a resposta ilegível, lida no worker, ou o número do fisco",
  },
  { at: /danfe\/situation/, text: /parsing\.code$/, why: "o desenho do DANFE, sem operação" },
  { at: /operationCore/, text: /^ownCode\(action\)$/, why: "o código está no nome do passo" },
  {
    at: /certificateWorker|manifestationWorker/,
    text: /^(outcome|error\.message)$/,
    why: "a mensagem de um erro do cofre: o teste lê os literais em `vaultErrors`",
  },
];
/** O que o cofre lança com `new Error("CERTIFICATE_*")` e o worker grava como código. */
const vaultErrors = () =>
  convexSources(convex)
    .filter((file) => /[\\/]lib[\\/]certificate\w*\.ts$/.test(file))
    .flatMap((file) =>
      [
        ...readFileSync(file, "utf8").matchAll(/(?:Error|RefusedBeforeSend|fail)\("([A-Z_]+)"\)/g),
      ].map(([, code]) => code!),
    );
/** Códigos que a leitura acha e nenhuma operação leva, com o motivo. */
const neverShown = [
  // A entrega troca este código pelo número da resposta (`HTTP_<status>`).
  { at: /webhook/, code: /^HTTP_RESPONSE$/ },
  // `NfeError` de outras leituras: quem importa, captura ou desenha o DANFE grava o próprio código.
  { at: /fiscal-nfe\/src\//, code: /^(DANFE|DISTRIBUTION|NORMALIZATION|XML)_/ },
  // Os de `nfe-codes.test.ts`, com o motivo de cada um.
  { at: /fiscal-nfe\/src\//, code: /^NFE_AUTHORITY_(RESPONSE|REQUEST)_INVALID$/ },
  // O DANFSe e a rota do portal nacional não passam pela emissão, e a PTAX vira `PTAX_UNAVAILABLE`.
  { at: /./, code: /^(DANFSE_|ROUTE_INPUT_|PTAX_(?!UNAVAILABLE$))/ },
];
const described = (label: string, code: string) => label !== code && !label.includes(UNDESCRIBED);

it(
  "todo código que o backend grava ou que um worker devolve tem texto no painel (#1245, #1436)",
  () => {
    const { audit, codes } = backend();
    /** O código na linha da ação, com o que a tela escreve nela. */
    const shown = new Map<string, { code: string; label: string }>();
    const unread = new Set<string>();
    const show = (action: string, item: (typeof codes)[number]) => {
      let code = item.value;
      if (!code) return;
      if (item.dynamic) {
        const { text } = item.dynamic;
        const known = open.find((entry) => entry.at.test(item.at) && entry.text.test(text));
        if (!known) unread.add(`${code} (${text}) em ${item.at}`);
        if (!known?.status) return;
        code = code.replace("*", UNKNOWN_STATUS);
      } else if (neverShown.some((entry) => entry.at.test(item.at) && entry.code.test(code)))
        return;
      const line = action.replace("*", code);
      shown.set(`${line} ${code}`, { code, label: auditCodeLabel(line, code) });
      // A mesma operação mostra o código na "Situação".
      if (action === "operation.*")
        shown.set(`Situação ${code}`, { code, label: operationCodeLabel(code) ?? code });
    };
    for (const { actions, codes: written } of audit)
      for (const action of actions) {
        // O passo da operação e a atenção da captura levam o código no próprio nome.
        const step = /^(operation|capture)\.([A-Z0-9_*]+)$/.exec(action.value);
        if (step) show(`${step[1]}.*`, { ...action, value: step[2]! });
        if (step?.[1] !== "operation") for (const code of written) show(action.value, code);
      }
    for (const code of codes) show("operation.*", code);
    // O certificado grava a recusa do arquivo na família dele; a chamada, na operação.
    for (const code of vaultErrors())
      shown.set(`cofre ${code}`, { code, label: auditCodeLabel("certificate.validation", code) });

    expect([...unread], "código que a leitura não resolve").toEqual([]);
    // A leitura achou cada caminho; um padrão quebrado não passa vazio.
    for (const line of [
      "operation.CAPTURE_RELEASE_WITHDRAWN CAPTURE_RELEASE_WITHDRAWN",
      "certificate.nfse-capture-production authorized",
      "alert.open cursor",
      "webhook.attempt NETWORK_ERROR",
      `webhook.attempt HTTP_${UNKNOWN_STATUS}`,
      `capture.SOURCE_${UNKNOWN_STATUS} SOURCE_${UNKNOWN_STATUS}`,
      `Situação ${UNKNOWN_STATUS}`,
      "Situação BATCH_UNAVAILABLE",
      "Situação SOURCE_KEY_MISMATCH",
      "Situação ADN_ACCESS_DENIED",
      "Situação CAPTURE_FISCAL_DENIED",
      "Situação QUOTA_EXCEEDED",
      "Situação ISSUANCE_CHANGED",
      "Situação DPS_FIELD_INVALID",
      "Situação NFE_SUBMIT_TIMEOUT",
      "Situação REGISTRY_BUSY",
      "Situação ORIGINAL_HASH_MISMATCH",
      "Situação MANIFESTATION_NOT_MARKED",
      "cofre CERTIFICATE_NETWORK_ERROR",
      "cofre CERTIFICATE_SIZE",
    ])
      expect([...shown.keys()], line).toContain(line);
    const lines = [...shown.values()];
    expect(
      [...new Set(lines.filter((x) => !described(x.label, x.code)).map(({ code }) => code))],
      "código sem texto no painel",
    ).toEqual([]);
    const families = lines.filter(({ code }) => code.includes(UNKNOWN_STATUS));
    for (const { code, label } of families) expect(label, code).toContain(UNKNOWN_STATUS);
  },
  COMPILE_MS,
);

it("a leitura acha o código que o worker devolve e acusa o que não resolve (#1436)", () => {
  const read = readFixture(`
    declare function recordAudit(ctx: unknown, input: { action: string; code?: string }): void;
    recordAudit(0, { action: "x.read" });
    declare const internal: { box: { stop: string } };
    declare const ctx: {
      runMutation(name: string, args: object): void;
      db: { patch(table: string, id: string, fields: object): void };
    };
    declare function internalMutation(definition: object): string;
    class Refused {
      readonly code: string;
      constructor(code: string) {
        this.code = code;
      }
    }
    const refuse = (code: string) => {
      throw new Refused(code);
    };
    refuse("FROM_ERROR");
    export function worker(error: unknown, answer: { code: string }) {
      if (error === 1) return { kind: "wait", code: "FROM_LITERAL" };
      if (error === 2) return { kind: "success", code: "NOT_AN_OUTCOME" };
      if (error instanceof Refused) return { kind: "definitive", code: error.code };
      ctx.runMutation(internal.box.stop, { code: "FROM_CALLER" });
      const kind = "wait";
      if (error === 3) return { kind, ["code"]: "FROM_SHORTHAND" };
      if (error === 4) return { kind: answer.code, code: "FROM_UNREAD_KIND" };
      const later = { kind: "transient", code: "FROM_FIRST" };
      later.code = "FROM_LATER";
      let cast: { kind: string; code: string };
      cast = { kind: "transient", code: "FROM_CAST" } as { kind: string; code: string };
      cast["code"] = "FROM_CAST_LATER";
      return { kind: "uncertain", code: answer.code };
    }
    export const stop = internalMutation({
      handler: async (_: unknown, args: { code: string }) => {
        ctx.db.patch("operations", "id", { code: args.code });
        ctx.db.patch("companies", "id", { code: "NOT_A_STATE" });
        const state = { code: "FROM_STATE_VARIABLE" };
        ctx.db.patch("operations", "id", state);
      },
    });
  `);
  expect(read.codes.filter((item) => !item.dynamic).map(({ value }) => value)).toEqual([
    "FROM_LITERAL",
    "FROM_ERROR",
    "FROM_SHORTHAND",
    "FROM_UNREAD_KIND",
    "FROM_FIRST",
    "FROM_LATER",
    "FROM_CAST",
    "FROM_CAST_LATER",
    "FROM_CALLER",
    "FROM_STATE_VARIABLE",
  ]);
  expect(read.codes.flatMap((item) => item.dynamic?.text ?? [])).toEqual(["answer.code"]);
});

it("a leitura acha a ação que chega por constante, função ou tipo, e acusa a que não resolve", () => {
  const { audit } = readFixture(`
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
  `);
  const { known, unreadable } = actionsOf(audit);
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
  expect(actionTitle("issuance.production_enabled")).toBe("Emissão real ativada");
  expect(actionTitle("issuance.production_disabled")).toBe("Emissão real bloqueada");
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

it("rejeição é do fisco, e emissão e captura são ativadas e desativadas, como na tela (#1518)", () => {
  expect(actionTitle("issuance.cancel_rejected")).toBe("Cancelamento de NFS-e rejeitado");
  expect(actionTitle("issuance.cancellation_rejected")).toBe("Cancelamento de NFS-e rejeitado");
  expect(actionTitle("issuance.fiscal_released")).toBe("Emissão real ativada");
  expect(actionTitle("issuance.fiscal_withdrawn")).toBe("Emissão real desativada");
  expect(actionTitle("capture.release_withdrawn")).toBe("Captura desativada");
});
