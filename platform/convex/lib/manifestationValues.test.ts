import { describe, expect, it } from "vite-plus/test";
import {
  awarenessDeadline,
  isManifestTask,
  isSettled,
  manifestTask,
  outcomeOf,
  type SendFacts,
} from "./manifestationValues";

/** What each kind of send leaves on its row (#590). */
const read = (facts: SendFacts): SendFacts => ({ answeredAt: 1, readAt: 2, ...facts });
const sends = {
  registered: read({
    batchStatus: "128",
    status: "135",
    protocol: "891260000000001",
    registeredAt: "2026-09-14T09:00:01-03:00",
  }),
  duplicate: read({ batchStatus: "128", status: "573" }),
  rejected: read({ batchStatus: "128", status: "650" }),
  refused: read({ batchStatus: "108" }),
  timeout: { failure: "CERTIFICATE_TIMEOUT" },
  silent: {},
  unread: { answeredAt: 1 },
  unreadable: read({ unreadable: "MANIFESTATION_RESPONSE_INVALID" }),
  unsent: { unsent: "CERTIFICATE_NETWORK_ERROR" },
} satisfies Record<string, SendFacts>;
type Kind = keyof typeof sends;
const uncertain: Kind[] = ["timeout", "silent", "unread", "unreadable"];
const alone: Record<Kind, string> = {
  registered: "registered",
  duplicate: "already-registered",
  rejected: "rejected",
  refused: "not-processed",
  timeout: "uncertain",
  silent: "uncertain",
  unread: "uncertain",
  unreadable: "uncertain",
  unsent: "not-sent",
};

describe("desfecho da ciência a partir dos envios", () => {
  it("cada envio sozinho prova só o que diz", () => {
    expect(outcomeOf([])).toEqual({ state: "not-sent" });
    for (const kind of Object.keys(sends) as Kind[])
      expect(outcomeOf([sends[kind]]).state, kind).toBe(alone[kind]);
    expect(outcomeOf([sends.registered])).toEqual({
      state: "registered",
      code: "135",
      protocol: "891260000000001",
      registeredAt: "2026-09-14T09:00:01-03:00",
    });
    expect(outcomeOf([{ ...sends.registered, status: "136" }])).toMatchObject({ code: "136" });
  });

  it("em toda ordem de dois envios, o registro vence, a incerteza vence a recusa e o que não saiu não conta", () => {
    const rank = ["registered", "already-registered", "uncertain", "rejected", "not-processed"];
    for (const first of Object.keys(sends) as Kind[])
      for (const second of Object.keys(sends) as Kind[]) {
        const expected =
          rank.find((state) => alone[first] === state || alone[second] === state) ?? "not-sent";
        expect(outcomeOf([sends[first], sends[second]]).state, `${first}, ${second}`).toBe(
          expected,
        );
      }
  });

  it("a incerteza mostra o último código visto e só o registro ou a rejeição limpa fecham a nota", () => {
    for (const kind of uncertain)
      expect(outcomeOf([sends[kind], sends.rejected])).toEqual({ state: "uncertain", code: "650" });
    expect(outcomeOf([sends.silent])).toEqual({ state: "uncertain", code: null });
    const closed = (Object.keys(sends) as Kind[]).filter((k) => isSettled(outcomeOf([sends[k]])));
    expect(closed).toEqual(["registered", "duplicate", "rejected"]);
  });

  it("um retorno guardado e ainda não lido não vale pelos códigos que carrega", () => {
    expect(outcomeOf([{ answeredAt: 1, status: "135" }]).state).toBe("uncertain");
  });
});

describe("prazo da ciência", () => {
  // End of the tenth day in Brasília, whatever the offset the authority wrote.
  it.each([
    ["2026-09-12T12:01:00-03:00", "2026-09-23T00:00:00-03:00"],
    ["2026-09-12T00:00:00-03:00", "2026-09-23T00:00:00-03:00"],
    ["2026-09-12T23:59:59-03:00", "2026-09-23T00:00:00-03:00"],
    ["2026-09-13T01:30:00Z", "2026-09-23T00:00:00-03:00"],
    ["2026-12-28T10:00:00.5-04:00", "2027-01-08T00:00:00-03:00"],
  ])("autorizada em %s, vence em %s", (receivedAt, deadline) => {
    expect(awarenessDeadline(receivedAt)).toBe(Date.parse(deadline));
  });
  it.each([null, undefined, "", "2026-09-12", "2026-09-12T12:01:00", "ontem"])(
    "sem data legível (%s) não há prazo",
    (receivedAt) => {
      expect(awarenessDeadline(receivedAt)).toBeNull();
    },
  );
});

it("uma tarefa parecida com a da ciência não é a da ciência", () => {
  expect(isManifestTask(manifestTask)).toBe(true);
  expect(isManifestTask({ ...manifestTask, executor: "captureWorker:execute" })).toBe(false);
  expect(isManifestTask({ name: "nfe.manifest" })).toBe(false);
});
