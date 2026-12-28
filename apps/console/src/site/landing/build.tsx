import { city } from "./figures/index.ts";
import { SUPPORT_MAILTO } from "../../lib/support.ts";
import { Arrow, Iso, sandboxEntry } from "./shell.tsx";

/**
 * A signature header in the shape `signWebhook` writes (packages/contracts/src/webhooks.ts):
 * the time in milliseconds, then the secret version and the HMAC. The MAC is illustrative; the
 * shape passes `verifyWebhook`, which tests/publicSite.test.ts checks.
 */
export const signatureExample =
  "t=1791763200000;k=1,v1=d6709cd49ed879665227b65df1241d46d318b5f29e2ed08835652c9b407ca30b";

// A tiny build-time highlighter: comments, strings and a handful of keywords.
// The page ships the highlighted HTML; no highlighter runs in the browser.
const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function highlight(code: string) {
  return code
    .split("\n")
    .map((line) =>
      escape(line).replace(
        /((?<![:\w])\/\/.*$|^\s*#.*$)|("[^"]*"|`[^`]*`)|\b(import|export|from|const|await|async|function|new|return|if)\b|(\$[A-Z_]+)/g,
        (match, comment, string, keyword, variable) =>
          comment
            ? `<span class="tok-c">${match}</span>`
            : string
              ? `<span class="tok-s">${match}</span>`
              : keyword
                ? `<span class="tok-k">${match}</span>`
                : variable
                  ? `<span class="tok-v">${match}</span>`
                  : match,
      ),
    )
    .join("\n");
}

// The two services in code, in the sandbox, each kept under 64 columns so it fits the panel at
// desktop widths; phones scroll inside the panel. The bodies are the ones of the guides
// (emitir-nfse.mdx, webhooks.mdx), with a synthetic taker. The per-resource methods exist from
// SDK 0.2.0 on (#149), older than what npm serves.
const examples = [
  {
    id: "sdk",
    label: "Emitir NFS-e",
    code: `// npm install @freecorps/freecorpsnfe-sdk
import { FreecorpsClient } from "@freecorps/freecorpsnfe-sdk";

const fiscal = new FreecorpsClient({
  baseUrl: "https://api.nfe.freecorps.com.br",
  apiKey: process.env.FREECORPS_API_KEY!,
  environment: "sandbox",
});

const { data } = await fiscal.issuances.create(
  {
    companyId,
    activityCode: "consultoria",
    competence: "2026-12",
    market: "domestic",
    taker, // CPF ou CNPJ, nome e endereço
    description: "Consultoria de dezembro",
    amount: { currency: "BRL", value: "150.00" },
  },
  // Uma chave por nota: repetir nunca emite outra.
  { idempotencyKey: \`pedido-\${pedido.id}\` },
);

data.issuance.state; // "processing"`,
  },
  {
    id: "webhook",
    label: "Receber NF-e",
    code: `import { verifyWebhook } from "@freecorps/freecorpsnfe-sdk/webhooks";

export async function POST(request: Request) {
  // x-fnfe-signature: HMAC-SHA256 sobre os bytes do corpo.
  const checked = await verifyWebhook({
    body: new Uint8Array(await request.arrayBuffer()),
    headers: Object.fromEntries(request.headers),
    secrets,
    now: Date.now(),
  });
  if (!checked.ok) return new Response(null, { status: 400 });

  // O aviso traz só o id. A nota vem pela API.
  const { type, resource, companyId } = checked.event;
  if (type === "document.received") {
    const nota = await fiscal.documents.get(resource.id, {
      companyId,
    });
    // A NFS-e que você emite também gera este evento.
    if (nota.data.model === "55")
      await salvarUmaVez(checked.event.eventId, nota.data);
  }
  return new Response(null, { status: 204 });
}`,
  },
  {
    id: "curl",
    label: "curl",
    code: `curl https://api.nfe.freecorps.com.br/v1/issuances \\
  -H "Authorization: Bearer $FREECORPS_API_KEY" \\
  -H "X-Environment: sandbox" \\
  -H "Idempotency-Key: pedido-8812" \\
  -H "Content-Type: application/json" \\
  -d @nota.json

# 202 na primeira vez e em cada repetição:
#   { "data": { "reused": false, "issuance": { ... } } }
#   { "data": { "reused": true,  "issuance": { ... } } }

# Mesma chave com outro conteúdo: 409, nada é emitido.`,
  },
];

const guarantees = [
  { title: "Valor em texto", body: "Decimal exato do XML ao JSON, sem arredondar." },
  { title: "Original guardado", body: "O XML fica como chegou, com hash SHA-256." },
  { title: "Webhook assinado", body: "HMAC-SHA256, com nova tentativa quando a entrega falha." },
];

export function Developers() {
  return (
    <section className="developers" id="desenvolvedores" aria-labelledby="dev-title">
      <div className="section-head">
        <h2 id="dev-title">Repita o pedido sem emitir duas notas.</h2>
        <p>
          Use a API REST ou o SDK TypeScript, publicado no npm. Se a conexão cair, envie de novo com
          a mesma chave.
        </p>
      </div>
      <div className="dev-console">
        <div className="dev-code" data-tabs="">
          <div className="dev-bar">
            <p className="dev-bar-label">Exemplos no sandbox</p>
            <div className="tabs" role="tablist" aria-label="Exemplos de integração">
              {examples.map((example, i) => (
                <button
                  key={example.id}
                  type="button"
                  role="tab"
                  id={`tab-${example.id}`}
                  aria-controls={`code-${example.id}`}
                  aria-selected={i === 0 ? "true" : "false"}
                >
                  {example.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-copy-button=""
              aria-live="polite"
              hidden
            >
              Copiar
            </button>
          </div>
          <div className="code-stack">
            {examples.map((example) => (
              <div key={example.id} className="code-item">
                <p className="code-title" aria-hidden="true">
                  {example.label}
                </p>
                <pre
                  id={`code-${example.id}`}
                  role="tabpanel"
                  aria-labelledby={`tab-${example.id}`}
                  tabIndex={0}
                >
                  <code dangerouslySetInnerHTML={{ __html: highlight(example.code) }} />
                </pre>
              </div>
            ))}
          </div>
        </div>
        <div className="dev-live" data-replay="">
          <div className="dev-bar">
            <h3 id="replay-title">Simulação: uma nota só</h3>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label="Repetir pedido"
              data-replay-button=""
              hidden
            >
              Repetir <span className="wide">pedido</span>
            </button>
          </div>
          <ol className="replay-log" aria-labelledby="replay-title">
            {[1, 2].map((n) => (
              <li key={n} className="replay-exchange" data-replay-again={n === 2 ? "" : undefined}>
                <span className="when" data-replay-count={n === 2 ? "" : undefined}>
                  {`envio ${n}`}
                </span>
                <span className="what">POST /v1/issuances</span>
                <span className="sub">Idempotency-Key: pedido-8812</span>
                <span className="res">
                  <b>202</b> nota 42
                </span>
                <span className={n === 2 ? "meta is-hit" : "meta"}>{`reused: ${n === 2}`}</span>
              </li>
            ))}
            <li className="replay-hook">
              <span className="when">webhook</span>
              <span className="what">issuance.authorized</span>
              <span className="meta verified">assinado</span>
              <span className="sub">{`x-fnfe-signature: ${signatureExample}`}</span>
            </li>
          </ol>
          <dl className="replay-tally">
            <div>
              <dt>Pedidos</dt>
              <dd data-replay-sent="">2</dd>
            </div>
            <div className="is-hit">
              <dt>Notas emitidas</dt>
              <dd>1</dd>
            </div>
            <div>
              <dt>Webhooks</dt>
              <dd>1</dd>
            </div>
          </dl>
          <p className="sr-only" aria-live="polite" data-replay-status="" />
        </div>
      </div>
      <dl className="dev-facts">
        {guarantees.map((item) => (
          <div key={item.title}>
            <dt>{item.title}</dt>
            <dd>{item.body}</dd>
          </div>
        ))}
      </dl>
      <a className="link dev-guide" href="/docs/primeira-chamada">
        Fazer a primeira chamada
        <Arrow />
      </a>
    </section>
  );
}

export function Closing() {
  return (
    <section className="closing" id="comecar" aria-labelledby="closing-title">
      <canvas className="shader" data-shader="closing" aria-hidden="true" />
      <div className="closing-inner">
        <h2 id="closing-title">Teste antes de pagar.</h2>
        <p>O sandbox não pede cartão nem certificado.</p>
        <div className="actions">
          <a className="btn btn-primary" href={sandboxEntry}>
            Testar no sandbox
            <Arrow />
          </a>
          <a className="btn btn-ghost" href={SUPPORT_MAILTO}>
            Falar por e-mail
          </a>
        </div>
      </div>
      <Iso
        figure={city()}
        className="closing-figure"
        label="Um bairro de prédios isométricos com andares acesos."
      />
    </section>
  );
}
