// @vitest-environment jsdom
// Uso e plano (#429, review of #471): the balance of the environment chosen in the shell, a
// reached limit of the other one said above it, bytes in binary units with the exact number in "Como conta", plurals in
// pt-BR, the number and the bar counting the same units, and an empty bar at zero.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import type { Organization } from "../organizations/organizations";
import { Usage } from "./usage";

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  /** The arguments of each overview subscription, in order. */
  args: [] as unknown[],
  /** The environment chosen in the shell. */
  environment: "sandbox" as "sandbox" | "production",
  /** The environments the sidebar offers; null until the server answers. */
  offered: ["sandbox", "production"] as ("sandbox" | "production")[] | null,
}));
vi.mock("../lib/product-environment", () => ({
  useProductEnvironment: () => ({
    environment: state.environment,
    offered: state.offered,
    choose: () => undefined,
  }),
}));
vi.mock("../lib/convex-query", () => ({
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (getFunctionName(fn) === "usage:overview") state.args.push(args);
    return state.queries[getFunctionName(fn)];
  },
}));
afterEach(() => {
  cleanup();
  state.queries = {};
  state.args = [];
  state.environment = "sandbox";
  state.offered = ["sandbox", "production"];
});
/** The same overview, seen from the other environment of the shell. */
function inEnvironment(environment: "sandbox" | "production") {
  cleanup();
  state.environment = environment;
  render(<Usage org={org} contextKey="test" />);
}

const org = { id: "org", slug: "equipe", name: "Equipe", role: "owner" } as unknown as Organization;
const metrics = [
  "imports",
  "documents",
  "captures",
  "registry",
  "bytes",
  "deliveries",
  "attempts",
  "issuances",
] as const;
type Totals = Partial<Record<(typeof metrics)[number], [number, number]>>;
const rows = (totals: Totals) =>
  metrics.map((metric) => {
    const [committed, reserved] = totals[metric] ?? [0, 0];
    const used = committed + reserved > 0;
    return {
      metric,
      committed,
      reserved,
      updatedAt: used ? Date.UTC(2026, 9, 25, 18) : null,
      startedAt: used ? Date.UTC(2026, 9, 1) : null,
    };
  });
const plan = {
  name: "Plano assistido de teste",
  startsAt: Date.UTC(2026, 0, 1),
  endsAt: Date.UTC(2027, 0, 1) as number | null,
  limits: { imports: 5, captures: 1, registry: 1, bytes: 1048576, deliveries: 1 } as Record<
    "imports" | "captures" | "registry" | "bytes" | "deliveries",
    number | null
  > & { notes?: number },
  concurrency: 2,
  version: 1,
};
const october = { key: "2026-10", startsAt: Date.UTC(2026, 9, 1), endsAt: Date.UTC(2026, 10, 1) };
const september = { key: "2026-09", startsAt: Date.UTC(2026, 8, 1), endsAt: Date.UTC(2026, 9, 1) };
type Period = { key: string; startsAt: number; endsAt: number | null };
/** What the server answers to the page. */
function answer(
  sandbox: Totals,
  production: Totals,
  options: {
    plan?: (typeof plan & { periodAnchor?: number }) | null;
    period?: Period;
    current?: Period | null;
    recent?: Period[];
  } = {},
) {
  state.queries["usage:overview"] = {
    plan: options.plan === undefined ? plan : options.plan,
    period: options.period ?? october,
    current: options.current === undefined ? (options.period ?? october) : options.current,
    recent: options.recent ?? [october, september],
    environments: { sandbox: rows(sandbox), production: rows(production) },
    rows: rows(sandbox),
  };
}
function overview(...args: Parameters<typeof answer>) {
  answer(...args);
  return render(<Usage org={org} contextKey="test" />);
}
const card = (name: string) => screen.getByRole("article", { name });

it("each environment says whose balance it is, and a limit reached in the other one is said", () => {
  state.environment = "production";
  overview({ imports: [5, 0] }, { captures: [1, 0] });
  expect(
    screen.getByText(
      "Saldo próprio de Produção, com os mesmos limites do plano. O consumo do Sandbox não entra nesta conta.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(/Limite atingido em Sandbox\. Troque o ambiente na lateral/),
  ).toBeTruthy();
  inEnvironment("sandbox");
  expect(
    screen.getByText(
      "Saldo próprio do Sandbox, com os mesmos limites do plano. O consumo de Produção não entra nesta conta.",
    ),
  ).toBeTruthy();
  expect(within(card("Arquivos importados")).getByText(/Limite atingido em Sandbox/)).toBeTruthy();
});

// ADR 0010: the free tier limits Production by new notes; the sandbox keeps files and queries.
it("a plan with a notes quota shows notes in Production and files and queries in Sandbox", () => {
  const free = {
    ...plan,
    limits: {
      imports: 100,
      captures: 100,
      registry: 10,
      bytes: 1048576,
      deliveries: 300,
      notes: 100,
    },
  };
  state.environment = "production";
  overview(
    { imports: [3, 0], documents: [2, 0] },
    { documents: [100, 0], imports: [150, 0] },
    {
      plan: free,
    },
  );
  expect(screen.getByText(/contam pelas notas novas do mês/)).toBeTruthy();
  const notes = card("Notas novas");
  expect(notes.querySelector(".gestao-metric__value")?.textContent).toBe("100de 100");
  expect(within(notes).getByText("100% usado")).toBeTruthy();
  expect(notes.querySelector(".gestao-metric__about")?.textContent).toContain(
    "a NF-e pela chave de acesso, a NFS-e pelo número",
  );
  expect(notes.querySelector(".gestao-metric__about")?.textContent).toContain(
    "Os reservados são arquivos de importação aguardando processamento",
  );
  const imports = card("Arquivos importados");
  expect(imports.querySelector(".gestao-metric__value")?.textContent).toBe("150na cota de notas");
  expect(within(imports).queryByText(/% usado/)).toBeNull();
  expect(within(card("Consultas de captura")).getByText("na cota de notas")).toBeTruthy();
  expect(screen.queryByText(/ficam paradas/)).toBeNull();
  inEnvironment("sandbox");
  // Produção reached its notes limit: the Sandbox says so above its own balance.
  expect(screen.getByText(/Limite atingido em Produção/)).toBeTruthy();
  expect(card("Arquivos importados").querySelector(".gestao-metric__value")?.textContent).toBe(
    "3de 100",
  );
  expect(within(card("Documentos únicos")).getByText("sem cota")).toBeTruthy();
  expect(screen.queryByRole("article", { name: "Notas novas" })).toBeNull();
});

// #1509: a limit of zero keeps the environment out of the plan; nothing was used up.
describe("limite zero", () => {
  const sandboxPlan = {
    ...plan,
    limits: { ...plan.limits, imports: 100, captures: 100, notes: 0 },
  };

  it("a new organization on the Sandbox plan reads no reached limit", () => {
    state.offered = ["sandbox"];
    overview({}, {}, { plan: sandboxPlan });
    expect(document.body.textContent).not.toContain("Limite atingido");
    // Nor when Produção is offered in the sidebar: it is out of the plan, not used up.
    state.offered = ["sandbox", "production"];
    inEnvironment("sandbox");
    expect(document.body.textContent).not.toContain("Limite atingido");
  });

  it("Produção out of the plan is said as such, without a bar or a reached limit", () => {
    state.environment = "production";
    // Notes brought in under an earlier plan are still counted.
    const earlier = { documents: [3, 0], bytes: [sandboxPlan.limits.bytes!, 0] } satisfies Totals;
    overview({}, earlier, { plan: sandboxPlan });
    expect(screen.getByText(/O plano atual não inclui Produção/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("Limite atingido");
    for (const [name, used] of [
      ["Notas novas", "3"],
      ["Arquivos importados", "0"],
      ["Consultas de captura", "0"],
      ["Volume recebido", "1 MB"],
    ] as const) {
      const row = card(name);
      expect(row.querySelector(".gestao-metric__value")?.textContent).toBe(`${used}fora do plano`);
      expect(within(row).queryByText(/% usado/)).toBeNull();
      expect(row.getAttribute("data-state")).toBeNull();
    }
    // The Sandbox does not announce it either: the bytes of an earlier plan are not a reached limit.
    inEnvironment("sandbox");
    expect(document.body.textContent).not.toContain("Limite atingido");
    inEnvironment("production");
    // The other units keep their quota in Produção.
    expect(within(card("Consultas de CNPJ")).getByText("0% usado")).toBeTruthy();
  });

  it("a unit with a zero quota is out of the plan in the Sandbox too", () => {
    overview({}, {}, { plan: { ...plan, limits: { ...plan.limits, registry: 0 } } });
    const row = card("Consultas de CNPJ");
    expect(row.querySelector(".gestao-metric__value")?.textContent).toBe("0fora do plano");
    expect(within(row).getByText(/O plano não inclui esta unidade em Sandbox/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("Limite atingido");
  });

  it("the other environment's limit is not said when the sidebar cannot switch to it", () => {
    state.offered = ["sandbox"];
    overview({}, { registry: [1, 0] });
    expect(document.body.textContent).not.toContain("Limite atingido");
    state.offered = ["sandbox", "production"];
    inEnvironment("sandbox");
    expect(screen.getByText(/Limite atingido em Produção\. Troque o ambiente/)).toBeTruthy();
  });
});

// #1515: `issuances` counts both notes, and the plan facts name the limits as "Escolha seu plano" does.
it("issued notes count NFS-e and NF-e, and the plan names its limits as the offers do", () => {
  overview({ issuances: [2, 0] }, {});
  const issued = card("Notas emitidas");
  expect(issued.querySelector(".gestao-metric__value")?.textContent).toBe("2sem cota");
  const [plain, technical] = issued.querySelectorAll(".gestao-metric__about p");
  expect(plain?.textContent).toMatch(/^Cada NFS-e ou NF-e autorizada conta uma vez/);
  expect(technical?.textContent).toMatch(/^Uma unidade por NFS-e ou NF-e autorizada/);
  expect(card("Consultas de captura")).toBeTruthy();
  expect(screen.getByText("Operações simultâneas").nextElementSibling?.textContent).toBe("2");
});

describe("período de consumo", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 10, 20, 9, 40));
  });
  afterEach(() => vi.useRealTimers());
  const anchored = {
    key: "2026-11-15T14:30:00.000Z",
    startsAt: Date.UTC(2026, 10, 15, 14, 30),
    endsAt: Date.UTC(2026, 11, 15, 14, 30),
  };
  const november = {
    key: "2026-11",
    startsAt: Date.UTC(2026, 10, 1),
    endsAt: Date.UTC(2026, 11, 1),
  };

  it("lists the periods the server named, with the chosen one's end below, and asks a past one by its key", () => {
    const replaced = {
      key: "2026-08-20T09:00:29.000Z",
      startsAt: Date.UTC(2026, 7, 20, 9, 0, 29),
      endsAt: null,
    };
    overview({}, {}, { period: anchored, recent: [anchored, october, replaced] });
    const select = screen.getByLabelText<HTMLSelectElement>(
      "Período de consumo, no horário de Brasília",
    );
    expect(select.value).toBe(anchored.key);
    // O fuso é dito uma vez, no cabeçalho, e a tela não fala em UTC (#732).
    expect(screen.getByText(/Vigência e períodos no horário de Brasília\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/UTC/);
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "Desde 15/11/2026 às 11:30",
      "Desde 30/09/2026 às 21:00",
      "Desde 20/08/2026 às 06:00:29",
    ]);
    expect(select.getAttribute("aria-describedby")).toBe("usage-period-help");
    expect(document.getElementById("usage-period-help")?.textContent).toBe(
      "Renova em 15/12/2026 às 11:30.",
    );
    // The page opened on the period holding `asOf`, the hour, without a key of its own.
    expect(state.args).toEqual([
      { organizationId: "org", asOf: Date.UTC(2026, 10, 20, 9), contextKey: "test" },
    ]);
    fireEvent.change(select, { target: { value: "2026-10" } });
    expect(state.args.at(-1)).toMatchObject({ period: "2026-10" });
    // A past period does not renew: it ended.
    cleanup();
    overview({}, {}, { period: october, current: anchored, recent: [anchored, october] });
    expect(document.getElementById("usage-period-help")?.textContent).toBe(
      "Terminou em 31/10/2026 às 21:00.",
    );
    // November's civil month gave way to the anchored period on the 15th, before its own end.
    cleanup();
    overview({}, {}, { period: november, current: anchored, recent: [anchored, november] });
    expect(document.getElementById("usage-period-help")).toBeNull();
  });

  it("a plan that starts after the page opened is in force as soon as the subscription brings it", () => {
    const opened = Date.now();
    const view = overview({}, {}, { plan: null, period: november });
    expect(screen.getByText("Em medição")).toBeTruthy();
    // Two minutes later, before the next tick of the page's clock, the subscription brings the
    // plan, started a minute ago, to the same screen.
    vi.setSystemTime(opened + 120_000);
    state.queries["usage:overview"] = {
      ...(state.queries["usage:overview"] as object),
      plan: { ...plan, startsAt: opened + 60_000, endsAt: null },
    };
    view.rerender(<Usage org={{ ...org }} contextKey="test" />);
    expect(screen.getByText("Plano vigente")).toBeTruthy();
    expect(screen.queryByText("Plano fora da vigência")).toBeNull();
  });

  it("follows a plan anchored after the hour it asked, instead of the civil month", () => {
    // A Personalizado assigned at 09:17:23 to a Free organization; the page asked at 09:00.
    const anchor = Date.UTC(2026, 10, 20, 9, 17, 23);
    overview(
      {},
      {},
      {
        period: november,
        plan: { ...plan, startsAt: anchor, periodAnchor: anchor },
      },
    );
    expect(state.args.at(-1)).toMatchObject({ asOf: anchor });
  });
});

it("plano vencido sem pagamento tem um aviso só, o do topo da organização (#1041)", () => {
  const ended = { plan: { ...plan, endsAt: Date.UTC(2026, 0, 2) } };
  const view = overview({}, {}, ended);
  expect(screen.getByRole("alert").textContent).toContain("Plano fora da vigência");
  const delinquency = {
    canAct: true as const,
    dueAt: ended.plan.endsAt,
    closeAt: Date.UTC(2100, 0, 1),
    covered: [],
  };
  view.rerender(<Usage org={{ ...org, delinquency }} contextKey="test" />);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("vindo do aviso de inadimplência, rola até Plano e cobrança quando a seção monta, uma vez (#1041)", () => {
  const scrolled = vi.fn();
  // jsdom does not implement it.
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value(this: Element) {
      scrolled(this.id);
    },
  });
  window.location.hash = "#usage-plans";
  try {
    const view = render(<Usage org={org} contextKey="test" />);
    expect(scrolled).not.toHaveBeenCalled();
    answer({}, {});
    view.rerender(<Usage org={{ ...org }} contextKey="test" />);
    view.rerender(<Usage org={{ ...org }} contextKey="test" />);
    expect(scrolled.mock.calls).toEqual([["usage-plans"]]);
  } finally {
    window.location.hash = "";
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});
