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
  "cTribMunAtSefin",
  "cPaisPrestacaoFromTaker",
  "cPaisResultOmitted",
  "ibsCIndOp",
  "ibsCst",
  "ibsCClassTrib",
  "approxTaxFederal",
  "approxTaxState",
  "approxTaxMunicipal",
  "mdPrestacao",
  "vincPrest",
  "mecAFComexP",
  "mecAFComexT",
  "movTempBens",
  "mdic",
  "pisCofinsCst",
  "pisCofinsRetention",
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
    formerSimples: "text",
    regEspTrib: "choice",
    dpsSeries: "text",
    campinasDpsSeries: "text",
    exchangeQuote: "text",
    exchangeRounding: "text",
    exchangeReference: "text",
    activities: { list: nfseActivity },
  },
  // Short forms of the organization (#673): free text the person typed, never a secret.
  "project-create": { name: "text", externalReference: "text" },
  // `referenceEdited` is 1 once the person typed the reference, 0 while it follows the name.
  "connect-project": { name: "text", externalReference: "text", referenceEdited: "choice" },
  "project-name": { name: "text" },
  "organization-name": { name: "text" },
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
  /** What else tells two drafts of the same form apart, such as the project being renamed. */
  subject?: string;
};
/**
 * Scope of a form of the organization itself, outside any company: the membership and, when the
 * form edits one record (a project), its id. A role change still leaves the draft unreachable.
 */
export function organizationDraftScope(
  org: { id: string; membershipId: string; membershipVersion: number },
  subject = "",
): DraftScope {
  return {
    membershipId: org.membershipId,
    membershipVersion: org.membershipVersion,
    organizationId: org.id,
    companyId: "",
    accessVersion: "",
    subject,
  };
}
/**
 * Version of a record the server keeps without one for the form (an organization's name) or
 * whose version also moves for fields outside the form (a project's state): the saved text
 * itself, digested (FNV-1a). Another session's change to that text is then a conflict, and a
 * change elsewhere in the record is not.
 */
export function textVersion(text: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++)
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return hash >>> 0;
}
/**
 * `saving`: a save of this draft is in flight, possibly from a form that already unmounted (a
 * drop during the save). `saved`: it succeeded; the version it created is the person's own, not
 * a conflict, and there is nothing to recover.
 */
type Status = "editing" | "saving" | "saved";
type Entry = {
  baseVersion: number;
  base: unknown;
  mine: unknown;
  status: Status;
  /** Why the last save failed, for a form that remounted before the answer came. */
  failure?: string;
};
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
    scope.subject ?? "",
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
/**
 * The company is no longer open to this person: its drafts go and open forms stop writing. The
 * generation is global, so a form of another company open at that moment stops writing too; the
 * console shows one company at a time, and such a form only loses recovery until it remounts.
 */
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
  return writable(lease) && pending(entries.get(lease.key)?.entry);
}
/** An entry that still holds something to recover (not a save that already succeeded). */
const pending = (entry: Entry | undefined) => !!entry && entry.status !== "saved";
/** Whether this tab holds any unsaved draft, for the reconnecting notice. */
export function useHasDrafts() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => [...entries.values()].some((item) => pending(item.entry)),
  );
}

function store(lease: Lease, entry: Entry | null) {
  if (!writable(lease)) return;
  const had = entries.has(lease.key);
  if (entry) entries.set(lease.key, { owner: lease.owner, companyId: lease.companyId, entry });
  else entries.delete(lease.key);
  if (had !== !!entry) emit();
}
/**
 * Moves a save's status by key, even after the form that started it unmounted: the save's answer
 * must reach the draft wherever it is. Never after a discard (another generation), and only from
 * the status `from`, so it never revives a draft or touches one that moved on.
 */
function settle(lease: Lease, from: Status[], to: Status, failure?: string) {
  const item = entries.get(lease.key);
  if (lease.epoch !== epoch || !item || !from.includes(item.entry.status)) return;
  item.entry = { ...item.entry, status: to, failure };
  emit();
}
const statusOf = (lease: Lease) => entries.get(lease.key)?.entry.status;
const failureOf = (lease: Lease) => entries.get(lease.key)?.entry.failure;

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
 * `baseVersion`, wrapped in `submitting` and `saved` or `failed`, and calls `close` when the
 * person cancels.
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
  const fresh = (): DraftState<Values> => ({
    baseVersion: server.version,
    base: server.values,
    mine: server.values,
    conflict: null,
  });
  const [initial] = useState(() => {
    const kept = writable(lease) ? entries.get(lease.key)?.entry : undefined;
    if (!kept || kept.status === "saved")
      return { state: fresh(), restored: false, seen: server.version };
    // What was stored came from this same form, typed as `Values`, and passed `sanitize`.
    const stored: DraftState<Values> = {
      baseVersion: kept.baseVersion,
      base: kept.base as Values,
      mine: kept.mine as Values,
      conflict: null,
    };
    // A save still in flight: a newer version may be its own echo, so it waits for the answer.
    if (kept.status === "saving") return { state: stored, restored: true, seen: kept.baseVersion };
    const state = reconcile(stored, server, same);
    return {
      state,
      restored: !same(state.base, state.mine) || !!state.conflict,
      seen: server.version,
    };
  });
  const [state, setState] = useState(initial.state);
  const [restored, setRestored] = useState(initial.restored);
  const [seen, setSeen] = useState(initial.seen);
  // A send from this very form shows its own failure; `failure` is for a send from before a drop.
  const [sentHere, setSentHere] = useState(false);
  const status = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => statusOf(lease),
  );
  const failure = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => failureOf(lease),
  );
  // A save that succeeded leaves nothing recovered on screen, even when it created no version
  // (the server found nothing to change after normalizing).
  const [settled, setSettled] = useState(status);
  if (settled !== status) {
    setSettled(status);
    if (status === "saved") {
      setSeen(server.version);
      setState(fresh());
      setRestored(false);
    }
  }
  // A newer version waits while a save of this draft is in flight. Once it succeeded, the
  // version is the person's own (the server may have normalized it): follow it, no conflict.
  else if (seen !== server.version && status !== "saving") {
    setSeen(server.version);
    if (status === "saved") {
      setState(fresh());
      setRestored(false);
    } else setState(reconcile(state, server, same));
  }
  // Closed when the form unmounts (disconnect, cancel, another page): late events write nothing.
  useEffect(() => {
    closed.delete(lease);
    return () => {
      closed.add(lease);
    };
  }, [lease]);
  // A saved draft has nothing left to recover.
  useEffect(() => {
    if (status === "saved") store(lease, null);
  }, [status, lease]);
  function keep(next: DraftState<Values>) {
    setState(next);
    const base = sanitize(form, next.base),
      mine = sanitize(form, next.mine);
    store(
      lease,
      base && mine && !same(next.base, next.mine)
        ? {
            baseVersion: next.baseVersion,
            base,
            mine,
            status: statusOf(lease) === "saving" ? "saving" : "editing",
          }
        : null,
    );
  }
  return {
    values: state.mine,
    baseVersion: state.baseVersion,
    conflict: state.conflict,
    /** The form opened with edits recovered from before a reconnect. */
    restored,
    /** Why a save sent before a reconnect failed; editing the draft clears it. */
    failure: sentHere ? undefined : failure,
    /** A save of these edits is in flight (maybe from before a reconnect): wait for its answer. */
    saving: status === "saving",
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
    /** Right before the mutation: the save's answer reaches the draft even after an unmount. */
    submitting: () => {
      setSentHere(true);
      settle(lease, ["editing"], "saving");
    },
    /** The mutation succeeded: the draft is done, wherever the form is now. */
    saved: () => {
      settle(lease, ["saving"], "saved");
    },
    /** The mutation failed: the draft is the person's again, and a newer version is a conflict. */
    failed: (failure?: string) => {
      settle(lease, ["saving"], "editing", failure);
    },
    /** The person cancelled: nothing to recover. */
    close: () => {
      store(lease, null);
    },
  };
}

/**
 * Sends a draft's save and settles the draft with the answer, wherever the form is by then: a
 * drop that unmounts the form during the send leaves the draft waiting, never editable, so the
 * person cannot send it twice before the first answer. The answer arrives once (the Convex client
 * resends a mutation the drop interrupted, and the mutations behind these forms converge on one
 * effect); a failure gives the draft back to the person.
 */
export async function sendDraft<T>(
  draft: { submitting: () => void; saved: () => void; failed: (failure?: string) => void },
  send: () => Promise<T>,
  /** The failure as the form shows it, kept for the form that remounts before the answer. */
  describe: (error: unknown) => string,
) {
  draft.submitting();
  try {
    const result = await send();
    draft.saved();
    return result;
  } catch (error) {
    draft.failed(describe(error));
    throw error;
  }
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
