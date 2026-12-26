import { beforeEach, afterEach, expect, it, vi } from "vite-plus/test";
import {
  canManageRole,
  organizationCapabilities,
  type MembershipRole,
} from "../../packages/contracts/src/organizations";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  loginAgain,
  platformTest,
  type PlatformTest,
  signedIn,
} from "../../tests/helpers/platform";
const paginationOpts = { numItems: 50, cursor: null };
const contextKey = "isolated-test";
beforeEach(() => {
  // Relógio fixo, longe de virada de dia e de mês (freecorps/no-wall-clock-in-tests).
  vi.setSystemTime(new Date("2026-06-15T15:00:00Z"));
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
  vi.unstubAllGlobals();
});
async function actor(t: PlatformTest, verified = true) {
  const { user, session, client } = await signedIn(t, { emailVerified: verified });
  return { email: user.email, userId: user._id, sessionId: session._id, client };
}
async function organization(t: PlatformTest) {
  const owner = await actor(t);
  const org = await owner.client.mutation(api.organizations.create, {
    name: "Organização de teste",
    slug: `org-${crypto.randomUUID()}`,
  });
  return { owner, ...org };
}
async function invite(
  t: PlatformTest,
  owner: Awaited<ReturnType<typeof actor>>,
  org: Awaited<ReturnType<typeof organization>>,
  recipient: Awaited<ReturnType<typeof actor>>,
  role: MembershipRole,
) {
  const result = await owner.client.action(api.invitations.send, {
    organizationId: org.organizationId,
    email: recipient.email,
    role,
  });
  expect(result.delivered).toBe(true);
  const inbox = await t.query(internal.mail.inbox, { email: recipient.email });
  const token = inbox.find((m) => m.type === "organization-invitation")!.otp;
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  return { ...result, token };
}
async function join(
  t: PlatformTest,
  org: Awaited<ReturnType<typeof organization>>,
  role: MembershipRole,
) {
  const recipient = await actor(t);
  const invitation = await invite(t, org.owner, org, recipient, role);
  await recipient.client.action(api.invitations.accept, { token: invitation.token });
  const member = await recipient.client.query(api.organizations.context, {
    slug: org.slug,
    contextKey,
  });
  return { ...recipient, member: member! };
}
it("requires a live verified identity; validation grants do not grant product membership", async () => {
  const t = platformTest(),
    org = await organization(t),
    unverified = await actor(t, false),
    outsider = await actor(t);
  await expect(
    t.mutation(api.organizations.create, { name: "Test", slug: "test-org" }),
  ).rejects.toThrow("UNAUTHENTICATED");
  await expect(
    unverified.client.query(api.organizations.context, { slug: org.slug, contextKey }),
  ).rejects.toThrow("EMAIL_UNVERIFIED");
  await t.mutation(internal.access.grant, { authUserId: outsider.userId, role: "operator" });
  expect(
    await outsider.client.query(api.organizations.context, { slug: org.slug, contextKey }),
  ).toBeNull();
  await expect(
    outsider.client.mutation(api.organizations.update, {
      organizationId: org.organizationId,
      name: "Forged",
    }),
  ).rejects.toThrow("ACCESS_DENIED");
  expect(
    (await outsider.client.query(api.organizations.listMine, { paginationOpts, contextKey })).page,
  ).toEqual([]);
  await t.mutation(components.betterAuth.adapter.deleteOne, {
    input: { model: "session", where: [{ field: "_id", value: org.owner.sessionId }] },
  });
  await expect(
    org.owner.client.query(api.organizations.context, { slug: org.slug, contextKey }),
  ).rejects.toThrow("UNAUTHENTICATED");
});
it.each(["operator"] as const)(
  "enforces %s product capabilities and denies forged organization/target IDs",
  async (role) => {
    const t = platformTest(),
      org = await organization(t),
      other = await organization(t);
    const member = await join(t, org, role);
    expect(member.member.capabilities).toEqual(organizationCapabilities(role));
    expect(
      await member.client.query(api.organizations.context, { slug: other.slug, contextKey }),
    ).toBeNull();
    for (const query of [
      api.organizations.members,
      api.organizations.activity,
      api.invitations.list,
    ])
      await expect(
        member.client.query(query, {
          organizationId: other.organizationId,
          paginationOpts,
          contextKey,
        }),
      ).rejects.toThrow("ACCESS_DENIED");
    await expect(
      member.client.mutation(api.organizations.update, {
        organizationId: other.organizationId,
        name: "Forged",
      }),
    ).rejects.toThrow("ACCESS_DENIED");
    const foreign = (await other.owner.client.query(api.organizations.context, {
      slug: other.slug,
      contextKey,
    }))!;
    await expect(
      member.client.mutation(api.organizations.changeRole, {
        organizationId: org.organizationId,
        membershipId: foreign.membershipId,
        role: "viewer",
        expectedVersion: foreign.membershipVersion,
      }),
    ).rejects.toThrow("ACCESS_DENIED");
    const read = member.client.query(api.organizations.members, {
      organizationId: org.organizationId,
      paginationOpts,
      contextKey,
    });
    const rename = member.client.mutation(api.organizations.update, {
      organizationId: org.organizationId,
      name: "Renamed",
    });
    await expect(read).rejects.toThrow("ACCESS_DENIED");
    await expect(rename).rejects.toThrow("ACCESS_DENIED");
    await expect(
      member.client.mutation(api.organizations.changeRole, {
        organizationId: org.organizationId,
        membershipId: member.member.membershipId,
        role: "owner",
        expectedVersion: member.member.membershipVersion,
      }),
    ).rejects.toThrow("ACCESS_DENIED");
  },
);
it("checks the complete grant matrix in the server and shared contract", async () => {
  const t = platformTest(),
    org = await organization(t);
  const actors = {
    owner: org.owner,
    admin: await join(t, org, "admin"),
    developer: await join(t, org, "developer"),
    operator: await join(t, org, "operator"),
    viewer: await join(t, org, "viewer"),
  };
  for (const actorRole of ["admin", "viewer"] as const)
    for (const targetRole of ["owner", "viewer"] as const) {
      const recipient = await actor(t);
      const attempt = actors[actorRole].client.action(api.invitations.send, {
        organizationId: org.organizationId,
        email: recipient.email,
        role: targetRole,
      });
      if (canManageRole(actorRole, targetRole)) expect((await attempt).delivered).toBe(true);
      else await expect(attempt).rejects.toThrow("ACCESS_DENIED");
    }
});
it("protects the last owner and uses versions to refuse stale membership edits", async () => {
  const t = platformTest(),
    org = await organization(t);
  const owner = (await org.owner.client.query(api.organizations.context, {
    slug: org.slug,
    contextKey,
  }))!;
  const args = {
    organizationId: org.organizationId,
    membershipId: owner.membershipId,
    expectedVersion: owner.membershipVersion,
  };
  await expect(org.owner.client.mutation(api.organizations.removeMember, args)).rejects.toThrow(
    "LAST_OWNER",
  );
  await expect(
    org.owner.client.mutation(api.organizations.changeRole, { ...args, role: "admin" }),
  ).rejects.toThrow("LAST_OWNER");
  const second = await join(t, org, "owner");
  await org.owner.client.mutation(api.organizations.changeRole, { ...args, role: "viewer" });
  await expect(second.client.mutation(api.organizations.removeMember, args)).rejects.toThrow(
    "MEMBERSHIP_CHANGED",
  );
  expect(
    (await second.client.query(api.organizations.context, { slug: org.slug, contextKey }))!
      .ownerCount,
  ).toBe(1);
});
it("consumes once, rejects wrong/unverified accounts, and stores only the hash in domain/audit", async () => {
  const t = platformTest(),
    org = await organization(t),
    recipient = await actor(t),
    wrong = await actor(t),
    unverified = await actor(t, false);
  const invitation = await invite(t, org.owner, org, recipient, "operator");
  await expect(
    wrong.client.action(api.invitations.preview, { token: invitation.token }),
  ).rejects.toThrow("INVITATION_UNAVAILABLE");
  await expect(
    wrong.client.action(api.invitations.accept, { token: invitation.token }),
  ).rejects.toThrow("INVITATION_UNAVAILABLE");
  await expect(
    unverified.client.action(api.invitations.accept, { token: invitation.token }),
  ).rejects.toThrow("EMAIL_UNVERIFIED");
  expect(
    await recipient.client.action(api.invitations.preview, { token: invitation.token }),
  ).toMatchObject({ organizationName: "Organização de teste", role: "operator" });
  await recipient.client.action(api.invitations.accept, { token: invitation.token });
  await expect(
    recipient.client.action(api.invitations.accept, { token: invitation.token }),
  ).rejects.toThrow("INVITATION_UNAVAILABLE");
  await t.run(async (ctx) => {
    const stored = await ctx.db.get("invitations", invitation.invitationId);
    expect(stored!.tokenHash).not.toBe(invitation.token);
    expect(JSON.stringify(stored)).not.toContain(invitation.token);
    const audit = await ctx.db.query("organizationAudit").collect();
    expect(JSON.stringify(audit)).not.toContain(invitation.token);
    expect(audit.filter((e) => e.action === "member.joined")).toHaveLength(1);
  });
});
it.each(["issuer-removed"] as const)("rejects an invitation when %s", async (failure) => {
  const t = platformTest(),
    org = await organization(t),
    issuer = await join(t, org, "admin"),
    recipient = await actor(t);
  const invitation = await invite(t, issuer, org, recipient, "viewer");
  if (failure === "issuer-removed")
    await org.owner.client.mutation(api.organizations.removeMember, {
      organizationId: org.organizationId,
      membershipId: issuer.member.membershipId,
      expectedVersion: issuer.member.membershipVersion,
    });
  await expect(
    recipient.client.action(api.invitations.accept, { token: invitation.token }),
  ).rejects.toThrow("INVITATION_UNAVAILABLE");
});
it("revokes all private queries and mutations on removal, including previously read contexts", async () => {
  const t = platformTest(),
    org = await organization(t),
    member = await join(t, org, "admin");
  expect(
    (
      await member.client.query(api.organizations.members, {
        organizationId: org.organizationId,
        paginationOpts,
        contextKey,
      })
    ).page,
  ).toHaveLength(2);
  await org.owner.client.mutation(api.organizations.removeMember, {
    organizationId: org.organizationId,
    membershipId: member.member.membershipId,
    expectedVersion: member.member.membershipVersion,
  });
  expect(
    await member.client.query(api.organizations.context, { slug: org.slug, contextKey }),
  ).toBeNull();
  expect(
    (await member.client.query(api.organizations.listMine, { paginationOpts, contextKey })).page,
  ).toEqual([]);
  for (const query of [api.organizations.members, api.organizations.activity, api.invitations.list])
    await expect(
      member.client.query(query, {
        organizationId: org.organizationId,
        paginationOpts,
        contextKey,
      }),
    ).rejects.toThrow("ACCESS_DENIED");
  await expect(
    member.client.mutation(api.organizations.update, {
      organizationId: org.organizationId,
      name: "Forged",
    }),
  ).rejects.toThrow("ACCESS_DENIED");
});

it("keeps an ambiguous hosted delivery unusable and requires an explicit fresh send", async () => {
  const t = platformTest(),
    org = await organization(t),
    recipient = await actor(t);
  for (const [key, value] of Object.entries({
    APP_ENV: "validation",
    EMAIL_MODE: "mail",
    SITE_URL: "https://freecorpsnfe-validation.freecorps.workers.dev",
    CONVEX_SITE_URL: "https://modest-seal-118.convex.site",
    AUTH_PROXY_MODE: "signed",
    AUTH_PROXY_SECRET: "a".repeat(64),
    MAIL_API_URL: "https://mail.development.invalid",
    MAIL_API_KEY: "synthetic-provider-token",
    ACCOUNT_EMAIL_FROM: "sender@validation.invalid",
    ACCOUNT_EMAIL_RECIPIENTS: recipient.email,
  }))
    vi.stubEnv(key, value);
  const payloads: { text: string }[] = [];
  const codeIn = (payload: { text: string } | undefined) => {
    const code = /[a-f0-9]{64}/.exec(payload?.text ?? "")?.[0];
    if (!code) throw new Error("No invitation code in the mail");
    return code;
  };
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    if (typeof init.body !== "string") throw new Error("Expected JSON request");
    payloads.push(JSON.parse(init.body));
    return new Response("private provider body", { status: 503 });
  });
  vi.stubGlobal("fetch", fetch);
  const args = {
    organizationId: org.organizationId,
    email: recipient.email,
    role: "viewer" as const,
  };
  const first = await org.owner.client.action(api.invitations.send, args);
  expect(first.delivered).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
  const firstCode = codeIn(payloads[0]);
  await expect(
    recipient.client.action(api.invitations.accept, { token: firstCode }),
  ).rejects.toThrow("INVITATION_UNAVAILABLE");
  fetch.mockImplementation(async (_url, init) => {
    if (typeof init.body !== "string") throw new Error("Expected JSON request");
    payloads.push(JSON.parse(init.body));
    return Response.json({ id: "email-1" });
  });
  const second = await org.owner.client.action(api.invitations.send, args);
  expect(second.delivered).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  const secondCode = codeIn(payloads[1]);
  expect(secondCode).not.toBe(firstCode);
  await recipient.client.action(api.invitations.accept, { token: secondCode });
  expect(
    JSON.stringify(
      await org.owner.client.query(api.invitations.list, {
        organizationId: org.organizationId,
        paginationOpts,
        contextKey,
      }),
    ),
  ).not.toContain("private provider body");
});

it("paginates every owned organization without leaking another account's membership", async () => {
  const t = platformTest(),
    user = await actor(t),
    outsider = await actor(t);
  await t.run(async (ctx) => {
    for (let index = 0; index < 55; index++) {
      const organizationId = await ctx.db.insert("organizations", {
        name: `Page ${index}`,
        slug: `page-${index}`,
        ownerCount: 1,
        memberCount: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      await ctx.db.insert("memberships", {
        organizationId,
        authUserId: user.userId,
        name: "Page owner",
        email: user.email,
        role: "owner",
        state: "active",
        version: 1,
        joinedAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
  });
  const first = await user.client.query(api.organizations.listMine, {
    paginationOpts: { numItems: 100, cursor: null },
    contextKey,
  });
  expect(first.page).toHaveLength(50);
  expect(first.isDone).toBe(false);
  const second = await user.client.query(api.organizations.listMine, {
    paginationOpts: { numItems: 100, cursor: first.continueCursor },
    contextKey,
  });
  expect(second.page).toHaveLength(5);
  expect(second.isDone).toBe(true);
  expect(new Set([...first.page, ...second.page].map((org) => org.id)).size).toBe(55);
  expect(
    (await outsider.client.query(api.organizations.listMine, { paginationOpts, contextKey })).page,
  ).toEqual([]);
});
it("asks for a recent login only to make someone a manager", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-15T15:00:00Z") });
  const t = platformTest(),
    org = await organization(t),
    viewer = await join(t, org, "viewer"),
    second = await join(t, org, "owner");
  const guests = await Promise.all(Array.from({ length: 3 }, () => actor(t)));
  const { organizationId } = org;
  type Client = typeof org.owner.client;
  const send = (client: Client, email: string, role: MembershipRole) =>
    client.action(api.invitations.send, { organizationId, email, role });
  const change = (
    client: Client,
    target: { membershipId: Id<"memberships"> },
    role: MembershipRole,
    expectedVersion: number,
  ) =>
    client.mutation(api.organizations.changeRole, {
      organizationId,
      membershipId: target.membershipId,
      role,
      expectedVersion,
    });
  vi.setSystemTime(Date.now() + 16 * 60_000);
  const { client } = org.owner;
  for (const role of ["owner", "admin"] as const) {
    await expect(send(client, guests[0]!.email, role)).rejects.toThrow("RECENT_LOGIN_REQUIRED");
    await expect(change(client, viewer.member, role, 1)).rejects.toThrow("RECENT_LOGIN_REQUIRED");
  }
  // Without the role the answer stays the one about the role.
  await expect(send(viewer.client, guests[0]!.email, "admin")).rejects.toThrow("ACCESS_DENIED");
  expect((await send(client, guests[1]!.email, "operator")).delivered).toBe(true);
  await change(client, viewer.member, "developer", 1);
  await change(client, second.member, "admin", 1);

  const again = await loginAgain(t, org.owner.userId);
  expect((await send(again, guests[0]!.email, "admin")).delivered).toBe(true);
  await change(again, viewer.member, "admin", 2);
  await change(again, second.member, "owner", 2);
});

it("bounds the invitations one address receives a day, across organizations and revocations", async () => {
  // Midday UTC; every step stays inside the same UTC day.
  vi.useFakeTimers({ now: Date.UTC(2026, 5, 15, 12) });
  const t = platformTest(),
    first = await organization(t),
    second = await organization(t),
    third = await organization(t),
    recipient = await actor(t);
  const [local, domain] = recipient.email.split("@");
  // The spellings the project treats as one address.
  const spellings = [
    recipient.email,
    ` ${recipient.email.toUpperCase()} `,
    `${local}@${domain!.toUpperCase()}`,
  ];
  const send = (org: typeof first, email: string) =>
    org.owner.client.action(api.invitations.send, {
      organizationId: org.organizationId,
      email,
      role: "viewer",
    });
  const received = async () =>
    t.run((ctx) =>
      ctx.db
        .query("invitations")
        .collect()
        .then((rows) => rows.filter((row) => row.email === recipient.email).length),
    );
  // Send, revoke and send again, a minute apart, alternating organization and spelling.
  for (let i = 0; i < 10; i++) {
    vi.setSystemTime(Date.now() + 60_000);
    const org = [first, second][i % 2]!;
    const { invitationId, delivered } = await send(org, spellings[i % 3]!);
    expect(delivered).toBe(true);
    if (i < 9)
      await org.owner.client.mutation(api.invitations.revoke, {
        organizationId: org.organizationId,
        invitationId,
      });
    // With the day spent, what this organization still has pending answers first.
    else {
      await expect(send(org, recipient.email)).rejects.toThrow("INVITATION_PENDING");
      await org.owner.client.mutation(api.invitations.revoke, {
        organizationId: org.organizationId,
        invitationId,
      });
    }
  }
  vi.setSystemTime(Date.now() + 60_000);
  for (const org of [first, second, third])
    for (const email of spellings) {
      const refusal: unknown = await send(org, email).catch((error: unknown) => error);
      // The code alone: no count, date or organization of whoever spent the day.
      expect(refusal).toMatchObject({ data: { code: "INVITATION_DAILY_LIMIT" } });
      expect(Object.keys((refusal as { data: object }).data)).toEqual(["code"]);
    }
  expect(await received()).toBe(10);
  // Another address keeps its own budget, with no effect from this one's.
  expect((await send(third, (await actor(t)).email)).delivered).toBe(true);
  // The next UTC day opens it again.
  vi.setSystemTime(new Date("2026-06-16T00:00:00Z"));
  first.owner.client = await loginAgain(t, first.owner.userId);
  expect((await send(first, recipient.email)).delivered).toBe(true);
});

it("holds the daily invitation budget under concurrent sends from several organizations", async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 5, 15, 12) });
  const t = platformTest(),
    recipient = await actor(t);
  const orgs = [];
  for (let i = 0; i < 13; i++) orgs.push(await organization(t));
  const outcomes = [];
  // Three at a time: the minute budget of the address.
  for (let i = 0; i < orgs.length; i += 3) {
    vi.setSystemTime(Date.now() + 60_000);
    outcomes.push(
      ...(await Promise.allSettled(
        orgs.slice(i, i + 3).map((org) =>
          org.owner.client.action(api.invitations.send, {
            organizationId: org.organizationId,
            email: recipient.email,
            role: "viewer",
          }),
        ),
      )),
    );
  }
  const sent = outcomes.filter((outcome) => outcome.status === "fulfilled");
  expect(sent.map((outcome) => outcome.value.delivered)).toEqual(Array(10).fill(true));
  const refused = outcomes.filter((outcome) => outcome.status === "rejected");
  expect(refused.map((outcome) => outcome.reason.data)).toEqual(
    Array(3).fill({ code: "INVITATION_DAILY_LIMIT" }),
  );
  const rows = await t.run((ctx) => ctx.db.query("invitations").collect());
  expect(rows).toHaveLength(10);
});

const configurePlans = (t: PlatformTest) =>
  t.mutation(internal.plans.configure, {
    enabled: true,
    expectedVersion: 0,
    filesBytes: 10 * 2 ** 30,
    databaseBytes: 2 ** 30,
    freeMonthlyCents: 10_000,
    admissionsUntil: Date.now() + 86_400_000,
    evidence: "synthetic-local-proof",
  });
/** The Sandbox plan on `org`: two members at most, the owner included. */
async function sandboxPlan(t: PlatformTest, org: Awaited<ReturnType<typeof organization>>) {
  await configurePlans(t);
  await org.owner.client.mutation(api.plans.claimFree, { organizationId: org.organizationId });
}

it("refuses to send an invitation without a free member slot, and nothing of it remains", async () => {
  const t = platformTest(),
    org = await organization(t);
  await sandboxPlan(t, org);
  await join(t, org, "viewer");
  const recipient = await actor(t);
  const send = () =>
    org.owner.client.action(api.invitations.send, {
      organizationId: org.organizationId,
      email: recipient.email,
      role: "viewer",
    });
  // More refusals than the minute and the day of an address allow: none of them is spent.
  for (let i = 0; i < 12; i++) await expect(send()).rejects.toThrow("QUOTA_EXCEEDED");
  expect(await t.query(internal.mail.inbox, { email: recipient.email })).toEqual([]);
  const { page } = await org.owner.client.query(api.invitations.list, {
    organizationId: org.organizationId,
    paginationOpts,
    contextKey,
  });
  expect(page.map((invitation) => invitation.email)).not.toContain(recipient.email);
  // Without the role, the answer stays the one about the role: the limit is the managers' business.
  await expect(
    recipient.client.action(api.invitations.send, {
      organizationId: org.organizationId,
      email: "outra@example.test",
      role: "viewer",
    }),
  ).rejects.toThrow("ACCESS_DENIED");
  const member = (
    await org.owner.client.query(api.organizations.members, {
      organizationId: org.organizationId,
      paginationOpts,
      contextKey,
    })
  ).page.find((row) => row.role === "viewer")!;
  await org.owner.client.mutation(api.organizations.removeMember, {
    organizationId: org.organizationId,
    membershipId: member.id,
    expectedVersion: member.version,
  });
  expect((await send()).delivered).toBe(true);
});

it("refuses to send while the plan admits nobody, as the acceptance would", async () => {
  const t = platformTest(),
    org = await organization(t),
    recipient = await actor(t);
  const { token } = await invite(t, org.owner, org, recipient, "viewer");
  const other = await actor(t);
  const both = async (code: string) => {
    await expect(
      org.owner.client.action(api.invitations.send, {
        organizationId: org.organizationId,
        email: other.email,
        role: "viewer",
      }),
    ).rejects.toThrow(code);
    await expect(recipient.client.action(api.invitations.accept, { token })).rejects.toThrow(code);
  };
  // The plans open for the platform before this organization has one, then its plan ends.
  await configurePlans(t);
  await both("PLAN_REQUIRED");
  await org.owner.client.mutation(api.plans.claimFree, { organizationId: org.organizationId });
  await t.run(async (ctx) => {
    const plan = (await ctx.db.query("usagePlans").collect()).find(
      (row) => row.organizationId === org.organizationId,
    )!;
    await ctx.db.patch("usagePlans", plan._id, { endsAt: Date.now() });
  });
  await both("PLAN_INACTIVE");
});

it("sending holds no slot: the acceptance decides, and a pending invitation answers first", async () => {
  const t = platformTest(),
    org = await organization(t);
  await sandboxPlan(t, org);
  const first = await actor(t),
    second = await actor(t);
  // One slot left, two invitations.
  const toFirst = await invite(t, org.owner, org, first, "viewer");
  const toSecond = await invite(t, org.owner, org, second, "viewer");
  await first.client.action(api.invitations.accept, { token: toFirst.token });
  const refusal: unknown = await second.client
    .action(api.invitations.accept, { token: toSecond.token })
    .catch((error: unknown) => error);
  // The code alone: neither the limit nor how many members the organization has.
  expect((refusal as { data: unknown }).data).toEqual({ code: "QUOTA_EXCEEDED" });
  // The invitation stays valid, for the preview and for sending it again.
  expect(
    (await second.client.action(api.invitations.preview, { token: toSecond.token }))
      .organizationName,
  ).toBe("Organização de teste");
  await expect(
    org.owner.client.action(api.invitations.send, {
      organizationId: org.organizationId,
      email: second.email,
      role: "viewer",
    }),
  ).rejects.toThrow("INVITATION_PENDING");
});
