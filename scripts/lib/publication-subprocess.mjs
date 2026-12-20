// Runs a provider CLI (convex deploy, wrangler deploy, builds) for the production publisher and,
// when it fails, leaves the provider's reason in the job log. Raw output may carry credentials:
// it is redacted before printing and never reaches the receipt, which keeps only the closed
// `failure` record (kind, exit status, signal, script).
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { apiKeyPattern, privateKeyPattern, serviceTokenPattern } from "./credentials.mjs";

export const TAIL_LINES = 40;
export const MIN_SECRET_LENGTH = 8;
const kinds = new Set(["exit", "signal", "timeout", "output-limit", "spawn"]);
const scriptPattern = /^[A-Za-z0-9_./-]{1,200}$/;
const signalPattern = /^SIG[A-Z0-9]{1,12}$/;
const failures = new WeakMap();

// Convex deploy and admin keys (`prod:name|secret`, `project:team:name|secret`) in any position.
const convexKeyLike = /\b(?:prod|dev|preview|project)(?::[A-Za-z0-9_-]+)*\|[^\s"'`,;)]+/g;

/** Removes the given secret values and anything shaped like a known credential. */
/**
 * @param {unknown} text
 * @param {(string | undefined)[]} [secrets]
 */
export function redactProviderOutput(text, secrets = []) {
  let result = String(text);
  for (const secret of secrets)
    // A short value (a flag such as `true`) is not a credential and would shred the output.
    if (typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH)
      result = result.split(secret).join("[redigido]");
  result = result.replace(convexKeyLike, "[redigido]");
  for (const pattern of [serviceTokenPattern, apiKeyPattern])
    result = result.replace(new RegExp(pattern.source, "g"), "[redigido]");
  // A private key never prints: drop everything after its header.
  const key = result.search(privateKeyPattern);
  return key === -1 ? result : `${result.slice(0, key)}[redigido: chave privada]`;
}

const tail = (text, lines) => {
  const all = String(text ?? "")
    .replace(/\r\n/g, "\n")
    .trimEnd()
    .split("\n");
  return all.length > lines ? all.slice(-lines) : all;
};

/** Closed vocabulary for the receipt: what failed and how, never provider text. */
export function sanitizeSubprocessFailure(value) {
  if (!kinds.has(value?.kind)) return undefined;
  const safe = { kind: value.kind };
  if (typeof value.script === "string" && scriptPattern.test(value.script))
    safe.script = value.script;
  if (Number.isInteger(value.status) && value.status >= 0 && value.status <= 255)
    safe.status = value.status;
  if (typeof value.signal === "string" && signalPattern.test(value.signal))
    safe.signal = value.signal;
  return safe;
}

/**
 * Classifies a failed `spawnSync` result and builds the redacted log text. `exit` is any non-zero
 * exit code, whatever the reason (refusal, auth, network); `timeout` and `output-limit` are
 * `spawnSync` killing the child (`ETIMEDOUT`, `ENOBUFS`); `signal` is a kill from outside;
 * `spawn` is a process that did not start.
 * @param {string} script
 * @param {{ status: number | null, signal: string | null, stdout?: string, stderr?: string, error?: Error & { code?: string } }} result
 * @param {(string | undefined)[]} [secrets]
 */
export function subprocessFailure(script, result, secrets = []) {
  const kind =
    result.error?.code === "ETIMEDOUT"
      ? "timeout"
      : result.error?.code === "ENOBUFS"
        ? "output-limit"
        : result.error
          ? "spawn"
          : result.signal
            ? "signal"
            : "exit";
  const failure = sanitizeSubprocessFailure({
    kind,
    script,
    status: result.status,
    signal: result.signal,
  });
  // Each whole stream is redacted before the tail, so a private key whose header falls outside
  // the last lines never prints its body.
  const section = (name, text) => {
    const lines = tail(redactProviderOutput(text ?? "", secrets), TAIL_LINES);
    return lines.length === 1 && lines[0] === ""
      ? [`--- ${name}: vazio ---`]
      : [`--- ${name} (últimas ${lines.length} linhas) ---`, ...lines];
  };
  const log = redactProviderOutput(
    [
      `Publication subprocess failed: ${script}; ${JSON.stringify(failure)}`,
      ...(result.error && kind === "spawn" ? [`spawn: ${result.error.code ?? "erro"}`] : []),
      ...section("stderr", result.stderr),
      ...section("stdout", result.stdout),
    ].join("\n"),
    secrets,
  );
  return { failure, log };
}

/** The receipt's `failure`, when the error came from a publication subprocess. */
export function subprocessFailureDetails(error) {
  return error && typeof error === "object" ? failures.get(error) : undefined;
}

/**
 * @param {string} root
 * @param {string} script path relative to `root`, run with the current Node
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string, secrets?: (string | undefined)[], timeout?: number, log?: (text: string) => void }} [options]
 */
export function runPublicationSubprocess(
  root,
  script,
  args,
  { env, cwd = root, secrets = [], timeout = 300000, log = console.error } = {},
) {
  const result = spawnSync(process.execPath, [join(root, script), ...args], {
    cwd,
    env,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
    timeout,
  });
  if (result.status === 0 && !result.error) return;
  const { failure, log: text } = subprocessFailure(script, result, secrets);
  log(text);
  const error = new Error(`Publication subprocess failed: ${script}; ${JSON.stringify(failure)}`);
  failures.set(error, failure);
  throw error;
}
