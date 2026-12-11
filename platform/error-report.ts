/**
 * Relato de erro inesperado ao operador (#665): o console, o Worker e o Convex mandam o mesmo
 * formato, saneado aqui antes de sair do navegador, de novo no Worker e outra vez no Convex, que
 * não confia em quem chamou. O relato diz onde e que tipo de falha aconteceu; nunca leva corpo,
 * URL, cabeçalho, XML, CNPJ, valor, e-mail, IP ou segredo. A mensagem só sai quando é uma frase
 * conhecida do motor JavaScript sobre um nome do código ("Cannot read properties of undefined
 * (reading 'items')"); qualquer outra fica de fora (`engineMessage`).
 */
export const ERROR_SOURCES = ["console", "worker", "convex"] as const;
export type ErrorSource = (typeof ERROR_SOURCES)[number];

export type ErrorReport = {
  source: ErrorSource;
  /** Nome da classe do erro (`TypeError`) ou a classe da falha (`ServerError`). */
  kind: string;
  /** Onde: a rota-modelo do console, a função do Convex, a rota do contrato REST ou a parte do Worker. */
  where: string;
  /** A mensagem saneada, quando há uma. */
  message?: string;
  /** O primeiro quadro do bundle publicado (`assets/main-abc.js:1:2345`), sem endereço. */
  frame?: string;
  /** A revisão que falhou. */
  sha?: string;
};

const KIND = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const WHERE = /^[A-Za-z0-9_$/.:-]{1,120}$/;
const FRAME = /^assets\/[\w.-]{1,100}\.js:\d{1,7}:\d{1,7}$/;
const SHA = /^(?:[a-f0-9]{7,40}|local)$/;

/**
 * As únicas mensagens que saem: frases do motor JavaScript cujo trecho variável é um nome do
 * código (propriedade, variável ou expressão), nunca um valor. O motor interpola valores em
 * outras frases sem aspas ("Cannot convert Padaria to a BigInt", "Invalid time zone specified:
 * Maria"), e um `Error` próprio pode ter sido montado com o nome de uma empresa; nenhum filtro
 * reconhece isso, então qualquer outra mensagem não sai. Os padrões cobrem V8, SpiderMonkey e
 * JavaScriptCore.
 */
const NAME = "[A-Za-z_$][\\w$]{0,39}";
const EXPRESSION = "(?:\\(intermediate value\\))?[\\w$.]{1,80}";
const ENGINE_MESSAGES = [
  `Cannot read properties of (?:undefined|null) \\(reading '(?:${NAME}|…)'\\)`,
  `Cannot set properties of (?:undefined|null) \\(setting '(?:${NAME}|…)'\\)`,
  `Cannot destructure property '${NAME}' of '${EXPRESSION}' as it is (?:undefined|null)\\.`,
  `${EXPRESSION} is not (?:a function|a constructor|iterable|defined|a function or its return value is not iterable)`,
  `Cannot access '${NAME}' before initialization`,
  `can't access property "${NAME}", ${EXPRESSION} is (?:undefined|null)`,
  `${EXPRESSION} is (?:undefined|null)`,
  `undefined is not an object \\(evaluating '${EXPRESSION}'\\)`,
  `null is not an object \\(evaluating '${EXPRESSION}'\\)`,
  "Assignment to constant variable\\.",
  "Invalid time value",
  "Invalid array length",
  "Maximum call stack size exceeded",
  "[Tt]oo much recursion",
].map((pattern) => new RegExp(`^${pattern}$`));

/**
 * A mensagem que pode sair, ou `""`: a primeira linha, se for uma frase conhecida do motor.
 * Dígito nenhum passa, nem dentro de um nome, e a chave de `reading`/`setting` vira `…`.
 */
export function engineMessage(text: string): string {
  const line = text.split("\n", 1)[0]!.trim();
  if (line.length > 200 || !ENGINE_MESSAGES.some((pattern) => pattern.test(line))) return "";
  // A chave lida ou gravada é a do momento (`obj[slug]`), não o nome escrito no código: some.
  return line.replace(/\((reading|setting) '[^']*'\)/, "($1 '…')").replace(/\d+/g, "#");
}

/**
 * O relato aceito, ou `null` quando a origem não está entre `sources`. Campo fora do formato cai
 * para um valor neutro (`Error`, `unknown`) ou some; nada do que chegou passa sem saneamento.
 */
export function parseErrorReport(
  value: unknown,
  sources: readonly ErrorSource[] = ERROR_SOURCES,
): ErrorReport | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const source = sources.find((item) => item === input.source);
  if (!source) return null;
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  const kind = text("kind");
  const where = text("where");
  const message = engineMessage(text("message").slice(0, 2_000));
  const frame = text("frame");
  const sha = text("sha");
  return {
    source,
    kind: KIND.test(kind) ? kind : "Error",
    // Quatro dígitos seguidos num caminho já são um id ou um número de nota: fica `unknown`.
    where: WHERE.test(where) && !/\d{4}/.test(where) ? where : "unknown",
    ...(message ? { message } : {}),
    ...(FRAME.test(frame) ? { frame } : {}),
    ...(SHA.test(sha) ? { sha } : {}),
  };
}

/** O primeiro quadro do bundle num stack, sem esquema, host nem query. */
export function bundleFrame(stack: string | undefined): string | undefined {
  const match = stack?.match(/\/(assets\/[\w.-]{1,100}\.js:\d{1,7}:\d{1,7})/);
  return match?.[1];
}

/**
 * Erros iguais são uma linha só: origem, tipo, lugar, mensagem e quadro do bundle. O quadro separa
 * dois defeitos sem mensagem na mesma tela; como o nome do chunk muda quando o código dele muda,
 * o mesmo defeito depois de uma publicação que mexeu nele é uma linha nova, com novo aviso.
 */
export function errorFingerprintInput(report: ErrorReport) {
  return [report.source, report.kind, report.where, report.message ?? "", report.frame ?? ""].join(
    "\u0000",
  );
}
