import { city, rack, terminal } from "./figures/index.ts";
import { taskEntryHref } from "../../console-task.ts";
import { Reform } from "./reform.tsx";
import { Arrow, GitHubMark, Iso, repository, sandboxEntry } from "./shell.tsx";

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

// Three views of one flow, each kept under 64 columns so it fits the panel
// at desktop widths; phones scroll inside the panel. The flow is the sandbox
// import of examples/quickstart.ts, the path the platform has proven. The SDK view uses
// `call`, which every published version has; the per-resource methods (#149) exist from
// 0.2.0 on, and a reader copying this panel installs whatever npm serves (#4).
const examples = [
  {
    id: "sdk",
    label: "SDK",
    code: `// npm install @freecorps/freecorpsnfe-sdk
import { FreecorpsClient } from "@freecorps/freecorpsnfe-sdk";

const fiscal = new FreecorpsClient({
  baseUrl: "https://api.nfe.freecorps.com.br",
  apiKey: process.env.FREECORPS_API_KEY!,
  environment: "sandbox",
});

// files: nome, tamanho e SHA-256 de cada XML do lote.
const { data } = await fiscal.call(
  "reserveImport",
  { path: {}, query: {}, body: { companyId, files } },
  // Uma chave por lote: repetir nunca reserva outro.
  { idempotencyKey: \`lote-\${lote.id}\` },
);

data.reused; // true quando a chave já tinha sido usada`,
  },
  {
    id: "curl",
    label: "curl",
    code: `curl https://api.nfe.freecorps.com.br/v1/imports \\
  -H "Authorization: Bearer $FREECORPS_API_KEY" \\
  -H "X-Environment: sandbox" \\
  -H "Idempotency-Key: lote-8812" \\
  -H "Content-Type: application/json" \\
  -d @lote.json

# lote.json leva a empresa e o SHA-256 de cada XML:
#   { "companyId": "...", "files": [{ "name": "nota.xml",
#     "size": 4096, "sha256": "9f2c..." }] }

# 200 na primeira vez e em cada repetição:
#   { "data": { "importId": "...", "reused": false, ... } }
#   { "data": { "importId": "...", "reused": true,  ... } }

# Mesma chave com outro conteúdo: 409, nada é reservado.`,
  },
  {
    id: "webhook",
    label: "Webhook",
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

  // Entrega pelo menos uma vez: aplique uma vez por eventId.
  await aplicarUmaVez(checked.event); // "import.completed"
  return new Response(null, { status: 204 });
}`,
  },
];

// The two ways in (#33): the panel for whoever operates the notes, the API for whoever integrates.
// Each enters by the signup with its own task (taskEntryHref), so the console opens on that work.
const paths = [
  {
    id: "painel",
    title: "Pelo painel",
    body: "Para quem cuida das notas. Importe XML, consulte itens e valores e baixe o original, sem escrever código.",
    cta: "Começar pelo painel",
    href: sandboxEntry,
    guide: { href: "/docs/importar-pelo-painel", label: "Importar XML pelo painel" },
  },
  {
    id: "api",
    title: "Pela API",
    body: "Para quem integra um sistema. Crie um projeto e a chave no painel e faça a primeira chamada com curl ou com o SDK TypeScript.",
    cta: "Começar pela API",
    href: taskEntryHref("integrar"),
    guide: { href: "/docs/primeira-chamada", label: "Primeira chamada" },
  },
];

export function Paths() {
  return (
    <section className="paths" id="caminhos" aria-labelledby="paths-title">
      <div className="section-head">
        <h2 id="paths-title">Comece pelo painel ou pela API.</h2>
        <p>Os dois caminhos usam a mesma conta e o mesmo sandbox, sem certificado.</p>
      </div>
      <ul className="paths-list">
        {paths.map((path) => (
          <li key={path.id} className="path">
            <h3>{path.title}</h3>
            <p>{path.body}</p>
            <div className="path-actions">
              <a className="btn btn-ghost" href={path.href}>
                {path.cta}
                <Arrow />
              </a>
              <a className="link" href={path.guide.href}>
                {path.guide.label}
              </a>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Developers() {
  return (
    <section className="developers" id="desenvolvedores" aria-labelledby="dev-title">
      <div className="section-head">
        <p className="eyebrow">Para quem integra</p>
        <h2 id="dev-title">Repita o pedido. Nada acontece duas vezes.</h2>
        <p>
          Idempotency-Key na reserva, decimal como texto e webhook assinado. O SDK TypeScript,
          publicado no npm, cuida do resto.
        </p>
      </div>
      <div className="dev-console">
        <div className="dev-code" data-tabs="">
          <div className="dev-bar">
            <p className="dev-bar-label">Três exemplos, um fluxo</p>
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
            <h3 id="replay-title">
              <span className="live-dot" aria-hidden="true" />
              Mesma chave, mesmo lote
            </h3>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-label="Repetir pedido"
              data-replay-button=""
              hidden
            >
              Repetir<span className="wide">pedido</span>
            </button>
          </div>
          <ol className="replay-log" aria-labelledby="replay-title">
            {[1, 2].map((n) => (
              <li key={n} className="replay-exchange" data-replay-again={n === 2 ? "" : undefined}>
                <span className="when" data-replay-count={n === 2 ? "" : undefined}>
                  {`envio ${n}`}
                </span>
                <span className="what">POST /v1/imports</span>
                <span className="sub">Idempotency-Key: lote-8812</span>
                <span className="res">
                  <b>200</b> lote 7Hk2Qm
                </span>
                <span className={n === 2 ? "meta is-hit" : "meta"}>{`reused: ${n === 2}`}</span>
              </li>
            ))}
            <li className="replay-hook">
              <span className="when">webhook</span>
              <span className="what">import.completed</span>
              <span className="meta verified">assinatura ok</span>
              <span className="sub">{`x-fnfe-signature: ${signatureExample}`}</span>
            </li>
          </ol>
          <dl className="replay-tally">
            <div>
              <dt>Pedidos</dt>
              <dd data-replay-sent="">2</dd>
            </div>
            <div className="is-hit">
              <dt>Lotes reservados</dt>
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
    </section>
  );
}

export function Stripe() {
  return (
    <section className="stripe" id="stripe" aria-labelledby="stripe-title">
      <div className="stripe-inner" data-stripe="">
        <p className="eyebrow">Em construção</p>
        <h3 id="stripe-title" className="later-title">
          Cobrou no Stripe? A nota vem junto.
        </h3>
        <p>
          A conexão Stripe pede uma NFS-e para cada invoice.paid e, se você quiser, o cancelamento
          no reembolso. No sandbox, a nota sai do simulador; em produção, pela emissão real da
          empresa. Nenhum evento real do Stripe passou por ela ainda.
        </p>
        <Iso
          figure={terminal()}
          className="stripe-figure"
          label="Maquininha de cartão ligada por um cabo a um emissor que imprime a nota fiscal."
        />
        <div className="stripe-actions">
          <button type="button" className="btn btn-primary" data-stripe-pay="" hidden>
            Simular pagamento
          </button>
          <ol className="stripe-log" aria-live="polite">
            <li>
              <code>invoice.paid</code> de teste recebido
            </li>
            <li>
              <code>issuance.authorized</code> NFS-e simulada, sem validade fiscal
            </li>
          </ol>
        </div>
      </div>
    </section>
  );
}

export function Infrastructure() {
  return (
    <section className="infra" id="infra" aria-labelledby="infra-title">
      <div className="infra-grid">
        <div className="infra-copy">
          <h3 id="infra-title" className="later-title">
            Código disponível. Repositório público.
          </h3>
          <p>
            Hoje a plataforma roda na nuvem da Freecorps. A instalação própria com Docker foi
            ensaiada e parte de um clone do repositório, sob a Licença Freecorps 1.0.
          </p>
          <a className="repo-chip" href={repository}>
            <GitHubMark />
            freecorps/freecorpsNFE
            <Arrow />
          </a>
        </div>
        <Iso
          figure={rack()}
          className="infra-figure"
          label="Rack de servidores com luzes acesas ao lado do cofre de certificados."
        />
      </div>
      <div className="infra-compare">
        <article>
          <h4>Na nuvem da Freecorps</h4>
          <ul>
            <li>Sandbox sem certificado</li>
            <li>Importação, consulta e webhooks pela API e pelo SDK</li>
            <li>Captura de NF-e em produção para a empresa que a ativa</li>
            <li>Emissão de NFS-e em produção para a empresa que a ativa</li>
          </ul>
        </article>
        <article>
          <h4>Na sua infraestrutura</h4>
          <ul>
            <li>Ensaio Docker com versões fixadas por digest</li>
            <li>Cofre A1 com AES-256-GCM e chave sua</li>
            <li>Restore ensaiado em volume vazio</li>
          </ul>
        </article>
        <article className="license">
          <h4>Licença de Código Disponível Freecorps 1.0</h4>
          <p className="license-ok">Pode</p>
          <ul>
            <li>Usar internamente, sem limite de documentos</li>
            <li>Estudar, auditar e propor correções</li>
            <li>Contratar quem instale e opere a instância para você</li>
          </ul>
          <p className="license-ask">Pede autorização escrita</p>
          <ul>
            <li>Operar a parte fiscal de clientes ou de outros terceiros</li>
            <li>Oferecer funções fiscais a terceiros, mesmo grátis ou dentro de um ERP</li>
          </ul>
          <p className="license-ask">
            Minuta em revisão jurídica. Não é software livre; o SDK cliente usa MIT.
          </p>
          <a className="link" href="/docs/licencas">
            Resumo e textos das licenças
            <Arrow />
          </a>
        </article>
      </div>
    </section>
  );
}

const guarantees = [
  {
    title: "Valor fiscal nunca vira float.",
    body: "Decimais trafegam como texto exato, do XML ao JSON. Nenhum centavo se perde em arredondamento.",
    proof: '"total": "1500.00"',
  },
  {
    title: "Retentativa não duplica documento.",
    body: "A mesma chave devolve o mesmo resultado. Conteúdo diferente com a mesma chave é recusado com 409, e o mesmo XML não vira dois documentos.",
    proof: "Idempotency-Key: lote-8812  →  reused: true",
  },
  {
    title: "O XML original fica guardado.",
    body: "O XML importado é preservado byte a byte, com hash SHA-256, e baixado pela API. A guarda segue a política de retenção, sem promessa de histórico ilimitado.",
    proof: "GET /v1/document-artifacts/{id}/original",
  },
  {
    title: "Todo webhook é assinado.",
    body: "HMAC-SHA256 sobre os bytes, tolerância de 5 minutos e rotação de segredo com o antigo e o novo valendo juntos por até 24 horas.",
    proof: `x-fnfe-signature: ${signatureExample}`,
  },
];

export function Guarantees() {
  return (
    <section className="guarantees" id="garantias" aria-labelledby="guarantees-title">
      <div className="section-head">
        <h2 id="guarantees-title">O que a gente não negocia.</h2>
      </div>
      <ol className="stack">
        {guarantees.map((item) => (
          <li key={item.title} className="stack-card">
            <h3>{item.title}</h3>
            <p>{item.body}</p>
            <code>{item.proof}</code>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Closing() {
  return (
    <section className="closing" id="comecar" aria-labelledby="closing-title">
      <canvas className="shader" data-shader="closing" aria-hidden="true" />
      <div className="closing-inner">
        <h2 id="closing-title">Importe o primeiro XML hoje.</h2>
        <p>
          Com dados fictícios e sem certificado. A NFS-e com validade fiscal sai para a empresa que
          ativa a emissão real no painel.
        </p>
        <a className="btn btn-primary btn-lg" href={sandboxEntry}>
          Experimentar com dados fictícios
          <Arrow />
        </a>
      </div>
      <Iso
        figure={city()}
        className="closing-figure"
        label="Um bairro de prédios isométricos com andares acesos."
      />
    </section>
  );
}

// Secondary access to what is not the first task (#33): the Stripe connection and the issuance
// stay simulated, the tax reform is not calculated and the own installation runs outside the
// Freecorps cloud. The sections keep their illustrations, after the main path and at a quieter
// scale; the coverage section and the footer link here. Their headings are h3 under the group's
// h2, so the outline nests them under "Em construção".
export function Later() {
  return (
    <section className="later" id="em-construcao" aria-labelledby="later-title">
      <div className="later-head">
        <p className="eyebrow">Fora da primeira tarefa</p>
        <h2 id="later-title">Em construção e outros caminhos.</h2>
        <p>
          A transmissão às SEFAZ e aos sistemas próprios das prefeituras está em construção, e o
          MDF-e está previsto, sem data. A conexão Stripe ainda não recebeu um evento real. A
          Reforma Tributária ainda não é calculada. A instalação própria roda fora da nuvem da
          Freecorps e foi ensaiada com Docker.
        </p>
        <nav className="later-nav" aria-label="Em construção e outros caminhos">
          <a href="#stripe">Stripe</a>
          <a href="#reforma">Reforma Tributária</a>
          <a href="#infra">Instalação própria e licença</a>
        </nav>
      </div>
      <Stripe />
      <section className="later-reform" id="reforma" aria-labelledby="reform-title">
        <Reform />
      </section>
      <Infrastructure />
    </section>
  );
}
