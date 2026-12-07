/**
 * Ledger of the transactions convex-test runs, with each one's read and write set, for
 * measurements of contention (#67) and of transactions per operation (#163).
 *
 * convex-test serializes transactions, so it never shows an OCC conflict. What it shows exactly is
 * which documents and index ranges each transaction reads and writes: the conflict surface. Two
 * transactions conflict in the deployment when one writes a document, or into an index range, that
 * the other read and the first commits in between. A row every operation reads and writes is a
 * serialization point, however the operations are scheduled.
 *
 * The ledger wraps the `Convex` global that convex-test installs and records the database syscalls.
 * Top-level transactions are serialized, and each starts with its usage counters
 * (`getTransactionMetrics`) at zero, so a database call that finds nothing counted yet, besides
 * the queries it just opened, starts a new transaction; so does a new snapshot timestamp. A query
 * or a rolled-back mutation commits nothing, so the next transaction shares its snapshot and only
 * the counters tell them apart. A transaction whose first call schedules a function before any
 * database call is not told apart from a query or rollback right before it. Nested
 * `ctx.runMutation`/`ctx.runQuery` calls inherit their parent's counters and join its transaction.
 * Component tables are recorded too; their ids still name their table.
 *
 * Measurement only: it never changes what a syscall returns.
 */

type Json = Record<string, unknown>;
export type RangeRead = { table: string; index: string; eq: unknown[] };
export type DocWrite = {
  op: "insert" | "patch" | "replace" | "delete";
  table: string;
  id: string;
  /** Fields whose value differs from the last version this transaction saw (all, on insert). */
  changed: string[];
  /** The document after the write (before it, for a delete), in Convex JSON form. */
  doc: Json | null;
  /** The last version this transaction saw before the write (null on insert or if unseen). */
  before: Json | null;
};
export type LedgerTransaction = {
  seq: number;
  /** Every function that ran inside the transaction, outermost first. */
  functions: string[];
  /**
   * The component of the outermost function: "" for the app, the mount path for a component
   * (`workpool`, the rate limiter). A count of the flow's own work leaves component bookkeeping,
   * such as a workpool's polling loop, out (`appTransactions`).
   */
  component: string | null;
  ranges: RangeRead[];
  /** Ids of every document read (by `get`, query or before a patch). */
  reads: string[];
  writes: DocWrite[];
};

type Syscalls = {
  syscall: (op: string, args: string) => string;
  asyncSyscall: (op: string, args: string) => Promise<string>;
  jsSyscall: (op: string, args: unknown) => Promise<unknown>;
};
const tableOf = (id: string) => id.replace(/^[0-9]+/, "");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Starts recording. Call after the first `platformTest()` of the process, which installs the
 * global; `stop` (or `using`) restores it.
 */
export function transactionLedger() {
  const host = globalThis as unknown as { Convex: Syscalls };
  const original = host.Convex;
  if (!original) throw new Error("transactionLedger: create the convex-test instance first");
  const transactions: LedgerTransaction[] = [];
  type State = { tx: LedgerTransaction; snapshot: string; seen: Map<string, Json> };
  let current: State | null = null;
  /** Queries opened (a synchronous syscall) since the last database call that was placed. */
  let pending: { queries: number; ranges: RangeRead[] } = { queries: 0, ranges: [] };
  let recording = true;

  /** The transaction a database call belongs to, or null outside one (an action). */
  const place = async (): Promise<State | null> => {
    const opened = pending;
    pending = { queries: 0, ranges: [] };
    if (!recording) return null;
    let snapshot: string, used: number;
    try {
      snapshot = original.syscall("1.0/getSnapshotTs", "{}");
      const metrics = JSON.parse(
        await original.asyncSyscall("1.0/getTransactionMetrics", "{}"),
      ) as Record<string, { used: number }>;
      used = ["databaseQueries", "documentsRead", "documentsWritten", "functionsScheduled"].reduce(
        (sum, key) => sum + (metrics[key]?.used ?? 0),
        0,
      );
    } catch {
      return null;
    }
    if (!current || current.snapshot !== snapshot || used === opened.queries) {
      const tx: LedgerTransaction = {
        seq: transactions.length,
        functions: [],
        component: null,
        ranges: [],
        reads: [],
        writes: [],
      };
      transactions.push(tx);
      current = { tx, snapshot, seen: new Map() };
    }
    current.tx.ranges.push(...opened.ranges);
    return current;
  };
  const name = async (tx: LedgerTransaction) => {
    try {
      const meta = JSON.parse(await original.asyncSyscall("1.0/getFunctionMetadata", "{}")) as {
        name?: string;
        componentPath?: string;
      };
      if (tx.component === null && meta.name) tx.component = meta.componentPath ?? "";
      if (meta.name && tx.functions.at(-1) !== meta.name && !tx.functions.includes(meta.name))
        tx.functions.push(meta.name);
    } catch {
      // Outside a function (`t.run` has none).
    }
  };
  const read = (state: State, doc: Json | null) => {
    if (!doc || typeof doc._id !== "string") return;
    state.tx.reads.push(doc._id);
    state.seen.set(doc._id, doc);
  };

  const wrapper: Syscalls = {
    syscall(op, args) {
      const result = original.syscall(op, args);
      if (op === "1.0/queryStream" && recording) {
        // Placed with the next database call, which tells which transaction opened it.
        pending.queries++;
        const source = (JSON.parse(args) as { query: { source: Json } }).query.source;
        if (source.type === "IndexRange") {
          const [table, index] = String(source.indexName).split(".") as [string, string];
          const eq = ((source.range as Json[] | undefined) ?? [])
            .filter((r) => r.type === "Eq")
            .map((r) => r.value);
          pending.ranges.push({ table, index, eq });
        } else if (source.type === "FullTableScan")
          pending.ranges.push({ table: String(source.tableName), index: "*", eq: [] });
      }
      return result;
    },
    async asyncSyscall(op, args) {
      const state = [
        "1.0/get",
        "1.0/queryStreamNext",
        "1.0/queryPage",
        "1.0/insert",
        "1.0/shallowMerge",
        "1.0/replace",
        "1.0/remove",
      ].includes(op)
        ? await place()
        : null;
      if (state) await name(state.tx);
      const parsed = state ? (JSON.parse(args) as Json) : {};
      const before =
        state && typeof parsed.id === "string" ? (state.seen.get(parsed.id) ?? null) : null;
      const result = await original.asyncSyscall(op, args);
      if (!state) return result;
      switch (op) {
        case "1.0/get":
          read(state, JSON.parse(result) as Json | null);
          break;
        case "1.0/queryStreamNext":
          read(state, (JSON.parse(result) as { value: Json | null }).value);
          break;
        case "1.0/queryPage": {
          const source = (parsed.query as { source: Json }).source;
          if (source.type === "IndexRange") {
            const [table, index] = String(source.indexName).split(".") as [string, string];
            state.tx.ranges.push({ table, index, eq: [] }); // A page: a range, not one row.
          } else if (source.type === "FullTableScan")
            state.tx.ranges.push({ table: String(source.tableName), index: "*", eq: [] });
          for (const doc of (JSON.parse(result) as { page: Json[] }).page) read(state, doc);
          break;
        }
        case "1.0/insert": {
          const id = (JSON.parse(result) as { _id: string })._id;
          const doc = { ...(parsed.value as Json), _id: id };
          state.seen.set(id, doc);
          state.tx.writes.push({
            op: "insert",
            table: tableOf(id),
            id,
            changed: Object.keys(parsed.value as Json),
            doc,
            before: null,
          });
          break;
        }
        case "1.0/shallowMerge":
        case "1.0/replace": {
          const id = String(parsed.id);
          const value = parsed.value as Json;
          const prior = before ?? {};
          const doc: Json =
            op === "1.0/replace"
              ? { ...value, _id: id, _creationTime: prior._creationTime }
              : { ...prior, ...value };
          const keys = new Set([
            ...Object.keys(value),
            ...(op === "1.0/replace" ? Object.keys(prior) : []),
          ]);
          const changed = [...keys].filter(
            (k) => k !== "_id" && k !== "_creationTime" && !same(prior[k], doc[k]),
          );
          if (!before) state.tx.reads.push(id); // The syscall reads it before writing.
          state.seen.set(id, doc);
          state.tx.writes.push({
            op: op === "1.0/replace" ? "replace" : "patch",
            table: tableOf(id),
            id,
            changed,
            doc,
            before,
          });
          break;
        }
        case "1.0/remove": {
          const id = String(parsed.id);
          state.tx.writes.push({
            op: "delete",
            table: tableOf(id),
            id,
            changed: ["*"],
            doc: before,
            before,
          });
          state.seen.delete(id);
          break;
        }
      }
      return result;
    },
    jsSyscall: (op, args) => original.jsSyscall(op, args),
  };
  host.Convex = {
    get syscall() {
      return wrapper.syscall;
    },
    get asyncSyscall() {
      return wrapper.asyncSyscall;
    },
    get jsSyscall() {
      return wrapper.jsSyscall;
    },
  };
  const stop = () => {
    recording = false;
    host.Convex = original;
  };
  return {
    transactions,
    /** Drops what was recorded so far, for a phase that should not count (setup). */
    reset() {
      transactions.length = 0;
      current = null;
    },
    stop,
    [Symbol.dispose]: stop,
  };
}
export type TransactionLedger = ReturnType<typeof transactionLedger>;

/**
 * The conflict surface of one table whose rows are identified by `fields` (an index's equality
 * prefix): for each row key, which transactions read it (by range or by id) and which wrote it.
 */
export function rowSurface(
  transactions: LedgerTransaction[],
  table: string,
  fields: string[],
  index: string,
) {
  const keyOf = (doc: Json | null) =>
    doc ? JSON.stringify(fields.map((f) => doc[f] ?? null)) : null;
  const idKey = new Map<string, string>();
  for (const tx of transactions)
    for (const w of tx.writes) {
      const k = w.table === table ? keyOf(w.doc) : null;
      if (k) idKey.set(w.id, k);
    }
  type Row = {
    key: string;
    readers: Set<number>;
    writers: Set<number>;
    writes: number;
    zeroDeltaWrites: number;
  };
  const rows = new Map<string, Row>();
  const row = (key: string) => {
    let r = rows.get(key);
    if (!r) {
      r = { key, readers: new Set(), writers: new Set(), writes: 0, zeroDeltaWrites: 0 };
      rows.set(key, r);
    }
    return r;
  };
  /** Per transaction: writes to the same row beyond the first. */
  let repeatedWrites = 0;
  let rangeReads = 0;
  for (const tx of transactions) {
    for (const range of tx.ranges)
      if (range.table === table && range.index === index && range.eq.length === fields.length) {
        rangeReads++;
        row(JSON.stringify(range.eq)).readers.add(tx.seq);
      }
    const written = new Map<string, number>();
    for (const w of tx.writes) {
      if (w.table !== table) continue;
      const key = idKey.get(w.id) ?? keyOf(w.doc);
      if (!key) continue;
      const r = row(key);
      r.writers.add(tx.seq);
      r.writes++;
      if (w.op === "patch" && w.changed.every((f) => f === "updatedAt")) r.zeroDeltaWrites++;
      written.set(key, (written.get(key) ?? 0) + 1);
    }
    for (const n of written.values()) repeatedWrites += n - 1;
  }
  return {
    rangeReads,
    repeatedWrites,
    rows: [...rows.values()].map((r) => ({
      key: r.key,
      readers: r.readers.size,
      writers: r.writers.size,
      writes: r.writes,
      zeroDeltaWrites: r.zeroDeltaWrites,
    })),
  };
}

/** Transactions per outermost function, and how many of them touched `table`. */
/** Transactions of the app's own functions, without those of its components. */
export const appTransactions = (transactions: LedgerTransaction[]) =>
  transactions.filter((tx) => tx.component === "");

export function transactionsByFunction(transactions: LedgerTransaction[], table?: string) {
  const out: Record<string, { transactions: number; touching: number; writes: number }> = {};
  for (const tx of transactions) {
    const name = tx.functions[0] ?? "(test)";
    const entry = (out[name] ??= { transactions: 0, touching: 0, writes: 0 });
    entry.transactions++;
    if (!table) continue;
    const writes = tx.writes.filter((w) => w.table === table).length;
    const touched =
      writes > 0 ||
      tx.ranges.some((r) => r.table === table) ||
      tx.reads.some((id) => tableOf(id) === table);
    if (touched) entry.touching++;
    entry.writes += writes;
  }
  return out;
}
