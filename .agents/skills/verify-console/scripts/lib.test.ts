import { describe, expect, it } from "vite-plus/test";
import { persistedState } from "./journeys.mjs";
import { stopDecision } from "./lib.mjs";

const seed = {
  data: {
    slug: "verificacao-1",
    companyId: "c1",
    projectId: "p1",
    providerId: "c2",
    idleId: "c3",
    idleProjectId: "p2",
    billing: { slug: "plano-verificacao-1" },
  },
  empty: { slug: "vazia-1" },
};

describe("veredito da captura", () => {
  it("lê o registro da jornada mesmo quando a primeira linha sugere sucesso", async () => {
    const data = {
      ...seed.data,
      organizationId: "o1",
      issuanceId: "nota",
      connectionId: "conexao",
    };
    const note = await persistedState("emissoes", data, async (path: string, args: unknown) => {
      expect(path).toBe("issuanceConsole:list");
      expect(args).toMatchObject({ organizationId: "o1", companyId: "c2", environment: "sandbox" });
      return {
        page: [
          { id: "outra", state: "authorized" },
          { id: "nota", state: "rejected" },
        ],
      };
    });
    expect(note).toBe("rejected");
    const event = await persistedState("stripe", data, async (path: string, args: unknown) => {
      expect(path).toBe("stripe:listEvents");
      expect(args).toMatchObject({ connectionId: "conexao" });
      return { page: [{ stripeEventId: "evt_outro", state: "issued" }] };
    });
    expect(event).toBeNull();
  });

});

describe("parada do dev", () => {
  const record = { startedBySkill: true, pid: 42, identity: "abc" };

  it("encerra só o dev que a skill iniciou, com a mesma identidade", () => {
    expect(stopDecision(record, "abc", true)).toMatchObject({ stop: true, keep: false });
    expect(stopDecision(null, null, false).stop).toBe(false);
    expect(stopDecision({ startedBySkill: false }, null, false).stop).toBe(false);
    expect(stopDecision(record, null, false)).toMatchObject({
      stop: false,
      keep: false,
      reason: /terminou/,
    });
    expect(stopDecision(record, "outro", true)).toMatchObject({
      stop: false,
      reason: /outro processo/,
    });
  });

  it("identidade ilegível com o PID vivo não encerra nem apaga o registro", () => {
    expect(stopDecision(record, null, true)).toMatchObject({
      stop: false,
      keep: true,
      reason: /identidade/,
    });
  });
});
