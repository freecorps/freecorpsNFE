import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { awaitingErasure, findMembership } from "./organizationAccess";

/**
 * Who did something, or to whom, in the activity lists of the organization and of its companies
 * (#1362). Only owners and admins read them, the same roles that read the member and invitation
 * lists, and a person comes only from the membership or invitation of that organization.
 */
export const auditPerson = v.union(
  v.object({
    kind: v.literal("member"),
    id: v.id("memberships"),
    name: v.string(),
    /**
     * Null for whoever left: the membership follows the account's e-mail even after the removal,
     * and an address adopted later is not the organization's to see.
     */
    email: v.union(v.string(), v.null()),
  }),
  v.object({ kind: v.literal("invited"), email: v.string() }),
  v.object({
    kind: v.union(
      v.literal("deleted-account"),
      v.literal("freecorps"),
      v.literal("api-key"),
      v.literal("system"),
      /** Nothing in this organization answers for the reference. */
      v.literal("unknown"),
    ),
  }),
);
export type AuditPerson = Infer<typeof auditPerson>;

/**
 * Reads the people of one page: at most one membership per distinct actor and one row per target.
 * The caller has already checked the organization and the manager role.
 */
export function auditPeople(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const actors = new Map<string, Promise<AuditPerson>>();
  const person = (member: Doc<"memberships"> | null): AuditPerson => {
    if (member?.organizationId !== organizationId) return { kind: "unknown" };
    // The deletion of the account leaves the membership without an address (RIGHTS.md).
    if (!member.email) return { kind: "deleted-account" };
    return {
      kind: "member",
      id: member._id,
      name: member.name,
      email: member.state === "active" ? member.email : null,
    };
  };
  async function readActor(actor: string): Promise<AuditPerson> {
    if (actor.startsWith("operator:")) return { kind: "freecorps" };
    if (actor.startsWith("key:")) return { kind: "api-key" };
    if (actor === "system") return { kind: "system" };
    return person(await findMembership(ctx, organizationId, actor));
  }
  function actor(ref: string) {
    const known = actors.get(ref);
    if (known) return known;
    const read = readActor(ref);
    actors.set(ref, read);
    return read;
  }
  async function member(ref: string | undefined) {
    const id = ref ? ctx.db.normalizeId("memberships", ref) : null;
    return person(id ? await ctx.db.get("memberships", id) : null);
  }
  async function invited(ref: string): Promise<AuditPerson> {
    const id = ctx.db.normalizeId("invitations", ref);
    const invitation = id ? await ctx.db.get("invitations", id) : null;
    if (invitation?.organizationId !== organizationId) return { kind: "unknown" };
    return !invitation.email || (await awaitingErasure(ctx, invitation))
      ? { kind: "deleted-account" }
      : { kind: "invited", email: invitation.email };
  }
  return { actor, member, invited };
}
