import { describe, expect, it } from "vite-plus/test";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  membership,
  platformTest,
  type PlatformTest,
  type Role,
  signedIn,
  usePlatformEnvironment,
} from "../../../tests/helpers/platform";

usePlatformEnvironment({
  siteUrl: "http://localhost:5182",
  convexSiteUrl: "http://127.0.0.1:3225",
  secret: "synthetic-secret-for-offline-local-tests-only",
  now: Date.UTC(2026, 5, 15, 15),
});
const contextKey = "pessoas",
  paginationOpts = { numItems: 50, cursor: null };
const company = {
  cnpj: "00000000000191",
  name: "Empresa sintética",
  address: {
    street: "Rua sintética",
    number: "1",
    complement: "",
    district: "Centro",
    city: "Cidade sintética",
    state: "SP",
    postalCode: "01000-000",
  },
};
async function organization(t: PlatformTest, name: string) {
  const owner = await signedIn(t, { name });
  const { organizationId } = await owner.client.mutation(api.organizations.create, {
    name: "Organização de teste",
    slug: `org-${crypto.randomUUID()}`,
  });
  const { companyId } = await owner.client.mutation(api.companies.create, {
    ...company,
    organizationId,
  });
  return { ...owner, organizationId, companyId };
}
type Org = Awaited<ReturnType<typeof organization>>;
async function join(t: PlatformTest, org: Org, role: Role, name = "Bia Souza") {
  const person = await signedIn(t, { name });
  const membershipId = await membership(t, org.organizationId, person.user, role);
  await t.run(async (ctx) => {
    const row = (await ctx.db.get("organizations", org.organizationId))!;
    await ctx.db.patch("organizations", row._id, { memberCount: row.memberCount + 1 });
  });
  return { ...person, membershipId };
}
const activity = async (client: Org["client"], organizationId: Id<"organizations">) =>
  (
    await client.query(api.organizations.activity, { organizationId, paginationOpts, contextKey })
  ).page.map(({ action, actor, affected }) => ({ action, actor, affected }));
const history = async (client: Org["client"], org: Org) =>
  (
    await client.query(api.companies.activity, {
      organizationId: org.organizationId,
      companyId: org.companyId,
      paginationOpts,
      contextKey,
    })
  ).page.map(({ action, actor, affected }) => ({ action, actor, affected }));

describe("quem fez e quem foi afetado", () => {
  it("nomeia as pessoas da própria organização, e quem saiu fica sem o e-mail", async () => {
    const t = platformTest(),
      org = await organization(t, "Ana Dona"),
      bia = await join(t, org, "viewer");
    const scope = { organizationId: org.organizationId, membershipId: bia.membershipId };
    const ana = expect.objectContaining({ name: "Ana Dona", email: org.user.email });
    await org.client.mutation(api.organizations.changeRole, {
      ...scope,
      role: "operator",
      expectedVersion: 1,
    });
    await org.client.mutation(api.companies.setGrant, {
      ...scope,
      companyId: org.companyId,
      allowed: true,
      expectedMembershipVersion: 2,
      expectedGrantVersion: 0,
    });
    const here = { kind: "member", id: bia.membershipId, name: "Bia Souza", email: bia.user.email };
    expect((await activity(org.client, org.organizationId))[0]).toEqual({
      action: "member.role-changed",
      actor: ana,
      affected: here,
    });
    expect(await history(org.client, org)).toEqual([
      { action: "company.granted", actor: ana, affected: here },
      { action: "company.created", actor: ana, affected: null },
    ]);
    await org.client.action(api.invitations.send, {
      organizationId: org.organizationId,
      email: "caio@development.invalid",
      role: "viewer",
    });
    expect((await activity(org.client, org.organizationId))[0]).toMatchObject({
      action: "invitation.sent",
      actor: ana,
      affected: { kind: "invited", email: "caio@development.invalid" },
    });

    await org.client.mutation(api.organizations.removeMember, { ...scope, expectedVersion: 2 });
    // The account adopts another address after leaving, and the organization never reads it. The
    // corrected name reaches every copy (RIGHTS.md), and it is the one shown.
    await t.run((ctx) =>
      ctx.db.patch("memberships", bia.membershipId, {
        email: "nova-vida@development.invalid",
        name: "Beatriz Souza",
      }),
    );
    const gone = { ...here, name: "Beatriz Souza", email: null };
    const after = await activity(org.client, org.organizationId);
    expect(after[0]).toEqual({ action: "member.removed", actor: ana, affected: gone });
    expect((await history(org.client, org))[0]).toMatchObject({ affected: gone });
    expect(JSON.stringify([after, await history(org.client, org)])).not.toContain("nova-vida");
  });

  it("diz Freecorps, sistema, chave de API e não registrado sem inventar uma pessoa", async () => {
    const t = platformTest(),
      org = await organization(t, "Ana Dona"),
      other = await organization(t, "Zoé Alheia"),
      stranger = await join(t, other, "viewer", "Yuri Alheio");
    const invited = await other.client.action(api.invitations.send, {
      organizationId: other.organizationId,
      email: "xavier@development.invalid",
      role: "viewer",
    });
    await t.run(async (ctx) => {
      const organizationId = org.organizationId;
      const row = (
        actorUserId: string,
        action: "organization.updated" | "member.removed" | "invitation.revoked",
        target: string,
      ) =>
        ctx.db.insert("organizationAudit", {
          organizationId,
          actorUserId,
          action,
          target,
          createdAt: 1,
        });
      await row("operator:freecorps", "organization.updated", organizationId);
      await row("system", "organization.updated", organizationId);
      await row("key:abc", "organization.updated", organizationId);
      // References to people and an invitation of another organization.
      await row(other.user._id, "member.removed", stranger.membershipId);
      await row(stranger.user._id, "invitation.revoked", invited.invitationId);
      await ctx.db.insert("companyAudit", {
        organizationId,
        companyId: org.companyId,
        actorUserId: other.user._id,
        action: "company.granted",
        targetMembershipId: stranger.membershipId,
        createdAt: 1,
      });
      await ctx.db.insert("companyAudit", {
        organizationId,
        companyId: org.companyId,
        actorUserId: "system",
        action: "company.revoked",
        createdAt: 1,
      });
    });
    const unknown = { kind: "unknown" };
    const page = await activity(org.client, org.organizationId);
    expect(page.slice(0, 5)).toEqual([
      { action: "invitation.revoked", actor: unknown, affected: unknown },
      { action: "member.removed", actor: unknown, affected: unknown },
      { action: "organization.updated", actor: { kind: "api-key" }, affected: null },
      { action: "organization.updated", actor: { kind: "system" }, affected: null },
      { action: "organization.updated", actor: { kind: "freecorps" }, affected: null },
    ]);
    const lines = await history(org.client, org);
    expect(lines.slice(0, 2)).toEqual([
      { action: "company.revoked", actor: { kind: "system" }, affected: unknown },
      { action: "company.granted", actor: unknown, affected: unknown },
    ]);
    expect(JSON.stringify([page, lines])).not.toMatch(/Alhei|xavier/);
  });

  it("só proprietário e administrador leem; os outros papéis e quem é de fora são recusados", async () => {
    const t = platformTest(),
      org = await organization(t, "Ana Dona"),
      outsider = await organization(t, "Zoé Alheia");
    await t.mutation(internal.access.grant, { authUserId: outsider.user._id, role: "operator" });
    const admin = await join(t, org, "admin");
    expect(await activity(admin.client, org.organizationId)).toEqual(
      await activity(org.client, org.organizationId),
    );
    expect(await history(admin.client, org)).toEqual(await history(org.client, org));
    const refused = [outsider];
    for (const role of ["developer", "operator", "viewer"] as const) {
      const person = await join(t, org, role);
      // Even with the company granted, the history stays with the managers.
      await org.client.mutation(api.companies.setGrant, {
        organizationId: org.organizationId,
        companyId: org.companyId,
        membershipId: person.membershipId,
        allowed: true,
        expectedMembershipVersion: 1,
        expectedGrantVersion: 0,
      });
      refused.push({ ...org, ...person });
    }
    for (const { client } of refused) {
      await expect(activity(client, org.organizationId)).rejects.toThrow("ACCESS_DENIED");
      await expect(history(client, org)).rejects.toThrow("ACCESS_DENIED");
    }
  });
});
