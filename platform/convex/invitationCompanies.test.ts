import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { MembershipRole } from "../../packages/contracts/src/organizations";
import { invitationCompanyLimit } from "../../packages/contracts/src/companies";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { platformTest, type PlatformTest, signedIn } from "../../tests/helpers/platform";

// #32: the companies chosen in an invitation, revalidated and granted on acceptance.

const paginationOpts = { numItems: 50, cursor: null };
const contextKey = "invitation-companies";
const address = {
  street: "Rua sintética",
  number: "1",
  complement: "",
  district: "Centro",
  city: "Cidade sintética",
  state: "SP",
  postalCode: "01000-000",
};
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
});

type Actor = Awaited<ReturnType<typeof actor>>;
type Org = Awaited<ReturnType<typeof organization>>;
async function actor(t: PlatformTest) {
  const { user, client } = await signedIn(t);
  return { email: user.email, userId: user._id, client };
}
/** An organization with three companies: the first through the console, the others copied. */
async function organization(t: PlatformTest) {
  const owner = await actor(t);
  const org = await owner.client.mutation(api.organizations.create, {
    name: "Organização sintética",
    slug: `org-${crypto.randomUUID()}`,
  });
  const { companyId } = await owner.client.mutation(api.companies.create, {
    organizationId: org.organizationId,
    cnpj: "00000000000191",
    name: "Empresa Alfa",
    address,
  });
  const copy = (cnpj: string, name: string) =>
    t.run(async (ctx) => {
      const { _id, _creationTime, ...company } = (await ctx.db.get("companies", companyId))!;
      return ctx.db.insert("companies", { ...company, cnpj, name });
    });
  const companies = {
    alfa: companyId,
    beta: await copy("11222333000181", "Empresa Beta"),
    gama: await copy("11444777000161", "Empresa Gama"),
  };
  return { owner, companies, ...org };
}
async function send(
  issuer: Actor,
  org: Org,
  recipient: Actor,
  role: MembershipRole,
  companyIds?: Id<"companies">[],
) {
  return issuer.client.action(api.invitations.send, {
    organizationId: org.organizationId,
    email: recipient.email,
    role,
    ...(companyIds ? { companyIds } : {}),
  });
}
async function tokenFor(t: PlatformTest, recipient: Actor) {
  const inbox = await t.query(internal.mail.inbox, { email: recipient.email });
  return inbox.find((m) => m.type === "organization-invitation")!.otp;
}
async function invite(
  t: PlatformTest,
  issuer: Actor,
  org: Org,
  recipient: Actor,
  role: MembershipRole,
  companyIds?: Id<"companies">[],
) {
  const result = await send(issuer, org, recipient, role, companyIds);
  expect(result.delivered).toBe(true);
  return { ...result, token: await tokenFor(t, recipient) };
}
/** The member of `org` joins with `role` and no company. */
async function join(t: PlatformTest, org: Org, role: MembershipRole) {
  const person = await actor(t);
  const { token } = await invite(t, org.owner, org, person, role);
  await person.client.action(api.invitations.accept, { token });
  const context = await person.client.query(api.organizations.context, {
    slug: org.slug,
    contextKey,
  });
  return { ...person, member: context! };
}
/** The companies the person sees in the console, by name: the observable effect of a grant. */
async function visible(person: Actor, org: Org) {
  const { page } = await person.client.query(api.companies.list, {
    organizationId: org.organizationId,
    contextKey,
    paginationOpts,
  });
  return page.map((company) => company.name).sort();
}
async function invitations(org: Org) {
  return (
    await org.owner.client.query(api.invitations.list, {
      organizationId: org.organizationId,
      paginationOpts,
      contextKey,
    })
  ).page;
}
function grantAudits(t: PlatformTest) {
  return t.run(async (ctx) =>
    (await ctx.db.query("companyAudit").collect()).filter((e) => e.action === "company.granted"),
  );
}
async function membershipOf(t: PlatformTest, org: Org, person: Actor) {
  return t.run((ctx) =>
    ctx.db
      .query("memberships")
      .withIndex("by_organizationId_and_authUserId", (q) =>
        q.eq("organizationId", org.organizationId).eq("authUserId", person.userId),
      )
      .unique(),
  );
}

it("shows role and companies in the summary and the preview, then grants exactly them", async () => {
  const t = platformTest(),
    org = await organization(t),
    recipient = await actor(t);
  const { alfa, beta } = org.companies;
  const invitation = await invite(t, org.owner, org, recipient, "operator", [alfa, beta, alfa]);
  expect(await invitations(org)).toMatchObject([
    {
      role: "operator",
      status: "pending",
      companyAccess: "granted",
      companies: [
        { companyId: alfa, name: "Empresa Alfa" },
        { companyId: beta, name: "Empresa Beta" },
      ],
    },
  ]);
  expect(
    await recipient.client.action(api.invitations.preview, { token: invitation.token }),
  ).toMatchObject({
    role: "operator",
    companyAccess: "granted",
    companies: [
      { companyId: alfa, name: "Empresa Alfa" },
      { companyId: beta, name: "Empresa Beta" },
    ],
  });
  expect(
    await recipient.client.action(api.invitations.accept, { token: invitation.token }),
  ).toMatchObject({
    companyAccess: "granted",
    granted: [
      { companyId: alfa, name: "Empresa Alfa" },
      { companyId: beta, name: "Empresa Beta" },
    ],
    dropped: [],
  });
  expect(await visible(recipient, org)).toEqual(["Empresa Alfa", "Empresa Beta"]);
  const audits = await grantAudits(t);
  expect(audits.map((a) => a.companyId).sort()).toEqual([alfa, beta].sort());
  // The issuer's authority is the one recorded on each grant.
  expect(new Set(audits.map((a) => a.actorUserId))).toEqual(new Set([org.owner.userId]));
});

it("keeps invitations without companies valid and grants nothing", async () => {
  const t = platformTest(),
    org = await organization(t),
    recipient = await actor(t);
  const invitation = await invite(t, org.owner, org, recipient, "viewer");
  expect((await invitations(org))[0]).toMatchObject({ companyAccess: "granted", companies: [] });
  expect(
    await recipient.client.action(api.invitations.accept, { token: invitation.token }),
  ).toMatchObject({ companyAccess: "granted", granted: [], dropped: [] });
  expect(await visible(recipient, org)).toEqual([]);
  expect(await grantAudits(t)).toEqual([]);
});

it.each(["owner", "admin"] as const)(
  "%s reaches every company without a list and refuses one in the invitation",
  async (role) => {
    const t = platformTest(),
      org = await organization(t),
      recipient = await actor(t);
    await expect(send(org.owner, org, recipient, role, [org.companies.alfa])).rejects.toThrow(
      "INVALID_INVITATION_COMPANIES",
    );
    expect(await invitations(org)).toEqual([]);
    const invitation = await invite(t, org.owner, org, recipient, role, []);
    expect(
      await recipient.client.action(api.invitations.preview, { token: invitation.token }),
    ).toMatchObject({ companyAccess: "all", companies: [] });
    expect(
      await recipient.client.action(api.invitations.accept, { token: invitation.token }),
    ).toMatchObject({ companyAccess: "all", granted: [], dropped: [] });
    expect(await visible(recipient, org)).toEqual(["Empresa Alfa", "Empresa Beta", "Empresa Gama"]);
    expect(await grantAudits(t)).toEqual([]);
  },
);

it.each(["developer", "operator", "viewer"] as const)(
  "refuses an invitation with companies from a %s",
  async (role) => {
    const t = platformTest(),
      org = await organization(t),
      issuer = await join(t, org, role),
      recipient = await actor(t);
    await expect(send(issuer, org, recipient, "viewer", [org.companies.alfa])).rejects.toThrow(
      "ACCESS_DENIED",
    );
    expect(await invitations(org)).toHaveLength(1); // Only the issuer's own, accepted.
  },
);

it("refuses another organization's or a removed company and more companies than the limit", async () => {
  const t = platformTest(),
    org = await organization(t),
    other = await organization(t),
    recipient = await actor(t);
  await expect(
    send(org.owner, org, recipient, "operator", [org.companies.alfa, other.companies.alfa]),
  ).rejects.toThrow("COMPANY_UNAVAILABLE");
  // A removed company gets the same answer as another organization's.
  await org.owner.client.mutation(api.companies.remove, {
    organizationId: org.organizationId,
    companyId: org.companies.beta,
    expectedVersion: 1,
    confirmation: "11.222.333/0001-81",
  });
  await expect(send(org.owner, org, recipient, "operator", [org.companies.beta])).rejects.toThrow(
    "COMPANY_UNAVAILABLE",
  );
  const many = await t.run(async (ctx) => {
    const { _id, _creationTime, ...company } = (await ctx.db.get("companies", org.companies.alfa))!;
    return Promise.all(
      Array.from({ length: invitationCompanyLimit + 1 }, (_, i) =>
        ctx.db.insert("companies", { ...company, name: `Empresa ${i}` }),
      ),
    );
  });
  await expect(send(org.owner, org, recipient, "operator", many)).rejects.toThrow(
    "INVALID_INVITATION_COMPANIES",
  );
  expect(await invitations(org)).toEqual([]);
  await invite(t, org.owner, org, recipient, "operator", many.slice(0, invitationCompanyLimit));
  expect((await invitations(org))[0]!.companies).toHaveLength(invitationCompanyLimit);
});

it("drops a company removed between invitation and acceptance and grants the others", async () => {
  const t = platformTest(),
    org = await organization(t),
    recipient = await actor(t);
  const { alfa, beta } = org.companies;
  const invitation = await invite(t, org.owner, org, recipient, "operator", [alfa, beta]);
  await org.owner.client.mutation(api.companies.remove, {
    organizationId: org.organizationId,
    companyId: beta,
    expectedVersion: 1,
    confirmation: "11.222.333/0001-81",
  });
  expect((await invitations(org))[0]!.companies).toEqual([
    { companyId: alfa, name: "Empresa Alfa" },
    { companyId: beta, name: null },
  ]);
  expect(
    (await recipient.client.action(api.invitations.preview, { token: invitation.token })).companies,
  ).toEqual([
    { companyId: alfa, name: "Empresa Alfa" },
    { companyId: beta, name: null },
  ]);
  expect(
    await recipient.client.action(api.invitations.accept, { token: invitation.token }),
  ).toMatchObject({
    granted: [{ companyId: alfa, name: "Empresa Alfa" }],
    dropped: [{ companyId: beta, reason: "company-unavailable" }],
  });
  expect(await visible(recipient, org)).toEqual(["Empresa Alfa"]);
});

it.each(["issuer-demoted", "issuer-removed", "expired", "revoked"] as const)(
  "grants nothing when the invitation is %s before acceptance",
  async (change) => {
    const t = platformTest(),
      org = await organization(t),
      issuer = await join(t, org, "admin"),
      recipient = await actor(t);
    const invitation = await invite(t, issuer, org, recipient, "operator", [org.companies.alfa]);
    if (change === "issuer-demoted")
      await org.owner.client.mutation(api.organizations.changeRole, {
        organizationId: org.organizationId,
        membershipId: issuer.member.membershipId,
        expectedVersion: issuer.member.membershipVersion,
        role: "operator",
      });
    if (change === "issuer-removed")
      await org.owner.client.mutation(api.organizations.removeMember, {
        organizationId: org.organizationId,
        membershipId: issuer.member.membershipId,
        expectedVersion: issuer.member.membershipVersion,
      });
    if (change === "expired")
      await t.run((ctx) =>
        ctx.db.patch("invitations", invitation.invitationId, { expiresAt: Date.now() - 1 }),
      );
    if (change === "revoked")
      await org.owner.client.mutation(api.invitations.revoke, {
        organizationId: org.organizationId,
        invitationId: invitation.invitationId,
      });
    await expect(
      recipient.client.action(api.invitations.preview, { token: invitation.token }),
    ).rejects.toThrow("INVITATION_UNAVAILABLE");
    await expect(
      recipient.client.action(api.invitations.accept, { token: invitation.token }),
    ).rejects.toThrow("INVITATION_UNAVAILABLE");
    expect(await membershipOf(t, org, recipient)).toBeNull();
    expect(await grantAudits(t)).toEqual([]);
  },
);

it("accepting twice neither duplicates nor widens the grants", async () => {
  const t = platformTest(),
    org = await organization(t),
    recipient = await actor(t);
  const invitation = await invite(t, org.owner, org, recipient, "viewer", [org.companies.alfa]);
  await recipient.client.action(api.invitations.accept, { token: invitation.token });
  await expect(
    recipient.client.action(api.invitations.accept, { token: invitation.token }),
  ).rejects.toThrow("INVITATION_UNAVAILABLE");
  const membership = (await membershipOf(t, org, recipient))!;
  const grants = await t.run((ctx) =>
    ctx.db
      .query("companyGrants")
      .withIndex("by_membershipId_and_membershipEpoch_and_active", (q) =>
        q.eq("membershipId", membership._id),
      )
      .collect(),
  );
  expect(grants).toHaveLength(1);
  expect(grants[0]).toMatchObject({ companyId: org.companies.alfa, active: true, version: 1 });
  expect(await grantAudits(t)).toHaveLength(1);
  expect(await visible(recipient, org)).toEqual(["Empresa Alfa"]);
});

it("a pending invitation keeps its companies; a new one after revocation carries only its own", async () => {
  const t = platformTest(),
    org = await organization(t),
    recipient = await actor(t);
  const { alfa, beta, gama } = org.companies;
  const first = await invite(t, org.owner, org, recipient, "operator", [alfa, beta]);
  // Sending again while the first is pending changes nothing.
  await expect(send(org.owner, org, recipient, "operator", [gama])).rejects.toThrow(
    "INVITATION_PENDING",
  );
  expect((await invitations(org)).map((i) => i.companies.map((c) => c.name))).toEqual([
    ["Empresa Alfa", "Empresa Beta"],
  ]);
  await org.owner.client.mutation(api.invitations.revoke, {
    organizationId: org.organizationId,
    invitationId: first.invitationId,
  });
  const second = await invite(t, org.owner, org, recipient, "operator", [gama]);
  await expect(
    recipient.client.action(api.invitations.accept, { token: first.token }),
  ).rejects.toThrow("INVITATION_UNAVAILABLE");
  expect(
    await recipient.client.action(api.invitations.accept, { token: second.token }),
  ).toMatchObject({ granted: [{ companyId: gama, name: "Empresa Gama" }], dropped: [] });
  expect(await visible(recipient, org)).toEqual(["Empresa Gama"]);
});

it("a member removed and invited again gets only the new invitation's companies", async () => {
  const t = platformTest(),
    org = await organization(t),
    recipient = await actor(t);
  const { alfa, beta } = org.companies;
  const first = await invite(t, org.owner, org, recipient, "operator", [alfa, beta]);
  await recipient.client.action(api.invitations.accept, { token: first.token });
  const member = (await membershipOf(t, org, recipient))!;
  await org.owner.client.mutation(api.organizations.removeMember, {
    organizationId: org.organizationId,
    membershipId: member._id,
    expectedVersion: member.version,
  });
  const second = await invite(t, org.owner, org, recipient, "operator", [alfa]);
  expect(
    await recipient.client.action(api.invitations.accept, { token: second.token }),
  ).toMatchObject({ granted: [{ companyId: alfa, name: "Empresa Alfa" }], dropped: [] });
  // The grant to Beta from the earlier membership does not come back.
  expect(await visible(recipient, org)).toEqual(["Empresa Alfa"]);
});

it("an invitation recorded before #32, without companies, is still accepted", async () => {
  const t = platformTest(),
    org = await organization(t),
    recipient = await actor(t);
  const invitation = await invite(t, org.owner, org, recipient, "viewer");
  const stored = await t.run((ctx) => ctx.db.get("invitations", invitation.invitationId));
  expect(stored).not.toHaveProperty("companyIds");
  expect(
    await recipient.client.action(api.invitations.accept, { token: invitation.token }),
  ).toMatchObject({ granted: [], dropped: [] });
});
