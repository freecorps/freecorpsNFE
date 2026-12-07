import { useEffect, useState, useSyncExternalStore } from "react";

// Unsaved edits of the organization's forms, kept in this tab's memory only (#31). A disconnect
// unmounts every form to revalidate access (docs/desenvolvimento/frontend.md, "Rascunhos
// recuperáveis"); what the person typed comes back once the server confirms the organization and
// the company again and the form mounts. Nothing here goes to localStorage, sessionStorage,
// IndexedDB, the URL or the server, and a full page load forgets it.
//
// What may enter is declared per form below: field by field, with its kind. A form whose values
// have any other field does not compile, and `sanitize` drops at runtime whatever the allowlist
// does not name, so a password, certificate, API key, webhook secret or token can only reach the
// store if someone adds it to an allowlist (`form-drafts.test.ts` refuses names like those).

/** `text` is a string, `choice` a number; a group is an object of strings, a list an array of them. */
type FieldSpec =
  | "text"
  | "choice"
  | { readonly group: readonly string[] }
  | { readonly list: readonly string[] };

const companyAddress = [
  "street",
  "number",
  "complement",
  "district",
  "city",
  "state",
  "postalCode",
] as const;
const nfseActivity = [
  "code",
  "label",
  "cnae",
  "lc116Item",
  "cTribNac",
  "nbs",
  "cTribMun",
  "ibsCIndOp",
  "ibsCst",
  "ibsCClassTrib",
  "description",
] as const;

/** The forms whose drafts survive a reconnect, and the only fields each one may keep. */
export const draftAllowlists = {
  "company-registration": { name: "text", address: { group: companyAddress } },
  "nfse-profile": {
    municipalRegistration: "text",
    issuerEmail: "text",
    municipalityCode: "text",
    opSimpNac: "choice",
    regApTribSN: "choice",
    regEspTrib: "choice",
    dpsSeries: "text",
    campinasDpsSeries: "text",
    activities: { list: nfseActivity },
  },
} as const satisfies Record<string, Record<string, FieldSpec>>;

export type DraftForm = keyof typeof draftAllowlists;
type ValueOf<S> = S extends "text"
  ? string
  : S extends "choice"
    ? number
    : S extends { group: readonly (infer K extends string)[] }
      ? { [P in K]: string }
      : S extends { list: readonly (infer K extends string)[] }
        ? Array<{ [P in K]: string }>
        : never;
/** The shape the allowlist of `F` accepts. */
export type DraftValues<F extends DraftForm> = {
  -readonly [K in keyof (typeof draftAllowlists)[F]]: ValueOf<(typeof draftAllowlists)[F][K]>;
};
/** Refuses, at compile time, values of a form `F` with a field its allowlist lacks. */
type OnlyAllowed<F extends DraftForm, V> = [Exclude<keyof V, keyof DraftValues<F>>] extends [never]
  ? unknown
  : never;

function stringsOf(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  const result: Record<string, string> = {};
  for (const key of keys) {
    if (typeof source[key] !== "string") return null;
    result[key] = source[key];
  }
  return result;
}
/**
 * Copies only the fields the allowlist of `form` names, each of its declared kind. Anything else
 * (an undeclared field, a value of another kind) stays out; a declared field that does not match
 * makes the whole draft unrecoverable rather than half of it.
 */
export function sanitize<F extends DraftForm>(form: F, values: unknown): DraftValues<F> | null {
  if (!values || typeof values !== "object") return null;
  const source = values as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(draftAllowlists[form]) as Array<[string, FieldSpec]>) {
    const value = source[key];
    if (spec === "text") {
      if (typeof value !== "string") return null;
      result[key] = value;
    } else if (spec === "choice") {
      if (typeof value !== "number" || !Number.isFinite(value)) return null;
      result[key] = value;
    } else if ("group" in spec) {
      const group = stringsOf(value, spec.group);
      if (!group) return null;
      result[key] = group;
    } else {
      if (!Array.isArray(value)) return null;
      const items = value.map((item) => stringsOf(item, spec.list));
      if (items.some((item) => !item)) return null;
      result[key] = items;
    }
  }
  // The result has exactly the allowlist's keys, each checked above for its declared kind.
  return result as DraftValues<F>;
}

/**
 * Whose draft it is: the membership (one person in one organization) and its version, the
 * company and its access version. A new membership or access version (a role or grant changed)
 * leaves the previous drafts unreachable; `claimDrafts` and `discardCompanyDrafts` drop them.
 */
export type DraftScope = {
  membershipId: string;
  membershipVersion: number;
  organizationId: string;
  companyId: string;
  /** Opaque: changes whenever the company access of this person changes. */
  accessVersion: string;
};
type Entry = { baseVersion: number; base: unknown; mine: unknown };
type Lease = { key: string; owner: string; companyId: string; epoch: number };

const entries = new Map<string, { owner: string; companyId: string; entry: Entry }>();
const listeners = new Set<() => void>();
/** Raised by every discard; a lease opened before it writes nothing (late events, old forms). */
let epoch = 0;
/** The membership the organization layout last authorized (`claimDrafts`). */
let owner: string | null = null;
/** Leases of unmounted forms. */
const closed = new WeakSet<Lease>();

const ownerOf = (scope: Pick<DraftScope, "membershipId" | "membershipVersion">) =>
  `${scope.membershipId}:${scope.membershipVersion}`;
function leaseOf(form: DraftForm, scope: DraftScope): Lease {
  const key = JSON.stringify([
    scope.membershipId,
    scope.membershipVersion,
    scope.organizationId,
    scope.companyId,
    scope.accessVersion,
    form,
  ]);
  return { key, owner: ownerOf(scope), companyId: scope.companyId, epoch };
}
const writable = (lease: Lease) =>
  !closed.has(lease) && lease.epoch === epoch && (owner === null || owner === lease.owner);
function emit() {
  for (const listener of listeners) listener();
}
function remove(drop: (item: { owner: string; companyId: string }) => boolean) {
  let removed = false;
  for (const [key, item] of entries)
    if (drop(item)) {
      entries.delete(key);
      removed = true;
    }
  if (removed) emit();
}
/** Logout, leaving the organization, lost access: every draft goes and open forms stop writing. */
export function discardDrafts() {
  epoch++;
  owner = null;
  remove(() => true);
}
/** The company is no longer open to this person: its drafts go and open forms stop writing. */
export function discardCompanyDrafts(companyId: string) {
  epoch++;
  remove((item) => item.companyId === companyId);
}
/**
 * The organization layout claims the store for the membership the server just authorized.
 * Drafts of any other membership or version (another organization, a changed role, another
 * person in this tab) go, and their forms can no longer write; forms of this one keep writing.
 */
export function claimDrafts(scope: Pick<DraftScope, "membershipId" | "membershipVersion">) {
  owner = ownerOf(scope);
  remove((item) => item.owner !== owner);
}
/** Whether a draft of `form` waits in this scope: the form opens in edit mode to show it. */
export function hasDraft(form: DraftForm, scope: DraftScope) {
  const lease = leaseOf(form, scope);
  return writable(lease) && entries.has(lease.key);
}
/** Whether this tab holds any unsaved draft, for the reconnecting notice. */
export function useHasDrafts() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => entries.size > 0,
  );
}

function store(lease: Lease, entry: Entry | null) {
  if (!writable(lease)) return;
  const had = entries.has(lease.key);
  if (entry) entries.set(lease.key, { owner: lease.owner, companyId: lease.companyId, entry });
  else entries.delete(lease.key);
  if (had !== !!entry) emit();
}

export type DraftConflict<V> = { version: number; theirs: V };
export type DraftState<V> = {
  /** Server version the draft was started from (or rebased onto by "keep mine"). */
  baseVersion: number;
  base: V;
  mine: V;
  conflict: DraftConflict<V> | null;
};
type Same<V> = (a: V, b: V) => boolean;
/**
 * A server version arrived. Without local changes the form follows it; with changes equal to it
 * there is nothing to decide; otherwise it is a conflict the person resolves, never an overwrite.
 */
export function reconcile<V>(
  state: DraftState<V>,
  server: { version: number; values: V },
  same: Same<V>,
): DraftState<V> {
  if (server.version === state.baseVersion || server.version === state.conflict?.version)
    return state;
  if (same(state.base, state.mine) || same(state.mine, server.values))
    return {
      baseVersion: server.version,
      base: server.values,
      mine: server.values,
      conflict: null,
    };
  return { ...state, conflict: { version: server.version, theirs: server.values } };
}

/**
 * Draft of one form: what the person typed, recovered after a remount within the same scope, and
 * the conflict with a newer server version. The form submits `values` with `expectedVersion`
 * `baseVersion` and calls `close` when it saves or cancels.
 */
export function useFormDraft<F extends DraftForm, V extends DraftValues<F>>(
  form: F,
  scope: DraftScope,
  server: { version: number; values: V & OnlyAllowed<F, V> },
) {
  type Values = V;
  const same: Same<Values> = (a, b) =>
    JSON.stringify(sanitize(form, a)) === JSON.stringify(sanitize(form, b));
  const [lease] = useState(() => leaseOf(form, scope));
  const [initial] = useState(() => {
    const kept = writable(lease) ? entries.get(lease.key)?.entry : undefined;
    const fresh: DraftState<Values> = {
      baseVersion: server.version,
      base: server.values,
      mine: server.values,
      conflict: null,
    };
    if (!kept) return { state: fresh, restored: false };
    // What was stored came from this same form, typed as `Values`, and passed `sanitize`.
    const state = reconcile(
      {
        baseVersion: kept.baseVersion,
        base: kept.base as Values,
        mine: kept.mine as Values,
        conflict: null,
      },
      server,
      same,
    );
    return { state, restored: !same(state.base, state.mine) || !!state.conflict };
  });
  const [state, setState] = useState(initial.state);
  const [restored, setRestored] = useState(initial.restored);
  const [seen, setSeen] = useState(server.version);
  if (seen !== server.version) {
    setSeen(server.version);
    setState(reconcile(state, server, same));
  }
  // Closed when the form unmounts (disconnect, cancel, another page): late events write nothing.
  useEffect(() => {
    closed.delete(lease);
    return () => {
      closed.add(lease);
    };
  }, [lease]);
  function keep(next: DraftState<Values>) {
    setState(next);
    const base = sanitize(form, next.base),
      mine = sanitize(form, next.mine);
    store(
      lease,
      base && mine && !same(next.base, next.mine)
        ? { baseVersion: next.baseVersion, base, mine }
        : null,
    );
  }
  return {
    values: state.mine,
    baseVersion: state.baseVersion,
    conflict: state.conflict,
    /** The form opened with edits recovered from before a reconnect. */
    restored,
    edit: (mine: Values) => {
      keep({ ...state, mine });
    },
    /** Keeps my edits on top of the newer version: the next save expects that version. */
    keepMine: () => {
      if (!state.conflict) return;
      keep({
        baseVersion: state.conflict.version,
        base: state.conflict.theirs,
        mine: state.mine,
        conflict: null,
      });
    },
    /** Drops my edits and takes the newer version. */
    takeTheirs: () => {
      if (!state.conflict) return;
      const { version, theirs } = state.conflict;
      setRestored(false);
      keep({ baseVersion: version, base: theirs, mine: theirs, conflict: null });
    },
    /** Drops the recovered edits and starts again from the current version. */
    discard: () => {
      setRestored(false);
      keep({ baseVersion: state.baseVersion, base: state.base, mine: state.base, conflict: null });
    },
    /** The form closed (saved or cancelled): nothing to recover. */
    close: () => {
      store(lease, null);
    },
  };
}

/** Where a value sits in a form's values: a field, a group field or an item field of a list. */
export type DraftPath =
  | [field: string]
  | [field: string, key: string]
  | [field: string, index: number, key: string];
/**
 * Fields whose value differs between two versions of a form, in the allowlist's order, for the
 * conflict's comparison. A list item missing on one side reads as empty there.
 */
export function draftDifferences<F extends DraftForm>(
  form: F,
  theirs: DraftValues<F>,
  mine: DraftValues<F>,
) {
  const a = sanitize(form, theirs),
    b = sanitize(form, mine);
  const found: Array<{ path: DraftPath; theirs: string; mine: string }> = [];
  if (!a || !b) return found;
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>;
  const push = (path: DraftPath, x: unknown, y: unknown) => {
    const text = (value: unknown) =>
      typeof value === "string" || typeof value === "number" ? String(value) : "";
    const theirs = text(x),
      mine = text(y);
    if (theirs !== mine) found.push({ path, theirs, mine });
  };
  for (const [field, spec] of Object.entries(draftAllowlists[form]) as Array<[string, FieldSpec]>) {
    if (spec === "text" || spec === "choice") push([field], left[field], right[field]);
    else if ("group" in spec) {
      const x = left[field] as Record<string, string>,
        y = right[field] as Record<string, string>;
      for (const key of spec.group) push([field, key], x[key], y[key]);
    } else {
      const x = left[field] as Array<Record<string, string>>,
        y = right[field] as Array<Record<string, string>>;
      for (let index = 0; index < Math.max(x.length, y.length); index++)
        for (const key of spec.list) push([field, index, key], x[index]?.[key], y[index]?.[key]);
    }
  }
  return found;
}
