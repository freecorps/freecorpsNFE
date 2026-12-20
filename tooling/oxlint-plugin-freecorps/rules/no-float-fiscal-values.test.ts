import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./no-float-fiscal-values.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const ts = (code: string) => ({ code, filename: "platform/convex/lib/example.ts" });

new RuleTester().run("no-float-fiscal-values", rule, {
  valid: [
    // Texto decimal pelos helpers do núcleo fiscal.
    ts("const total = quantize(add(decimal(a.vNF), decimal(b.vNF)), 2, 'half-even');"),
    // Nomes genéricos fora de contêiner fiscal: progresso de upload, limites, contagens.
    ts("const pct = Math.round((event.loaded * 100) / event.total);"),
    // Comparar, copiar e serializar o texto é permitido.
    ts("const same = a.vNF === b.vNF; const copy = { total: payload.total };"),
    // Validador do Convex (`v.string()`) não é tag de valor.
    ts("const field = v.string();"),
  ],
  invalid: [
    { ...ts("const n = Number(doc.vNF);"), errors: [{ messageId: "convert" }] },
    { ...ts("const t = issRate.toFixed(2);"), errors: [{ messageId: "method" }] },
    { ...ts("const sum = a.vNF + b.vNF;"), errors: [{ messageId: "arithmetic" }] },
    {
      ...ts("let acc = 0; acc += item.tributaryUnitPrice;"),
      errors: [{ messageId: "arithmetic" }],
    },
  ],
});
