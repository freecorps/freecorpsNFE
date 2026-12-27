import { beforeEach, afterEach, expect, it, vi } from "vite-plus/test";
import { api, components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { sha256Hex } from "./lib/sha256";
import {
  loginAgain,
  platformTest,
  type PlatformTest,
  signedIn,
} from "../../tests/helpers/platform";

const contextKey = "isolated-test";
beforeEach(() => {
  for (const [key, value] of Object.entries({
    APP_ENV: "development",
    PRODUCT_ENV: "sandbox",
    FISCAL_ENV: "disabled",
    FNFE_CRONS: "off",
    EMAIL_MODE: "local",
    WEBHOOK_MODE: "disabled",
    SITE_URL: "http://localhost:5182",
    CONVEX_SITE_URL: "http://127.0.0.1:3225",
    BETTER_AUTH_SECRET: "synthetic-secret-for-offline-local-tests-only",
  }))
    vi.stubEnv(key, value);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
type T = PlatformTest;
async function actor(t: T, verified = true) {
  const { user, client } = await signedIn(t, { emailVerified: verified, name: "Pessoa de teste" });
  const now = Date.now();
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "account",
      data: {
        accountId: user._id,
        providerId: "credential",
        userId: user._id,
        password: "synthetic-hash",
        createdAt: now,
        updatedAt: now,
      },
    },
  });
  return { email: user.email, userId: user._id as string, client };
}
type Actor = Awaited<ReturnType<typeof actor>>;
async function organization(owner: Actor) {
  const slug = `org-${crypto.randomUUID()}`;
  const org = await owner.client.mutation(api.organizations.create, {
    name: "Organização de teste",
    slug,
  });
  return { ...org, owner };
}
async function join(t: T, org: Awaited<ReturnType<typeof organization>>, member: Actor) {
  await org.owner.client.action(api.invitations.send, {
    organizationId: org.organizationId,
    email: member.email,
    role: "operator",
  });
  const token = (await t.query(internal.mail.inbox, { email: member.email })).find(
    (m) => m.type === "organization-invitation",
  )!.otp;
  await member.client.action(api.invitations.accept, { token });
  return (await member.client.query(api.organizations.context, { slug: org.slug, contextKey }))!;
}
async function remove(org: Awaited<ReturnType<typeof organization>>, membershipId: string) {
  const members = await org.owner.client.query(api.organizations.members, {
    organizationId: org.organizationId,
    paginationOpts: { numItems: 50, cursor: null },
    contextKey,
  });
  const target = members.page.find((m) => m.id === membershipId)!;
  await org.owner.client.mutation(api.organizations.removeMember, {
    organizationId: org.organizationId,
    membershipId: target.id,
    expectedVersion: target.version,
  });
}
const memberships = (t: T, authUserId: string) =>
  t.run((ctx) =>
    ctx.db
      .query("memberships")
      .filter((q) => q.eq(q.field("authUserId"), authUserId))
      .collect(),
  );
const rows = (t: T, model: "session" | "account" | "verification", field: string, value: string) =>
  t.query(components.betterAuth.adapter.findMany, {
    model,
    where: [{ field, value }],
    paginationOpts: { cursor: null, numItems: 100 },
  });
const findUser = (t: T, id: string) =>
  t.query(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "_id", value: id }],
  });
async function verification(t: T, identifier: string) {
  const now = Date.now();
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "verification",
      data: {
        identifier,
        value: "hashed:0",
        expiresAt: now + 600_000,
        createdAt: now,
        updatedAt: now,
      },
    },
  });
}
async function emailCode(t: T, email: string) {
  return (await t.query(internal.mail.inbox, { email })).find((m) => m.type === "email-change")
    ?.otp;
}

it("corrects the name in the account and in every membership of the holder only", async () => {
  const t = platformTest();
  const person = await actor(t),
    other = await actor(t);
  const first = await organization(await actor(t)),
    second = await organization(await actor(t));
  const removed = await join(t, first, person);
  await join(t, second, person);
  await join(t, second, other);
  await remove(first, removed.membershipId);

  await expect(person.client.mutation(api.account.rename, { name: " x " })).rejects.toThrow(
    "INVALID_NAME",
  );
  await person.client.mutation(api.account.rename, { name: "  Nome Corrigido " });

  expect(await person.client.query(api.access.session, {})).toMatchObject({
    name: "Nome Corrigido",
  });
  const own = await memberships(t, person.userId);
  expect(
    own.map((m): [string, string] => [m.state, m.name]).sort(([a], [b]) => a.localeCompare(b)),
  ).toEqual([
    ["active", "Nome Corrigido"],
    ["removed", "Nome Corrigido"],
  ]);
  expect((await memberships(t, other.userId))[0]?.name).toBe("Pessoa de teste");
  // The version guards role changes and issued invitations: a correction leaves it.
  expect(own.find((m) => m.state === "active")!.version).toBe(1);

  const unverified = await actor(t, false);
  await expect(unverified.client.mutation(api.account.rename, { name: "Outro" })).rejects.toThrow(
    "EMAIL_UNVERIFIED",
  );
  await expect(t.mutation(api.account.rename, { name: "Outro" })).rejects.toThrow(
    "UNAUTHENTICATED",
  );
});

it("changes the e-mail only with the code sent to the new address and ends the sessions", async () => {
  const t = platformTest();
  const person = await actor(t);
  const org = await organization(await actor(t));
  await join(t, org, person);
  const next = `Novo-${crypto.randomUUID()}@Development.Invalid`;
  const normalized = next.toLowerCase();
  await verification(t, `forget-password-otp-${person.email}`);
  await verification(t, `email-verification-otp-${normalized}`);

  await person.client.action(api.account.requestEmailChange, { email: next });
  const code = await emailCode(t, normalized);
  expect(code).toMatch(/^\d{8}$/);
  const wrong = code === "00000000" ? "11111111" : "00000000";
  expect(await person.client.mutation(api.account.confirmEmailChange, { code: wrong })).toBe(
    "invalid",
  );
  expect(await findUser(t, person.userId)).toMatchObject({ email: person.email });

  expect(await person.client.mutation(api.account.confirmEmailChange, { code: code! })).toBe(
    "changed",
  );
  expect(await findUser(t, person.userId)).toMatchObject({
    email: normalized,
    emailVerified: true,
  });
  expect((await memberships(t, person.userId)).map((m) => m.email)).toEqual([normalized]);
  expect((await rows(t, "session", "userId", person.userId)).page).toEqual([]);
  for (const identifier of [
    `forget-password-otp-${person.email}`,
    `email-verification-otp-${normalized}`,
  ])
    expect((await rows(t, "verification", "identifier", identifier)).page).toEqual([]);
  await expect(person.client.query(api.access.session, {})).resolves.toBeNull();
  expect(await t.run((ctx) => ctx.db.query("emailChanges").collect())).toEqual([]);
});

const emailAudits = (t: T) =>
  t.run(async (ctx) => {
    const domain = await ctx.db.query("organizationAudit").collect();
    const projection = await ctx.db.query("operationalAudit").collect();
    return {
      domain: domain.filter((row) => row.action === "member.email-changed"),
      projection: projection.filter((row) => row.action === "member.email-changed"),
    };
  });

it("records the change once in each organization the person belongs to, without addresses", async () => {
  const t = platformTest();
  const person = await actor(t);
  const manager = await actor(t);
  const first = await organization(manager),
    second = await organization(await actor(t)),
    left = await organization(await actor(t)),
    unrelated = await organization(await actor(t));
  const inFirst = await join(t, first, person),
    inSecond = await join(t, second, person),
    inLeft = await join(t, left, person);
  await remove(left, inLeft.membershipId);
  const next = `next-${crypto.randomUUID()}@development.invalid`;
  await person.client.action(api.account.requestEmailChange, { email: next });
  const code = (await emailCode(t, next))!;
  const wrong = code === "00000000" ? "11111111" : "00000000";
  await person.client.mutation(api.account.confirmEmailChange, { code: wrong });
  expect(await emailAudits(t)).toEqual({ domain: [], projection: [] });

  expect(await person.client.mutation(api.account.confirmEmailChange, { code })).toBe("changed");
  // The same code again, from a new login: nothing changes, nothing is recorded.
  const again = await loginAgain(t, person.userId);
  expect(await again.mutation(api.account.confirmEmailChange, { code })).toBe("invalid");

  const { domain, projection } = await emailAudits(t);
  const recorded = [
    [first.organizationId, person.userId, inFirst.membershipId],
    [second.organizationId, person.userId, inSecond.membershipId],
  ];
  expect(domain.map((row) => [row.organizationId, row.actorUserId, row.target])).toEqual(recorded);
  expect(projection.map((row) => [row.organizationId, row.actor, row.target])).toEqual(recorded);
  const stored = JSON.stringify([domain, projection]);
  expect(stored).not.toContain(person.email);
  expect(stored).not.toContain(next);

  // What each manager reads names nothing of the other organization.
  const activity = await manager.client.query(api.organizations.activity, {
    organizationId: first.organizationId,
    paginationOpts: { numItems: 50, cursor: null },
    contextKey,
  });
  const line = activity.page.filter((row) => row.action === "member.email-changed");
  expect(line).toMatchObject([{ target: inFirst.membershipId }]);
  for (const id of [second.organizationId, inSecond.membershipId, unrelated.organizationId])
    expect(JSON.stringify(activity.page)).not.toContain(id);
});

it("records the change of an account in many organizations in batches", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 5, 15, 15) });
  const TOTAL = 205;
  // All the lines in one transaction would write more than this.
  const t = platformTest({}, { documentsWritten: 640 });
  const person = await actor(t);
  const template = await organization(await actor(t));
  const { membershipId } = await join(t, template, person);
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...org } = (await ctx.db.get(
      "organizations",
      template.organizationId,
    ))!;
    const {
      _id: _member,
      _creationTime: _joined,
      ...member
    } = (await ctx.db.get("memberships", membershipId))!;
    for (let i = 1; i < TOTAL; i++) {
      const organizationId = await ctx.db.insert("organizations", { ...org, slug: `lote-${i}` });
      await ctx.db.insert("memberships", { ...member, organizationId });
    }
  });
  const next = `next-${crypto.randomUUID()}@development.invalid`;
  await person.client.action(api.account.requestEmailChange, { email: next });
  const code = (await emailCode(t, next))!;
  expect(await person.client.mutation(api.account.confirmEmailChange, { code })).toBe("changed");
  // The address itself never waits: every organization shows it at once.
  const own = await memberships(t, person.userId);
  expect(own.filter((row) => row.email === next)).toHaveLength(TOTAL);
  // Leaving an organization between the batches does not erase what happened there.
  const last = own.at(-1)!;
  await t.run((ctx) => ctx.db.patch("memberships", last._id, { state: "removed" }));
  // The purge of a closed organization took this one: no line without an owner, nor a stuck batch.
  const purged = own.at(-2)!;
  await t.run((ctx) => ctx.db.delete("memberships", purged._id));

  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const { domain } = await emailAudits(t);
  expect(domain.map((row) => row.target).sort()).toEqual(
    own
      .map((row) => row._id)
      .filter((id) => id !== purged._id)
      .sort(),
  );
});

it("asks for a recent login to request and to confirm the change, and tells the current address", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 5, 15, 15) });
  const t = platformTest();
  const person = await actor(t);
  const next = `next-${crypto.randomUUID()}@development.invalid`;
  const notices = async () =>
    (await t.query(internal.mail.inbox, { email: person.email })).filter(
      (m) => m.type === "email-change-notice",
    );
  vi.setSystemTime(Date.now() + 16 * 60_000);
  // Four refusals: none spends the budget of three requests a minute.
  for (let i = 0; i < 4; i++)
    await expect(
      person.client.action(api.account.requestEmailChange, { email: next }),
    ).rejects.toThrow("RECENT_LOGIN_REQUIRED");
  expect(await emailCode(t, next)).toBeUndefined();
  expect(await notices()).toEqual([]);

  const again = await loginAgain(t, person.userId);
  await again.action(api.account.requestEmailChange, { email: next });
  const code = (await emailCode(t, next))!;
  expect(await notices()).toMatchObject([{ email: person.email, otp: "" }]);
  await expect(person.client.mutation(api.account.confirmEmailChange, { code })).rejects.toThrow(
    "RECENT_LOGIN_REQUIRED",
  );
  expect(await findUser(t, person.userId)).toMatchObject({ email: person.email });
  expect(await again.mutation(api.account.confirmEmailChange, { code })).toBe("changed");
});

it("refuses an address of another account and an unverified or unchanged request", async () => {
  const t = platformTest();
  const person = await actor(t),
    taken = await actor(t),
    unverified = await actor(t, false);
  await expect(
    unverified.client.action(api.account.requestEmailChange, { email: "x@development.invalid" }),
  ).rejects.toThrow("EMAIL_UNVERIFIED");
  await expect(
    person.client.action(api.account.requestEmailChange, { email: person.email }),
  ).rejects.toThrow("EMAIL_UNCHANGED");

  // Same answer as a free address, but no code leaves for an address already in use.
  expect(
    await person.client.action(api.account.requestEmailChange, { email: taken.email }),
  ).toEqual({
    requestAccepted: true,
  });
  expect(await emailCode(t, taken.email)).toBeUndefined();
  // The holder is told of the attempt all the same.
  expect((await t.query(internal.mail.inbox, { email: person.email })).map((m) => m.type)).toEqual([
    "email-change-notice",
  ]);
  expect(await person.client.mutation(api.account.confirmEmailChange, { code: "12345678" })).toBe(
    "invalid",
  );

  // An account created with the address after the code left: refused after a valid code.
  const late = `late-${crypto.randomUUID()}@development.invalid`;
  await person.client.action(api.account.requestEmailChange, { email: late });
  const code = (await emailCode(t, late))!;
  const now = Date.now();
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "user",
      data: {
        name: "Outra conta",
        email: late,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
    },
  });
  expect(await person.client.mutation(api.account.confirmEmailChange, { code })).toBe(
    "unavailable",
  );
  expect(await findUser(t, person.userId)).toMatchObject({ email: person.email });
  expect((await rows(t, "session", "userId", person.userId)).page).toHaveLength(1);
});

it("bounds the attempts and the lifetime of an e-mail change code", async () => {
  const t = platformTest();
  const person = await actor(t);
  const next = `next-${crypto.randomUUID()}@development.invalid`;
  await person.client.action(api.account.requestEmailChange, { email: next });
  const code = (await emailCode(t, next))!;
  const wrong = code === "00000000" ? "11111111" : "00000000";
  expect(await person.client.mutation(api.account.confirmEmailChange, { code: wrong })).toBe(
    "invalid",
  );
  expect(await person.client.mutation(api.account.confirmEmailChange, { code: "abc" })).toBe(
    "invalid",
  );
  expect(await person.client.mutation(api.account.confirmEmailChange, { code: wrong })).toBe(
    "exhausted",
  );
  expect(await person.client.mutation(api.account.confirmEmailChange, { code })).toBe("invalid");

  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 61_000);
  await person.client.action(api.account.requestEmailChange, { email: next });
  const fresh = (await emailCode(t, next))!;
  vi.setSystemTime(Date.now() + 11 * 60_000);
  expect(await person.client.mutation(api.account.confirmEmailChange, { code: fresh })).toBe(
    "expired",
  );
  expect(await findUser(t, person.userId)).toMatchObject({ email: person.email });
});

it("refuses the deletion while a membership is active and lists what is missing", async () => {
  const t = platformTest();
  const owner = await actor(t);
  const org = await organization(owner);
  expect(await owner.client.query(api.account.deletion, {})).toEqual({
    blockers: [
      {
        organizationId: org.organizationId,
        name: "Organização de teste",
        slug: org.slug,
        role: "owner",
        onlyOwner: true,
        closure: null,
      },
    ],
    more: false,
  });
  await expect(
    owner.client.mutation(api.account.remove, { confirmation: owner.email }),
  ).rejects.toThrow("ACCOUNT_HAS_MEMBERSHIPS");
  await expect(
    owner.client.mutation(api.account.remove, { confirmation: "other@x.invalid" }),
  ).rejects.toThrow("CONFIRMATION_MISMATCH");
  expect(await findUser(t, owner.userId)).not.toBeNull();
  const unverified = await actor(t, false);
  await expect(
    unverified.client.mutation(api.account.remove, { confirmation: unverified.email }),
  ).rejects.toThrow("EMAIL_UNVERIFIED");
});

const DAY = 86_400_000;
/** Closes the organization as its owner and returns the deadlines the server answered. */
async function closed(org: Awaited<ReturnType<typeof organization>>) {
  return org.owner.client.mutation(api.organizationClosure.close, {
    organizationId: org.organizationId,
    confirmation: org.slug,
  });
}
async function purge(t: T, organizationId: Id<"organizations">) {
  for (let i = 0; i < 20; i++) {
    const closure = (await t.run((ctx) =>
      ctx.db
        .query("organizationClosures")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
        .unique(),
    ))!;
    if (closure.state === "purged") return;
    await t.mutation(internal.organizationClosure.purge, {
      closureId: closure._id,
      generation: closure.generation,
    });
  }
  throw new Error("purge did not finish");
}
/** What the server refuses the deletion with. */
const refusal = (person: Pick<Actor, "email" | "client">) =>
  person.client.mutation(api.account.remove, { confirmation: person.email }).then(
    () => null,
    (error: { data?: unknown }) => error.data,
  );

it("a closed organization blocks the deletion with its own deadline until the purge, for the owner and for a member (#1364)", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 5, 15, 15) });
  const t = platformTest();
  const owner = await actor(t),
    member = await actor(t);
  const org = await organization(owner);
  await join(t, org, member);
  const { exportUntil, purgeBy } = await closed(org);
  const closure = { exportUntil, purgeBy, waiting: false };
  expect(await owner.client.query(api.account.deletion, {})).toMatchObject({
    blockers: [{ slug: org.slug, role: "owner", onlyOwner: true, closure }],
  });
  expect(await member.client.query(api.account.deletion, {})).toMatchObject({
    blockers: [{ slug: org.slug, role: "operator", onlyOwner: false, closure }],
  });
  const awaits = { code: "ACCOUNT_AWAITS_PURGE", availableAt: purgeBy };
  expect(await refusal(owner)).toEqual(awaits);
  expect(await refusal(member)).toEqual(awaits);
  // The membership stays, so the owner still reaches the export of the organization.
  expect((await memberships(t, owner.userId))[0]).toMatchObject({ state: "active" });

  // A legal hold keeps the fiscal documents, never the memberships: it does not move the date.
  await t.mutation(internal.fiscalGuard.hold, {
    organizationId: org.organizationId,
    reference: "D02-2026-0001",
    responsible: "synthetic",
    reviewAt: Date.now() + 90 * DAY,
  });
  vi.setSystemTime(exportUntil + 1);
  await purge(t, org.organizationId);
  for (const { userId, email } of [owner, member]) {
    const again = await loginAgain(t, userId);
    expect(await again.query(api.account.deletion, {})).toEqual({ blockers: [], more: false });
    expect(await refusal({ email, client: again })).toBeNull();
    expect(await findUser(t, userId)).toBeNull();
  }
});

it("an open organization keeps asking to leave it, and only then the closed ones give the date (#1364)", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 5, 15, 15) });
  const t = platformTest();
  const person = await actor(t);
  const first = await organization(person),
    open = await organization(await actor(t));
  const membership = await join(t, open, person);
  await closed(first);
  const listed = (await person.client.query(api.account.deletion, {})).blockers;
  expect(listed.map((item) => [item.slug, item.closure !== null])).toEqual(
    expect.arrayContaining([
      [first.slug, true],
      [open.slug, false],
    ]),
  );
  expect(await refusal(person)).toEqual({ code: "ACCOUNT_HAS_MEMBERSHIPS" });
  await remove(open, membership.membershipId);

  // The account waits for the last of the closed organizations.
  const second = await organization(person);
  vi.setSystemTime(Date.now() + 5 * 60_000);
  const last = await closed(second);
  expect(await refusal(person)).toEqual({
    code: "ACCOUNT_AWAITS_PURGE",
    availableAt: last.purgeBy,
  });
});

it("gives no date when the purge waits for the cold archive or passed its deadline (#1364)", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 5, 15, 15) });
  const t = platformTest();
  const person = await actor(t);
  const org = await organization(person);
  const { purgeBy } = await closed(org);
  const now = Date.now();
  const runId = await t.run((ctx) =>
    ctx.db.insert("coldArchiveRuns", {
      organizationId: org.organizationId,
      key: `archive-${org.organizationId}`,
      version: 1,
      state: "restoring",
      reason: "free_inactive",
      noticeAt: now,
      eligibleAt: now,
      retainUntil: now + 365 * DAY,
      createdAt: now,
      updatedAt: now,
      phase: 0,
      cursor: null,
      rows: 0,
      files: 0,
      bytes: 0,
      digest: "synthetic",
    }),
  );
  expect((await person.client.query(api.account.deletion, {})).blockers[0]?.closure).toMatchObject({
    waiting: true,
  });
  expect(await refusal(person)).toEqual({ code: "ACCOUNT_AWAITS_PURGE" });
  await t.run((ctx) => ctx.db.delete("coldArchiveRuns", runId));
  expect(await refusal(person)).toEqual({ code: "ACCOUNT_AWAITS_PURGE", availableAt: purgeBy });

  vi.setSystemTime(purgeBy);
  const again = await loginAgain(t, person.userId);
  expect(await refusal({ email: person.email, client: again })).toEqual({
    code: "ACCOUNT_AWAITS_PURGE",
  });
});

it("deletes the account, anonymizes its memberships and revokes open invitations everywhere", async () => {
  const t = platformTest();
  const person = await actor(t),
    colleague = await actor(t);
  const first = await organization(await actor(t)),
    second = await organization(await actor(t));
  const member = await join(t, first, person);
  await join(t, first, colleague);
  await remove(first, member.membershipId);
  // An invitation still open in another organization would serve whoever registered the address.
  const open = await second.owner.client.action(api.invitations.send, {
    organizationId: second.organizationId,
    email: person.email,
    role: "viewer",
  });
  const third = await organization(await actor(t));
  const another = await third.owner.client.action(api.invitations.send, {
    organizationId: third.organizationId,
    email: person.email,
    role: "operator",
  });
  await t.mutation(internal.access.grant, { authUserId: person.userId, role: "viewer" });
  await verification(t, `forget-password-otp-${person.email}`);

  expect(await person.client.query(api.account.deletion, {})).toEqual({
    blockers: [],
    more: false,
  });
  await person.client.mutation(api.account.remove, {
    confirmation: ` ${person.email.toUpperCase()} `,
  });

  expect(await findUser(t, person.userId)).toBeNull();
  for (const model of ["session", "account"] as const)
    expect((await rows(t, model, "userId", person.userId)).page).toEqual([]);
  expect(
    (await rows(t, "verification", "identifier", `forget-password-otp-${person.email}`)).page,
  ).toEqual([]);
  const [anonymized] = await memberships(t, person.userId);
  expect(anonymized).toMatchObject({
    name: "Conta excluída",
    email: "",
    state: "removed",
    role: "operator",
    authUserId: person.userId,
    joinedAt: expect.any(Number),
  });
  expect((await memberships(t, colleague.userId))[0]).toMatchObject({
    name: "Pessoa de teste",
    email: colleague.email,
  });
  for (const id of [open.invitationId, another.invitationId])
    expect(await t.run((ctx) => ctx.db.get("invitations", id))).toMatchObject({
      status: "revoked",
      email: "",
    });
  // Closed invitations keep status and role for the organization, without the address.
  const invitations = await t.run((ctx) => ctx.db.query("invitations").collect());
  expect(invitations.filter((i) => i.email === person.email)).toEqual([]);
  expect(
    invitations
      .filter((i) => i.organizationId === first.organizationId)
      .map((i): [string, string] => [i.status, i.email])
      .sort(([a], [b]) => a.localeCompare(b)),
  ).toEqual([
    ["accepted", ""],
    ["accepted", colleague.email],
  ]);
  // The activity says so in the same words, also where the person was only invited (#1362).
  const lines = async (org: typeof first) =>
    (
      await org.owner.client.query(api.organizations.activity, {
        organizationId: org.organizationId,
        paginationOpts: { numItems: 50, cursor: null },
        contextKey,
      })
    ).page;
  const deleted = { kind: "deleted-account" };
  expect((await lines(first)).find((line) => line.action === "member.removed")).toMatchObject({
    actor: { kind: "member", email: first.owner.email },
    affected: deleted,
  });
  expect((await lines(second))[0]).toMatchObject({
    action: "invitation.revoked",
    actor: deleted,
    affected: deleted,
  });
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("validationAccess")
        .withIndex("by_authUserId", (q) => q.eq("authUserId", person.userId))
        .unique(),
    ),
  ).toBeNull();
  await expect(person.client.query(api.access.session, {})).resolves.toBeNull();
});

it("lets a login without membership delete its own account", async () => {
  const t = platformTest();
  const person = await actor(t);
  await person.client.mutation(api.account.remove, { confirmation: person.email });
  expect(await findUser(t, person.userId)).toBeNull();
  await expect(
    person.client.mutation(api.account.remove, { confirmation: person.email }),
  ).rejects.toThrow("UNAUTHENTICATED");
});

it("refuses the deletion from an old session and changes nothing until a new login (#1149)", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 5, 15, 15) });
  const t = platformTest();
  const person = await actor(t);
  vi.setSystemTime(Date.now() + 16 * 60_000);
  const before = await findUser(t, person.userId);
  await expect(
    person.client.mutation(api.account.remove, { confirmation: person.email }),
  ).rejects.toThrow("RECENT_LOGIN_REQUIRED");
  expect(await findUser(t, person.userId)).toEqual(before);
  expect((await rows(t, "session", "userId", person.userId)).page).toHaveLength(1);
  const again = await loginAgain(t, person.userId);
  await again.mutation(api.account.remove, { confirmation: person.email });
  expect(await findUser(t, person.userId)).toBeNull();
});

it("reapplies a deletion over a restored snapshot and stops at a sole owner", async () => {
  const t = platformTest();
  // The restored snapshot predates both the removal from the organization and the deletion.
  const person = await actor(t);
  const org = await organization(await actor(t));
  const member = await join(t, org, person);
  const other = await organization(await actor(t));
  const open = await other.owner.client.action(api.invitations.send, {
    organizationId: other.organizationId,
    email: person.email,
    role: "viewer",
  });

  expect(await t.mutation(internal.account.reapplyDeletion, { authUserId: person.userId })).toEqual(
    {
      state: "applied",
      blockedOrganizations: [],
    },
  );
  expect(await findUser(t, person.userId)).toBeNull();
  expect((await rows(t, "session", "userId", person.userId)).page).toEqual([]);
  expect(await t.run((ctx) => ctx.db.get("memberships", member.membershipId))).toMatchObject({
    state: "removed",
    name: "Conta excluída",
    email: "",
  });
  expect(await t.run((ctx) => ctx.db.get("organizations", org.organizationId))).toMatchObject({
    memberCount: 1,
    ownerCount: 1,
  });
  expect(await t.run((ctx) => ctx.db.get("invitations", open.invitationId))).toMatchObject({
    status: "revoked",
  });
  expect(await t.mutation(internal.account.reapplyDeletion, { authUserId: person.userId })).toEqual(
    {
      state: "unchanged",
      blockedOrganizations: [],
    },
  );

  const owner = await actor(t);
  const sole = await organization(owner);
  expect(await t.mutation(internal.account.reapplyDeletion, { authUserId: owner.userId })).toEqual({
    state: "blocked",
    blockedOrganizations: [sole.organizationId],
  });
  expect(await findUser(t, owner.userId)).not.toBeNull();
  expect((await memberships(t, owner.userId))[0]).toMatchObject({
    state: "active",
    email: owner.email,
  });
});

const tokenOf = (status: string, i: number) => sha256Hex(`${status}-${i}`);
/** Rows straight in the table: the daily budget no longer lets this many be sent. */
async function invited(
  t: T,
  org: Awaited<ReturnType<typeof organization>>,
  email: string,
  status: Doc<"invitations">["status"],
  count: number,
) {
  await t.run(async (ctx) => {
    const issuer = (await ctx.db
      .query("memberships")
      .withIndex("by_organizationId_and_authUserId", (q) =>
        q.eq("organizationId", org.organizationId).eq("authUserId", org.owner.userId),
      )
      .unique())!;
    for (let i = 0; i < count; i++)
      await ctx.db.insert("invitations", {
        organizationId: org.organizationId,
        email,
        role: "viewer",
        tokenHash: await sha256Hex(await tokenOf(status, i)),
        status,
        expiresAt: Date.now() + 72 * 3_600_000,
        issuerMembershipId: issuer._id,
        issuerVersion: issuer.version,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
  });
}
const addressed = (t: T, email: string) =>
  t.run(async (ctx) =>
    (await ctx.db.query("invitations").collect()).filter((row) => row.email === email),
  );

const erasures = (t: T) => t.run((ctx) => ctx.db.query("accountErasures").collect());
/** Two batches and a half, half of them open, under a write limit one transaction cannot meet. */
async function crowded() {
  vi.useFakeTimers({ now: Date.UTC(2026, 5, 15, 15) });
  const t = platformTest({}, { documentsWritten: 400 });
  const person = await actor(t);
  const org = await organization(await actor(t));
  // The open ones last: the newest are the first page of the organization's list.
  for (const status of ["revoked", "pending"] as const)
    await invited(t, org, person.email, status, 125);
  return { t, person, org };
}

it("deletes an account with more invitations than one transaction rewrites, in resumable batches", async () => {
  const { t, person, org } = await crowded();
  const { email } = person;
  await person.client.mutation(api.account.remove, { confirmation: email });

  // Interrupted after the first batch: the account is gone whole, not half deleted.
  expect(await findUser(t, person.userId)).toBeNull();
  for (const model of ["session", "account"] as const)
    expect((await rows(t, model, "userId", person.userId)).page).toEqual([]);
  await expect(person.client.mutation(api.account.rename, { name: "Volta" })).rejects.toThrow(
    "UNAUTHENTICATED",
  );
  expect(await addressed(t, email)).toHaveLength(150);

  // Whoever registers the address again gets none of the invitations still to be rewritten.
  const heir = (await signedIn(t, { email })).client;
  const left = (await addressed(t, email)).filter((row) => row.status === "pending");
  expect(left).toHaveLength(25);
  const token = await tokenOf("pending", 124);
  expect(left.at(-1)!.tokenHash).toBe(await sha256Hex(token));
  for (const call of [api.invitations.preview, api.invitations.accept])
    await expect(heir.action(call, { token })).rejects.toThrow("INVITATION_UNAVAILABLE");
  // The organization already reads them as revoked and without the address.
  const list = await org.owner.client.query(api.invitations.list, {
    organizationId: org.organizationId,
    paginationOpts: { numItems: 50, cursor: null },
    contextKey,
  });
  expect(list.page.map((row) => row.id)).toEqual(
    expect.arrayContaining(left.map((row) => row._id)),
  );
  expect(new Set(list.page.map((row) => `${row.status}:${row.email}`))).toEqual(
    new Set(["revoked:"]),
  );
  // One sent after the deletion is of the new account and survives the remaining batches.
  const other = await organization(await actor(t));
  const fresh = await other.owner.client.action(api.invitations.send, {
    organizationId: other.organizationId,
    email,
    role: "viewer",
  });
  expect(fresh.delivered).toBe(true);

  // A repeated batch only advances, and one after the end changes nothing.
  const [erasure] = await erasures(t);
  const batch = () =>
    t.mutation(internal.account.eraseInvitationsBatch, { erasureId: erasure!._id });
  await batch();
  expect(await addressed(t, email)).toHaveLength(51);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await addressed(t, email)).map((row) => row._id)).toEqual([fresh.invitationId]);
  expect(await erasures(t)).toEqual([]);
  const settled = await t.run((ctx) => ctx.db.query("invitations").collect());
  await batch();
  expect(await t.run((ctx) => ctx.db.query("invitations").collect())).toEqual(settled);

  // Each open invitation was revoked once, by the holder; the closed ones only lost the address.
  const audits = await t.run((ctx) =>
    ctx.db
      .query("organizationAudit")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", org.organizationId))
      .collect(),
  );
  const revoked = audits.filter((row) => row.action === "invitation.revoked");
  expect(revoked).toHaveLength(125);
  expect(new Set(revoked.map((row) => row.target)).size).toBe(125);
  expect(new Set(revoked.map((row) => row.actorUserId))).toEqual(new Set([person.userId]));
  const kept = settled.filter((row) => row.organizationId === org.organizationId);
  expect(kept).toHaveLength(250);
  expect(kept.every((row) => row.status === "revoked" && row.email === "")).toBe(true);
  expect((await heir.query(api.access.session, {}))?.name).toBe("Pessoa sintética");
});

it("replaces an invitation still awaiting erasure and finishes after losing its job", async () => {
  const { t, person, org } = await crowded();
  await person.client.mutation(api.account.remove, { confirmation: person.email });
  // The leftover does not hold the organization back from inviting the address again.
  const again = await org.owner.client.action(api.invitations.send, {
    organizationId: org.organizationId,
    email: person.email,
    role: "viewer",
  });
  expect(again.delivered).toBe(true);

  // A restored snapshot brings the row back without its job.
  await t.run(async (ctx) => {
    for (const row of await ctx.db.query("accountErasures").collect())
      await ctx.scheduler.cancel(row.jobId!);
  });
  const phase = { phase: 4, cursor: null };
  const inspect = () => t.query(internal.retentionRecovery.inspect, phase);
  expect(await inspect()).toMatchObject({ phase: "accountErasures", checked: 1, missing: 1 });
  await t.mutation(internal.retentionRecovery.recover, phase);
  expect(await inspect()).toMatchObject({ checked: 1, missing: 0 });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await erasures(t)).toEqual([]);
  expect((await addressed(t, person.email)).map((row) => row._id)).toEqual([again.invitationId]);
});

type Interrupted = {
  t: T;
  person: Actor;
  org: Awaited<ReturnType<typeof organization>>;
  target: Id<"invitations">;
};
it.each<[string, (setup: Interrupted) => Promise<unknown>]>([
  [
    "the organization revokes it",
    ({ org, target }) =>
      expect(
        org.owner.client.mutation(api.invitations.revoke, {
          organizationId: org.organizationId,
          invitationId: target,
        }),
      ).rejects.toThrow("INVITATION_UNAVAILABLE"),
  ],
  [
    "the organization invites the address again",
    ({ org, person }) =>
      org.owner.client.action(api.invitations.send, {
        organizationId: org.organizationId,
        email: person.email,
        role: "viewer",
      }),
  ],
  [
    "its delivery is confirmed late",
    async ({ t, target }) =>
      expect(
        await t.mutation(internal.invitations.finishDelivery, {
          invitationId: target,
          delivered: true,
        }),
      ).toBe(false),
  ],
  [
    "the address is registered and deleted again",
    async ({ t, person }) =>
      (await signedIn(t, { email: person.email })).client.mutation(api.account.remove, {
        confirmation: person.email,
      }),
  ],
  [
    "the organization is closed",
    async ({ t, org }) => {
      await org.owner.client.mutation(api.organizationClosure.close, {
        organizationId: org.organizationId,
        confirmation: org.slug,
      });
      const closure = await t.run((ctx) => ctx.db.query("organizationClosures").first());
      await t.mutation(internal.organizationClosure.revoke, {
        closureId: closure!._id,
        phase: 2,
        cursor: null,
      });
    },
  ],
])(
  "audits a leftover invitation once, as revoked by its deleted holder, when %s",
  async (_, act) => {
    vi.useFakeTimers({ now: Date.UTC(2026, 5, 15, 15) });
    const t = platformTest({}, { documentsWritten: 400 });
    const person = await actor(t);
    const org = await organization(await actor(t));
    // One batch belongs to another organization, and this one is the first it leaves behind.
    await invited(t, await organization(await actor(t)), person.email, "sending", 100);
    await invited(t, org, person.email, "sending", 1);
    const last = (await addressed(t, person.email)).at(-1)!;
    await person.client.mutation(api.account.remove, { confirmation: person.email });
    expect(await t.run((ctx) => ctx.db.get("invitations", last._id))).toMatchObject({
      status: "sending",
    });

    await act({ t, person, org, target: last._id });
    for (const erasure of await erasures(t))
      await t.mutation(internal.account.eraseInvitationsBatch, { erasureId: erasure._id });
    expect(await erasures(t)).toEqual([]);

    expect(await t.run((ctx) => ctx.db.get("invitations", last._id))).toMatchObject({
      status: "revoked",
      email: "",
    });
    const audits = await t.run((ctx) => ctx.db.query("organizationAudit").collect());
    expect(
      audits
        .filter((row) => row.target === last._id && row.action === "invitation.revoked")
        .map((row) => row.actorUserId),
    ).toEqual([person.userId]);
  },
);

it("keeps two deletions of the same address apart when their batches overlap", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 5, 15, 15) });
  const t = platformTest({}, { documentsWritten: 400 });
  const org = await organization(await actor(t));
  const email = `repetida-${crypto.randomUUID()}@development.invalid`;
  const owners = new Map<Id<"invitations">, string>();
  for (let i = 0; i < 2; i++) {
    const holder = await signedIn(t, { email });
    const before = new Set((await addressed(t, email)).map((row) => row._id));
    await invited(t, org, email, "pending", 105);
    for (const row of await addressed(t, email))
      if (!before.has(row._id)) owners.set(row._id, holder.user._id);
    await holder.client.mutation(api.account.remove, { confirmation: email });
  }
  const [first, second] = await erasures(t);
  expect(second!.after).toBe(first!.until);
  // The later deletion finishes first and leaves the earlier one its own.
  await t.mutation(internal.account.eraseInvitationsBatch, { erasureId: second!._id });
  expect(await addressed(t, email)).toHaveLength(5);
  await t.mutation(internal.account.eraseInvitationsBatch, { erasureId: first!._id });
  expect(await addressed(t, email)).toEqual([]);
  expect(await erasures(t)).toEqual([]);
  const audits = await t.run((ctx) => ctx.db.query("organizationAudit").collect());
  expect(
    new Map(
      audits
        .filter((row) => row.action === "invitation.revoked")
        .map((row) => [row.target, row.actorUserId]),
    ),
  ).toEqual(owners);
});
