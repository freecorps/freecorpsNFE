// Bloqueia a leitura direta de arquivos de credencial por agentes (PreToolUse).
// Em 26/10/2026 um agente imprimiu ~/.convex/config.json tentando mascará-lo
// com sed, e o token de acesso do Convex foi parar na saída da ferramenta.
// Um comando pode usar a credencial (a CLI do Convex lê o próprio arquivo),
// mas não pode citar o arquivo para ler, filtrar ou copiar. Para saber se uma
// credencial existe, rode a CLI e veja se ela pede login.
import { readFileSync } from "node:fs";

/** Caminhos que guardam credencial. Comparados em minúsculas, com `/`. */
export const credentialPatterns = [
  // Token da CLI (~/.convex) e estado local do Convex (.convex): o diretório
  // inteiro, para `cat ~/.convex/*` ou `cp -r ~/.convex` não passarem.
  // `npx convex` e `convex.json` não têm o ponto e continuam livres.
  /(^|[^a-z0-9_])\.convex\b/,
  /\.dpapi\b/, // senha ou conta protegida por DPAPI (scripts/fiscal/fiscal-proof.mjs)
  /\.(pfx|p12)\b/, // certificado A1
  /(^|[/\\\s"'=])deployment\.env\b/, // deploy key da rodada fiscal
  /(^|[/\\\s"'=])\.env\.local\b/, // CONVEX_DEPLOY_KEY e afins
];

/**
 * Tabelas do Convex que guardam segredo: o envelope do A1, hashes de chave e de token, segredos de
 * webhook e do Stripe, o OTP do e-mail local. Em 08/12/2026 um agente exportou `certificates` da
 * produção com `convex data`, e um erro do script imprimiu o envelope de outra empresa. O estado
 * fiscal de uma empresa se lê por `operatorSummary:companyFiscal`.
 */
export const secretTables = [
  "certificates",
  "apiKeys",
  "webhookEndpoints",
  "stripeConnections",
  "invitations",
  "emailChanges",
  "documentDownloads",
  "exportTickets",
  "importFiles",
  "developmentMail",
];
/** Tabelas do componente Better Auth com token de sessão, OTP, hash de senha ou chave privada. */
export const secretAuthTables = ["session", "account", "verification", "jwks"];

// O nome entre delimitadores do shell: `certificates>x.jsonl`, `$(… certificates)`, crase.
const words = (list) =>
  new RegExp(`(^|[\\s=(\`])(${list.join("|").toLowerCase()})(?=$|[\\s)>|&;<\`])`);
const secretTable = words(secretTables);
const secretAuthTable = words(secretAuthTables);

/**
 * Texto que o shell executa: aspas com espaço (mensagem de commit, corpo de PR, padrão de grep)
 * viram um espaço; aspas sem espaço perdem as aspas, para `convex data "certificates"` não passar.
 */
const unquoted = (text) =>
  text.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => {
    const inner = a ?? b;
    return /\s/.test(inner) ? " " : inner;
  });

/** Uma tabela com segredo nos argumentos de um `convex data`. */
function readsSecret(segment, loopItems) {
  const args = segment.slice(segment.search(/\bconvex\s+data\b/));
  const auth = /--component[\s=]+betterauth\b/.test(args);
  const named = (text) => secretTable.test(text) || (auth && secretAuthTable.test(text));
  // `for t in nfseProfiles certificates; do convex data $t`: o nome vem da lista do laço.
  return named(args) || (/\$\{?\w+/.test(args) && named(loopItems));
}

/**
 * `convex data` de tabela com segredo, inclusive pelo laço do caso acima, e `convex export` contra
 * a produção (`--prod`, chave de deploy ou `prod:` no comando); o export local, da pilha de
 * desenvolvimento, passa. Cada comando de uma sequência (`;`, `&&`, `||`, `|`) é lido sozinho, para
 * `convex data memberships | grep invitations` não ser recusado. Em minúsculas.
 */
export function readsSecretTable(command) {
  // O corpo de um heredoc é dado (mensagem de commit, corpo de PR), não comando.
  const text = unquoted(
    command.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|$)/g, "<<heredoc"),
  );
  const loopItems = [...text.matchAll(/\bfor\s+\w+\s+in\s+([^;\n]*)/g)].map((m) => m[1]).join(" ");
  return text.split(/;|&&|\|\||\||\n|\bdo\b/).some((segment) => {
    if (/\bconvex\s+export\b/.test(segment)) return /--prod\b|convex_deploy_key|\bprod:/.test(text);
    return /\bconvex\s+data\b/.test(segment) && readsSecret(segment, loopItems);
  });
}

/** Texto da chamada que pode citar um arquivo, por ferramenta. */
export function citedText(tool, input) {
  if (tool === "Bash" || tool === "PowerShell") return input?.command ?? "";
  if (tool === "Read" || tool === "Edit" || tool === "Write") return input?.file_path ?? "";
  // Procurar o nome de um desses arquivos no código é inofensivo; abrir é que não.
  if (tool === "Grep") return [input?.path, input?.glob].join(" ");
  if (tool === "Glob") return [input?.path, input?.pattern].join(" ");
  return "";
}

export function blocked(tool, input) {
  const text = citedText(tool, input).replaceAll("\\\\", "\\").toLowerCase();
  if (credentialPatterns.some((pattern) => pattern.test(text))) return true;
  const shell = tool === "Bash" || tool === "PowerShell";
  return shell && readsSecretTable(text);
}

// Executado pelo hook; importado, só exporta as regras para o teste.
if (process.argv[1]?.endsWith("guard-credentials.mjs")) {
  let event = {};
  try {
    event = JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    // Entrada ilegível: o hook não decide; a chamada segue como sem ele.
    process.exit(0);
  }
  if (blocked(event.tool_name, event.tool_input)) {
    process.stderr.write(
      "Bloqueado: o comando cita um arquivo de credencial (.convex/, *.dpapi, *.pfx, *.p12, deployment.env, .env.local) " +
        `ou lê uma tabela do Convex com segredo (convex export da produção; convex data ${secretTables.join(", ")} ` +
        `e, no componente betterAuth, ${secretAuthTables.join(", ")}). ` +
        "Não leia nem imprima credenciais: use a CLI que as consome, operatorSummary:companyFiscal para o estado fiscal de uma empresa, " +
        'ou peça ao dono. Veja AGENTS.md, "Credenciais e dados reais".\n',
    );
    process.exit(2);
  }
}
