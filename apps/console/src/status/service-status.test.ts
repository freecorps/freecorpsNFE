import { describe, expect, it } from "vite-plus/test";
import {
  COMPONENTS,
  STALE_AFTER_MS,
  componentStateOf,
  overviewOf,
  type Incident,
  type Overview,
  type ServiceStatus,
} from "./service-status";
import { formatDuration, incidentTitle } from "./status-page";

const now = Date.parse("2026-12-18T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

const incident = (fields: Partial<Incident>): Incident => ({
  number: 1,
  kind: "monitor",
  title: null,
  components: [],
  startedAt: iso(now - 600_000),
  resolvedAt: null,
  url: "https://github.com/dono/repo/issues/1",
  ...fields,
});
const status = (fields: Partial<ServiceStatus>): ServiceStatus => ({
  checkedAt: iso(now - 60_000),
  incidents: [],
  authorities: null,
  ...fields,
});

describe("o que a página de status diz agora", () => {
  const parts = (overview: Overview) =>
    COMPONENTS.map((id) => `${id}:${componentStateOf(overview, id)}`).join(" ");
  const stale = iso(now - STALE_AFTER_MS - 1);

  it("verificação recente sem incidente aberto é operação normal; antiga não confirma nada", () => {
    const up = overviewOf(status({}), now);
    expect(up.state).toBe("operational");
    expect(parts(up)).toBe("api:up console:up auth:up");
    const late = overviewOf(status({ checkedAt: stale }), now);
    expect(late.state).toBe("stale");
    expect(parts(late)).toBe("api:unknown console:unknown auth:unknown");
    expect(overviewOf(status({ checkedAt: null }), now).state).toBe("stale");
    // Um incidente já resolvido não muda o agora.
    expect(
      overviewOf(status({ incidents: [incident({ resolvedAt: iso(now - 1000) })] }), now).state,
    ).toBe("operational");
  });

  it("alerta aberto do monitor é queda nas partes listadas; as outras só operam com verificação recente", () => {
    const open = overviewOf(status({ incidents: [incident({ components: ["auth"] })] }), now);
    expect(open.state).toBe("down");
    expect(parts(open)).toBe("api:up console:up auth:down");
    const late = overviewOf(
      status({ checkedAt: stale, incidents: [incident({ components: ["auth"] })] }),
      now,
    );
    expect(late.state).toBe("down");
    expect(parts(late)).toBe("api:unknown console:unknown auth:down");
    // O alerta sem a linha das partes diz só que algo caiu: todas ficam fora.
    expect(parts(overviewOf(status({ incidents: [incident({})] }), now))).toBe(
      "api:down console:down auth:down",
    );
  });

  it("incidente manual aberto é incidente em andamento, sem afirmar operação com verificação antiga", () => {
    const manual = [incident({ kind: "manual", title: "Lentidão" })];
    expect(overviewOf(status({ incidents: manual }), now).state).toBe("incident");
    const late = overviewOf(status({ checkedAt: stale, incidents: manual }), now);
    expect(late.state).toBe("incident");
    expect(parts(late)).toBe("api:unknown console:unknown auth:unknown");
  });

  it("nomeia o incidente e a duração em português", () => {
    expect(incidentTitle(incident({ components: ["api", "console"] }))).toBe(
      "API REST e Painel fora do ar",
    );
    expect(incidentTitle(incident({}))).toBe("Parte do serviço fora do ar");
    expect(incidentTitle(incident({ kind: "manual", title: "Lentidão" }))).toBe("Lentidão");
    expect(formatDuration(20_000)).toBe("1 min");
    expect(formatDuration(125 * 60_000)).toBe("2 h 5 min");
    expect(formatDuration(76 * 3_600_000)).toBe("3 dias e 4 h");
  });
});
