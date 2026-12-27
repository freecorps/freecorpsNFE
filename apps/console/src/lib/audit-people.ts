import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../platform/convex/_generated/api";

type Event = FunctionReturnType<typeof api.organizations.activity>["page"][number];
type Person = Event["actor"];

const others = {
  "deleted-account": "Conta excluída",
  freecorps: "Equipe Freecorps",
  "api-key": "Chave de API",
  system: "Sistema (automático)",
  unknown: "sem registro",
};
function nameOf(person: Person) {
  if (person.kind === "member") return `${person.name} (${person.email ?? "saiu da organização"})`;
  return person.kind === "invited" ? person.email : others[person.kind];
}
/**
 * The people of a line of the organization's activity or of the company's history (#1362), the
 * same in both: who was affected, when someone was, and who did it.
 */
export function eventPeople({ actor, affected }: Pick<Event, "actor" | "affected">) {
  if (!affected) return `Autor: ${nameOf(actor)}`;
  const self = actor.kind === "member" && affected.kind === "member" && actor.id === affected.id;
  return `Pessoa: ${nameOf(affected)} · Autor: ${self ? "a própria pessoa" : nameOf(actor)}`;
}
