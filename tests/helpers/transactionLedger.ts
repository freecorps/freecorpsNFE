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
 * The ledger wraps the `Convex` global that convex-test installs and records the database
 * syscalls. Each call goes through in the same tick, with its result untouched; the ledger reads
 * the snapshot, the usage counters and the function metadata in that same tick and does its
 * bookkeeping afterwards, in call order. `finish` (or `flush`) waits for that bookkeeping.
 *
 * One database. The global serves every convex-test instance of the process, and a test file can
 * leave scheduled functions of its own instance running into the next file of the worker (#1193).
 * The ledger records only the instance of the `t` it was given; the others pass through.
 *
 * Splitting transactions. Top-level transactions are serialized and each starts with its usage
 * counters (`getTransactionMetrics`) at zero, so a database call that finds nothing counted yet,
 * besides the queries it just opened, starts a new transaction; so does a new snapshot timestamp.
 * A query or a rolled-back mutation commits nothing, so the next transaction shares its snapshot
 * and only the counters tell them apart. Nested `ctx.runQuery`/`ctx.runMutation` calls inherit
 * their parent's counters and join its transaction; after a nested mutation that threw, whose
 * rollback can leave the counters at zero, the next call on the same snapshot stays in the
 * parent's transaction. Limits:
 * - A transaction with no database call is not recorded.
 * - A transaction whose first call schedules a function, right after a query or a rollback, is
 *   joined to it.
 * - A transaction that ends right after a nested mutation threw, and commits nothing, is joined to
 *   the next one on its snapshot.
 *
 * Naming. A transaction is named after its outermost function: the caller of a nested call
 * (`1.0/runUdf`) is named before the callee, so a mutation whose first database call happens inside
 * a component (the rate limiter, a workpool) still counts as the app's. A nested call that does no
 * database work and is followed by none in its own transaction may lend its caller's name to the
 * next transaction.
 *
 * Rollbacks. A top-level mutation that throws commits nothing: the next transaction then shares
 * its snapshot, and its writes are marked `rolledBack`. The last transaction recorded is decided
 * only by `finish(t)`, which probes the snapshot after it; otherwise `rolledBack` stays null. A
 * nested mutation that throws takes its writes off the parent's counters, and the parent's next
 * database call marks the latest writes `rolledBack`; one rolled back at the very end of its
 * parent goes unnoticed. A rolled-back mutation followed by a committed transaction with no
 * database call is also missed. The summaries below skip rolled-back writes.
 *
 * Unseen documents. A patch, replace or delete of a document the transaction did not read first is
 * marked `unseen`: the ledger does not read it (that would add a read to the transaction), so it
 * does not know the version before the write. Its `doc` takes the fields it lacks from the last
 * version recorded in any transaction, for the row key; `zeroDelta` never counts it, and
 * `rowSurface` counts a write whose key stays unknown apart (`unknownKeyWrites`).
 *
 * Component tables are recorded too; their ids still name their table.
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
  /** The transaction wrote the document without reading it first: `before` is unknown. */
  unseen: boolean;
  /** Undone by a rollback of its mutation (see the module comment for what is detected). */
  rolledBack: boolean;
};
export type LedgerTransaction = {
  seq: number;
  /** Every function that ran inside the transaction, outermost first. */
  functions: string[];
  /**
   * The component of the outermost function: "" for the app, the mount path for a component,
   * `(test)` for the test's own `t.run`.
   */
  component: string | null;
  ranges: RangeRead[];
  /** Ids of every document read (by `get`, query or before a patch). */
  reads: string[];
  writes: DocWrite[];
  /** The transaction committed nothing; null while that is undecided (the last one). */
  rolledBack: boolean | null;
};

/** The `Convex` global that convex-test installs. */
export type Syscalls = {
  syscall: (op: string, args: string) => string;
  asyncSyscall: (op: string, args: string) => Promise<string>;
  jsSyscall: (op: string, args: unknown) => Promise<unknown>;
};
type Meta = { name: string; component: string };
/** The name and component of a transaction the test itself runs (`t.run`). */
const TEST = "(test)";
const DATABASE_CALLS = new Set([
  "1.0/get",
  "1.0/queryStreamNext",
  "1.0/queryPage",
  "1.0/insert",
  "1.0/shallowMerge",
  "1.0/replace",
  "1.0/remove",
]);
/** The convex-test global under each installed ledger, for ledgers that nest. */
const bases = new WeakMap<Syscalls, Syscalls>();
/** Any accessor of a convex-test instance: `platformTest()` or a client derived from it. */
type Instance = {
  finishAllScheduledFunctions: (advanceTimers: () => void) => Promise<void>;
};
/**
 * The syscalls of the instance behind `t`, which identify it: convex-test makes one set per
 * instance and exposes them only inside its context. The callback runs there, synchronously and
 * before anything else, and its throw ends the call with no function run and no timer advanced.
 */
function syscallsOf(t: Instance, base: Syscalls) {
  const done = new Error("convex-test instance found");
  let found: Syscalls["asyncSyscall"] | undefined;
  t.finishAllScheduledFunctions(() => {
    found = base.asyncSyscall;
    throw done;
  }).catch((error: unknown) => {
    if (error !== done) throw error;
  });
  if (!found) throw new Error("convex-test no longer exposes its instance");
  return found;
}
/**
 * Whether the call being made comes from `t`'s database, asked synchronously inside a wrapper of
 * `installed`, the global it replaces. Every wrapper of that global needs it: the global serves
 * all the databases of the process (#1193, #1243). A wrapper that is not a ledger exposes
 * `installed`'s `asyncSyscall` through a getter, so a ledger over it still tells the databases
 * apart, as long as no other ledger is below the wrapper.
 */
export function callsFrom(t: Instance, installed: Syscalls) {
  const base = bases.get(installed) ?? installed;
  const instance = syscallsOf(t, base);
  return () => base.asyncSyscall === instance;
}
const tableOf = (id: string) => id.replace(/^[0-9]+/, "");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const live = (w: DocWrite) => !w.rolledBack;

/**
 * Starts recording the transactions of `t`'s database. `finish(t)` stops, waits for the
 * bookkeeping and decides the last transaction.
 */
export function transactionLedger(t: Instance) {
  const host = globalThis as unknown as { Convex: Syscalls };
  const original = host.Convex;
  if (!original) throw new Error("transactionLedger: create the convex-test instance first");
  const base = bases.get(original) ?? original;
  const ours = callsFrom(t, original);
  const transactions: LedgerTransaction[] = [];
  type State = { tx: LedgerTransaction; snapshot: string; seen: Map<string, Json> };
  let current: State | null = null;
  type Opened = {
    queries: number;
    ranges: RangeRead[];
    callers: Promise<Meta | null>[];
    /** A nested call threw since the last database call, on this snapshot. */
    nestedFailure: string | null;
  };
  /** Queries opened and nested calls made since the last database call. */
  let pending: Opened = { queries: 0, ranges: [], callers: [], nestedFailure: null };
  let recording = true;
  let chain: Promise<void> = Promise.resolve();
  const failures: unknown[] = [];
  /** The last version of each document recorded in any transaction, for unseen writes' keys. */
  // Keyed by id alone: ids of two component databases can collide, but only for unseen writes there.
  const known = new Map<string, Json>();

  /**
   * Reads the calling function's metadata now; resolves to null outside a function. The test's
   * own `t.run`, which convex-test names `custom`, is `(test)`, outside the app.
   */
  const metadataNow = (): Promise<Meta | null> =>
    original.asyncSyscall("1.0/getFunctionMetadata", "{}").then(
      (raw) => {
        const meta = JSON.parse(raw) as { name?: string; componentPath?: string };
        if (meta.name === "custom") return { name: TEST, component: TEST };
        return meta.name ? { name: meta.name, component: meta.componentPath ?? "" } : null;
      },
      () => null,
    );
  const named = (tx: LedgerTransaction, meta: Meta | null) => {
    if (!meta || tx.functions.includes(meta.name)) return;
    if (tx.component === null) tx.component = meta.component;
    tx.functions.push(meta.name);
  };
  const markRolledBack = (writes: DocWrite[]) => {
    for (const w of writes) w.rolledBack = true;
  };
  const read = (state: State, doc: Json | null) => {
    if (!doc || typeof doc._id !== "string") return;
    state.tx.reads.push(doc._id);
    state.seen.set(doc._id, doc);
    known.set(doc._id, doc);
  };

  /** Places a database call in its transaction, from what was read when it was made. */
  const place = (
    snapshot: string,
    used: number,
    written: number,
    opened: Opened,
    metas: (Meta | null)[],
  ) => {
    const fresh =
      !current ||
      current.snapshot !== snapshot ||
      (used === opened.queries && opened.nestedFailure !== snapshot);
    if (fresh) {
      // The same snapshot after a transaction with writes: that one committed nothing.
      if (current)
        current.tx.rolledBack = current.snapshot === snapshot && current.tx.writes.some(live);
      if (current?.tx.rolledBack) markRolledBack(current.tx.writes);
      const tx: LedgerTransaction = {
        seq: transactions.length,
        functions: [],
        component: null,
        ranges: [],
        reads: [],
        writes: [],
        rolledBack: null,
      };
      transactions.push(tx);
      current = { tx, snapshot, seen: new Map() };
    } else {
      // A nested mutation that threw took its writes off the counters.
      const kept = current!.tx.writes.filter(live);
      if (written < kept.length) markRolledBack(kept.slice(written));
    }
    for (const meta of metas) named(current!.tx, meta);
    current!.tx.ranges.push(...opened.ranges);
    return current!;
  };

  const record = async (
    op: string,
    parsed: Json,
    snapshot: string,
    metrics: Promise<string | null>,
    meta: Promise<Meta | null>,
    opened: Opened,
    result: Promise<string>,
  ) => {
    const raw = await metrics;
    if (raw === null) return;
    const counters = JSON.parse(raw) as Record<string, { used: number }>;
    const used = [
      "databaseQueries",
      "documentsRead",
      "documentsWritten",
      "functionsScheduled",
    ].reduce((sum, key) => sum + (counters[key]?.used ?? 0), 0);
    const callers = await Promise.all(opened.callers);
    const state = place(snapshot, used, counters.documentsWritten?.used ?? 0, opened, [
      ...callers,
      await meta,
    ]);
    const before = typeof parsed.id === "string" ? (state.seen.get(parsed.id) ?? null) : null;
    let output: string;
    try {
      output = await result;
    } catch {
      return; // The call failed: it read or wrote nothing the ledger can name.
    }
    switch (op) {
      case "1.0/get":
        read(state, JSON.parse(output) as Json | null);
        break;
      case "1.0/queryStreamNext":
        read(state, (JSON.parse(output) as { value: Json | null }).value);
        break;
      case "1.0/queryPage": {
        const source = (parsed.query as { source: Json }).source;
        if (source.type === "IndexRange") {
          const [table, index] = String(source.indexName).split(".") as [string, string];
          state.tx.ranges.push({ table, index, eq: [] }); // A page: a range, not one row.
        } else if (source.type === "FullTableScan")
          state.tx.ranges.push({ table: String(source.tableName), index: "*", eq: [] });
        for (const doc of (JSON.parse(output) as { page: Json[] }).page) read(state, doc);
        break;
      }
      case "1.0/insert": {
        const id = (JSON.parse(output) as { _id: string })._id;
        const doc = { ...(parsed.value as Json), _id: id };
        state.seen.set(id, doc);
        known.set(id, doc);
        state.tx.writes.push({
          op: "insert",
          table: tableOf(id),
          id,
          changed: Object.keys(parsed.value as Json),
          doc,
          before: null,
          unseen: false,
          rolledBack: false,
        });
        break;
      }
      case "1.0/shallowMerge":
      case "1.0/replace": {
        const id = String(parsed.id);
        const value = parsed.value as Json;
        // Unseen: the fields the write lacks come from the last version recorded anywhere.
        const prior = before ?? known.get(id) ?? {};
        const doc: Json =
          op === "1.0/replace"
            ? { ...value, _id: id, _creationTime: prior._creationTime }
            : { ...prior, ...value };
        const keys = new Set([
          ...Object.keys(value),
          ...(op === "1.0/replace" ? Object.keys(prior) : []),
        ]);
        const changed = before
          ? [...keys].filter((k) => k !== "_id" && k !== "_creationTime" && !same(prior[k], doc[k]))
          : [...keys].filter((k) => k !== "_id" && k !== "_creationTime");
        if (!before) state.tx.reads.push(id); // The syscall reads it before writing.
        state.seen.set(id, doc);
        known.set(id, doc);
        state.tx.writes.push({
          op: op === "1.0/replace" ? "replace" : "patch",
          table: tableOf(id),
          id,
          changed,
          doc,
          before,
          unseen: !before,
          rolledBack: false,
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
          doc: before ?? known.get(id) ?? null,
          before,
          unseen: !before,
          rolledBack: false,
        });
        state.seen.delete(id);
        known.delete(id);
        break;
      }
    }
  };

  const wrapper: Syscalls = {
    syscall(op, args) {
      const result = original.syscall(op, args);
      if (op === "1.0/queryStream" && recording && ours()) {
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
    asyncSyscall(op, args) {
      if (!recording || !ours()) return original.asyncSyscall(op, args);
      if (op === "1.0/runUdf") {
        pending.callers.push(metadataNow());
        let snapshot: string | null = null;
        try {
          snapshot = original.syscall("1.0/getSnapshotTs", "{}");
        } catch {
          // Outside a transaction.
        }
        const result = original.asyncSyscall(op, args);
        // Runs before the caller's own handler, which was attached after this one.
        result.catch(() => {
          if (snapshot !== null) pending.nestedFailure = snapshot;
        });
        return result;
      }
      if (!DATABASE_CALLS.has(op)) return original.asyncSyscall(op, args);
      const opened = pending;
      pending = { queries: 0, ranges: [], callers: [], nestedFailure: null };
      let snapshot: string;
      try {
        snapshot = original.syscall("1.0/getSnapshotTs", "{}");
      } catch {
        return original.asyncSyscall(op, args); // Outside a transaction.
      }
      // Everything read in this tick, before the call itself, so the call runs exactly when it
      // would without the ledger.
      const metrics = original.asyncSyscall("1.0/getTransactionMetrics", "{}").catch(() => null);
      const meta = metadataNow();
      const result = original.asyncSyscall(op, args);
      const parsed = JSON.parse(args) as Json;
      chain = chain
        .then(() => record(op, parsed, snapshot, metrics, meta, opened, result))
        .catch((error: unknown) => {
          failures.push(error);
        });
      return result;
    },
    jsSyscall: (op, args) => original.jsSyscall(op, args),
  };
  const installed: Syscalls = {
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
  // Ledgers nest; stopped out of order, the outer one's wrapper stays installed, passing through.
  bases.set(installed, base);
  host.Convex = installed;

  /** Stops recording; safe to repeat, and leaves alone a global someone else installed since. */
  const stop = () => {
    recording = false;
    if (host.Convex === installed) host.Convex = original;
  };
  /** Waits for the bookkeeping of every call made while recording. */
  const flush = async () => {
    await chain;
    if (failures.length)
      throw new Error("transactionLedger: bookkeeping failed", { cause: failures[0] });
    return transactions;
  };
  return {
    transactions,
    stop,
    flush,
    /**
     * Stops, waits for the bookkeeping and, with the test's `t`, decides whether the last
     * transaction committed: a probe transaction after it sees a new snapshot only if it did.
     */
    async finish(t?: { run: (fn: () => Promise<string>) => Promise<string> }) {
      stop();
      await flush();
      if (t && current) {
        const last = current;
        const snapshot = await t.run(async () => original.syscall("1.0/getSnapshotTs", "{}"));
        last.tx.rolledBack = snapshot === last.snapshot && last.tx.writes.some(live);
        if (last.tx.rolledBack) markRolledBack(last.tx.writes);
      }
      return transactions;
    },
    [Symbol.dispose]: stop,
  };
}
export type TransactionLedger = ReturnType<typeof transactionLedger>;

/**
 * Whether a write moved nothing: with `fields`, every one of them keeps its value (an insert
 * counts from zero); without, a patch that changes at most `updatedAt`.
 */
export function zeroDelta(w: DocWrite, fields?: readonly string[]) {
  if (w.unseen) return false; // The version before it is unknown.
  if (!fields) return w.op === "patch" && w.changed.every((f) => f === "updatedAt");
  if (w.op === "delete" || !w.doc) return false;
  return fields.every((f) => Number(w.doc![f] ?? 0) - Number((w.before ?? {})[f] ?? 0) === 0);
}

/**
 * The conflict surface of one table whose rows are identified by `fields` (an index's equality
 * prefix): for each row key, which transactions wrote it and which read it through a range of
 * `index` fixed on every field. Reads by id, ranges on a prefix of the key, scans and paginated
 * queries are not counted as readers. `values` are the fields a zero-delta write leaves unchanged
 * (`zeroDelta`).
 */
export function rowSurface(
  transactions: LedgerTransaction[],
  table: string,
  fields: string[],
  index: string,
  values?: readonly string[],
) {
  const keyOf = (doc: Json | null) =>
    doc && fields.every((f) => doc[f] !== undefined)
      ? JSON.stringify(fields.map((f) => doc[f]))
      : null;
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
  /** Writes of an unseen document whose row no recorded version names. */
  let unknownKeyWrites = 0;
  for (const tx of transactions) {
    for (const range of tx.ranges)
      if (range.table === table && range.index === index && range.eq.length === fields.length) {
        rangeReads++;
        row(JSON.stringify(range.eq)).readers.add(tx.seq);
      }
    const written = new Map<string, number>();
    for (const w of tx.writes.filter(live)) {
      if (w.table !== table) continue;
      const key = idKey.get(w.id) ?? keyOf(w.doc);
      if (!key) {
        unknownKeyWrites++;
        continue;
      }
      const r = row(key);
      r.writers.add(tx.seq);
      r.writes++;
      if (zeroDelta(w, values)) r.zeroDeltaWrites++;
      written.set(key, (written.get(key) ?? 0) + 1);
    }
    for (const n of written.values()) repeatedWrites += n - 1;
  }
  return {
    rangeReads,
    repeatedWrites,
    unknownKeyWrites,
    rows: [...rows.values()].map((r) => ({
      key: r.key,
      readers: r.readers.size,
      writers: r.writers.size,
      writes: r.writes,
      zeroDeltaWrites: r.zeroDeltaWrites,
    })),
  };
}

/**
 * Whether the transaction touched `table`: a committed write, an index range or a read by id.
 * Every summary uses this one definition.
 */
export const touches = (tx: LedgerTransaction, table: string) =>
  tx.writes.some((w) => live(w) && w.table === table) ||
  tx.ranges.some((r) => r.table === table) ||
  tx.reads.some((id) => tableOf(id) === table);

/** Transactions of the app's own functions, without those of its components. */
export const appTransactions = (transactions: LedgerTransaction[]) =>
  transactions.filter((tx) => tx.component === "");

/** Transactions per outermost function, and how many of them touched `table`. */
export function transactionsByFunction(transactions: LedgerTransaction[], table?: string) {
  const out: Record<string, { transactions: number; touching: number; writes: number }> = {};
  for (const tx of transactions) {
    const name = tx.functions[0] ?? TEST;
    const entry = (out[name] ??= { transactions: 0, touching: 0, writes: 0 });
    entry.transactions++;
    if (!table) continue;
    const writes = tx.writes.filter((w) => live(w) && w.table === table).length;
    if (touches(tx, table)) entry.touching++;
    entry.writes += writes;
  }
  return out;
}
