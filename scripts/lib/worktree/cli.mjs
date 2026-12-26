/**
 * Parsing de argumentos e texto de ajuda da CLI de worktree.
 *
 * Mora separado do `scripts/worktree.mjs` porque aquele arquivo EXECUTA ao ser
 * importado (ele é o entrypoint). Aqui é tudo função pura, então o teste
 * consegue importar sem disparar um comando.
 */
import { WorktreeError } from "./exec.mjs";

/**
 * Flags que nunca consomem o próximo token. Sem esta lista,
 * `remove feat-x --force` engoliria um argumento que não existe, e
 * `create nome --no-install` roubaria o que viesse depois.
 */
export const BOOLEAN_FLAGS = new Set([
  "delete-branch",
  "dry-run",
  "force",
  "global",
  "json",
  "keep-branch",
  "no-fetch",
  "no-install",
  "no-setup",
  "no-sweep",
  "unset-dir",
]);

/**
 * Aceita `--flag`, `--chave valor` e `--chave=valor`.
 *
 * Flag booleana sempre sai da Map como boolean de verdade, inclusive na forma
 * `--flag=valor`. Sem essa normalização, `--no-fetch=false` chegaria ao chamador
 * como a STRING "false" — truthy — e desligaria justamente o que o operador
 * mandou manter ligado, enquanto `--no-fetch=true` chegaria como "true" e
 * falharia num `=== true`. Qualquer valor que não seja `false` liga a flag, que
 * é o que `--flag` sozinho já significa.
 */
export function parseArgs(argv) {
  const positional = [];
  const flags = new Map();

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const body = token.slice(2);
    const equals = body.indexOf("=");
    if (equals !== -1) {
      const key = body.slice(0, equals);
      const value = body.slice(equals + 1);
      flags.set(key, BOOLEAN_FLAGS.has(key) ? value !== "false" : value);
      continue;
    }
    if (BOOLEAN_FLAGS.has(body)) {
      flags.set(body, true);
      continue;
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      flags.set(body, true);
      continue;
    }
    flags.set(body, next);
    index += 1;
  }
  return { flags, positional };
}

/**
 * Lê o comando da linha. `--help` ou `-h` em qualquer posição vira `help`:
 * pedir ajuda depois de um subcomando (`cleanup --help`, `finish -h`) não pode
 * executar o subcomando, que para processos ou remove worktrees.
 */
export function resolveCommand(argv) {
  if (argv.some((token) => token === "--help" || token === "-h"))
    return { command: "help", rest: [] };
  const [command, ...rest] = argv;
  return { command, rest };
}

/** `--flag` sem valor vira `true`, que nunca é um valor utilizável aqui. */
export function optionalString(value) {
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function optionalPort(value) {
  const raw = optionalString(value);
  if (raw === undefined) return undefined;
  const port = Number(raw);
  if (!Number.isSafeInteger(port)) {
    throw new WorktreeError(`--port espera um número, recebi "${raw}".`);
  }
  return port;
}

export function usage() {
  return [
    "Uso: bun scripts/worktree.mjs <comando> [opções]",
    "",
    "Ciclo de vida (de qualquer checkout):",
    "  create <nome>   Cria o worktree, reserva as portas e faz o setup",
    "                  --from <ref>  --branch <nome>  --dir <nome>",
    "                  --into <dir>  --path <dir>     --port <n>",
    "                  --app platform  --no-setup  --no-install",
    "  list            Mostra cada worktree com porta, deployment e estado",
    "  remove <nome>   Para, remove o worktree e libera as portas",
    "                  --force  --delete-branch",
    "  prune           Remove todo worktree cuja branch já foi mergeada ou",
    "                  cuja branch remota sumiu, preservando commits não integrados",
    "                  --dry-run  --keep-branch  --no-fetch",
    "  config          Mostra onde os worktrees são criados",
    "                  --set-dir <dir>  --unset-dir  --global",
    "",
    "Dentro de um worktree:",
    "  install         Instala as dependências sob o lock do worktree, sem Convex;",
    "                  o T3 roda ao criar o worktree e o dev aguarda",
    "  setup           Prepara o deployment local vazio do Convex",
    "                  --app platform  --port <n>  --no-install",
    "  dev             Prepara o primeiro uso e sobe Convex e Vite",
    "  settle          Libera a porta do frontend e marca este checkout para limpeza",
    "                  no próximo install",
    "  status          Observa operação, resultado do setup e configuração (--json)",
    "  wait            Aguarda setup com prazo; não inicia nem encerra serviços",
    "                  --timeout-ms <n>  --json",
    "  sync            Reaplica ambiente, schema e funções no Convex local,",
    "                  sem inserir nem apagar dados",
    "  doctor          Valida isolamento, URLs, runtime e arquivos ignorados",
    "  mail <email>    Mostra os códigos do coletor local da plataforma",
    "  cleanup         Para os processos de dev registrados e libera o lock",
    "                  de um dev ou install que terminou sem soltá-lo",
    "  reap            Para processos deixados rodando por worktrees apagados",
    "  finish          Depois do merge: confere a integração, para os processos,",
    "                  libera a porta do frontend e remove os outros integrados",
    "                  --no-sweep  --no-fetch",
    "",
    "Compatibilidade: `seed [vazio]` e `--seed vazio` equivalem a `sync`; nenhum",
    "comando cria conta, empresa, API key ou outro dado.",
  ].join("\n");
}
