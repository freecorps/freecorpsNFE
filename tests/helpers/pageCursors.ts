import { callsFrom, type Syscalls } from "./transactionLedger";
import type { PlatformTest } from "./platform";

/**
 * What the real Convex throws for a cursor it cannot use, read from a local backend (#1411).
 * convex-test never says either: it fails to parse a corrupted cursor with the JSON error of V8,
 * and resumes a cursor of another query without complaint.
 */
export const CORRUPTED_CURSOR = { message: "Failed to parse cursor" };
export const FOREIGN_CURSOR = {
  message:
    "InvalidCursor: Tried to run a query starting from a cursor, but it looks like this cursor is from a different query.",
  data: { isConvexSystemError: true, paginationError: "InvalidCursor" },
};
/** A failure of the database that is not the cursor's. */
const INTERNAL_FAILURE = { message: "Database unavailable" };

/** Runs `run` with every page read of `t`'s database failing with `failure`, as Convex throws it. */
async function withPageFailure<T>(
  t: PlatformTest,
  failure: { message: string; data?: unknown },
  run: () => Promise<T>,
) {
  const host = globalThis as unknown as { Convex: Syscalls };
  const original = host.Convex;
  const ours = callsFrom(t, original);
  host.Convex = {
    syscall: (op, args) => original.syscall(op, args),
    jsSyscall: (op, args) => original.jsSyscall(op, args),
    get asyncSyscall(): Syscalls["asyncSyscall"] {
      const real = original.asyncSyscall;
      return ours()
        ? (op, args) =>
            op === "1.0/queryPage"
              ? Promise.reject(Object.assign(new Error(failure.message), { data: failure.data }))
              : real(op, args)
        : real;
    },
  };
  try {
    return await run();
  } finally {
    host.Convex = original;
  }
}

/** The bound cursor `value` with its Convex cursor replaced; the binding stays true. */
export const tampered = (value: string, cursor = "corrompido") =>
  btoa(JSON.stringify({ ...(JSON.parse(atob(value)) as object), cursor }));

/**
 * What a paginated REST list answers to the cursors the caller can send and to a failure of the
 * database. `get` asks for a page of one item; the list needs at least two.
 */
export async function cursorAnswers(
  t: PlatformTest,
  get: (cursor: string | null) => Promise<Response>,
  tamper: (cursor: string, native: string) => string = tampered,
) {
  const answer = async (response: Response) => {
    const body = (await response.json()) as { error?: { code: string; retryable: boolean } };
    return body.error
      ? `${response.status} ${body.error.code}${body.error.retryable ? " repetível" : ""}`
      : String(response.status);
  };
  const first = (await (await get(null)).json()) as { data: { nextCursor: string | null } };
  const next = first.data.nextCursor;
  if (!next) throw new Error("A lista precisa de uma segunda página");
  const failing = (failure: { message: string; data?: unknown }, cursor: string | null) =>
    withPageFailure(t, failure, async () => answer(await get(cursor)));
  return {
    válido: await answer(await get(next)),
    adulterado: await answer(await get(tamper(next, "corrompido"))),
    esvaziado: await answer(await get(tamper(next, ""))),
    "adulterado, no Convex real": await failing(CORRUPTED_CURSOR, next),
    "de outra consulta, no Convex real": await failing(FOREIGN_CURSOR, next),
    "falha interna com cursor": await failing(INTERNAL_FAILURE, next),
    "falha interna sem cursor": await failing(INTERNAL_FAILURE, null),
  };
}
/** Only the cursor's own error is the caller's: anything else stays a retryable 503. */
export const EXPECTED_CURSOR_ANSWERS = {
  válido: "200",
  adulterado: "400 INVALID_CURSOR",
  esvaziado: "400 INVALID_CURSOR",
  "adulterado, no Convex real": "400 INVALID_CURSOR",
  "de outra consulta, no Convex real": "400 INVALID_CURSOR",
  "falha interna com cursor": "503 UNAVAILABLE repetível",
  "falha interna sem cursor": "503 UNAVAILABLE repetível",
};
