// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import {
  CompanyGrants,
  type GrantDraft,
  type GrantNotice,
  type GrantSelection,
} from "./project-grants";

const state = vi.hoisted(() => ({
  existing: undefined as { version: number; active: boolean } | null | undefined,
  offered: undefined as string[] | undefined,
  releases: undefined as
    | {
        capture: boolean;
        nfseCapture: boolean;
        issuance: boolean;
        withdrawn: Record<"capture" | "nfseCapture" | "issuance" | "cancellation", boolean>;
      }
    | undefined,
  releasesArgs: [] as unknown[],
  mutate: vi.fn(),
}));
vi.mock("convex/react", () => ({
  usePaginatedQuery: () => ({
    results: [{ id: "c1", name: "Empresa sintética" }],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(fn);
    if (name === "projects:offeredEnvironments") return state.offered;
    if (name === "projects:productionReleases") {
      state.releasesArgs.push(args);
      return args === "skip" ? undefined : state.releases;
    }
    return state.existing;
  },
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
  useAction: () => vi.fn(),
}));
const noneWithdrawn = { capture: false, nfseCapture: false, issuance: false, cancellation: false };
type Props = Parameters<typeof CompanyGrants>[0];
const org = { id: "org", slug: "org" } as unknown as Props["org"];
const project = {
  id: "p1",
  state: "active",
  deploymentEnvironment: "sandbox",
  grantableScopes: ["companies:read", "documents:read", "documents:import", "webhooks:manage"],
} as unknown as Props["project"];
const saved = {
  companyId: "c1",
  name: "Empresa sintética",
  scopes: ["documents:read"],
  environments: ["sandbox"],
  version: 3,
} as unknown as Props["grants"][number];
const selection: GrantSelection = {
  companyId: "",
  select: vi.fn(),
  notice: null,
  setNotice: vi.fn(),
  draft: null,
  setDraft: vi.fn(),
};
/** The page above the access-versioned detail: `version` remounts the detail, as in production. */
function Host({ grants, version }: { grants: Props["grants"]; version: number }) {
  const [companyId, select] = useState(""),
    [notice, setNotice] = useState<GrantNotice | null>(null),
    [draft, setDraft] = useState<GrantDraft | null>(null);
  return (
    <CompanyGrants
      key={version}
      org={org}
      contextKey={`k${version}`}
      project={project}
      grants={grants}
      selection={{ companyId, select, notice, setNotice, draft, setDraft }}
    />
  );
}
afterEach(() => {
  cleanup();
  state.existing = undefined;
  state.offered = undefined;
  state.releases = undefined;
  state.releasesArgs = [];
  state.mutate.mockReset();
});
const save = () => screen.getByRole("button", { name: "Salvar concessão" });
const checked = (name: string | RegExp) =>
  (screen.getByRole("checkbox", { name }) as HTMLInputElement).checked;

it("não salva padrões sobre uma concessão fora da lista e reabre com os valores salvos", () => {
  state.existing = { version: 3, active: true };
  const view = render(
    <CompanyGrants org={org} contextKey="k" project={project} grants={[]} selection={selection} />,
  );
  expect(save()).toHaveProperty("disabled", true);
  expect(screen.getByText(/Carregue mais concessões/)).toBeTruthy();
  fireEvent.submit(save().closest("form")!);
  expect(state.mutate).not.toHaveBeenCalled();
  // "Carregar mais" trouxe a concessão: o formulário passa a refletir o que foi salvo.
  view.rerender(
    <CompanyGrants
      org={org}
      contextKey="k"
      project={project}
      grants={[saved]}
      selection={selection}
    />,
  );
  expect(checked(/^Consultar documentos/)).toBe(true);
  expect(checked(/^Listar empresas concedidas/)).toBe(false);
  expect(checked(/^Importar XML/)).toBe(false);
  expect(save()).toHaveProperty("disabled", false);
  expect(screen.queryByRole("button", { name: "Editar acesso a Empresa sintética" })).toBeTruthy();
});

it("começa uma concessão nova com documentos, webhooks e empresas, agrupados por intenção", () => {
  state.existing = null;
  render(
    <CompanyGrants org={org} contextKey="k" project={project} grants={[]} selection={selection} />,
  );
  expect(checked("Importar e consultar documentos")).toBe(true);
  expect(checked("Webhooks")).toBe(true);
  expect(checked(/^Importar XML documents:import/)).toBe(true);
  // Produção fica indisponível enquanto o deployment atende só sandbox.
  expect((screen.getByRole("checkbox", { name: /^Produção/ }) as HTMLInputElement).disabled).toBe(
    true,
  );
  expect(save()).toHaveProperty("disabled", false);
});

it("confirma a remoção de acesso em diálogo antes de chamar o servidor", () => {
  state.existing = { version: 3, active: true };
  render(
    <CompanyGrants
      org={org}
      contextKey="k"
      project={project}
      grants={[saved]}
      selection={selection}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Revogar acesso a Empresa sintética" }));
  expect(
    screen.getByRole("alertdialog", { name: "Revogar o acesso a Empresa sintética?" }),
  ).toBeTruthy();
  expect(state.mutate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Manter acesso" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Revogar acesso a Empresa sintética" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirmar revogação" }));
  expect(state.mutate).toHaveBeenCalledWith(
    "projects:revokeCompany",
    expect.objectContaining({ companyId: "c1" }),
  );
});

const otherSession = { ...saved, scopes: ["companies:read"], version: 4 } as typeof saved;
const webhooks = () => screen.getByRole("checkbox", { name: "Webhooks" });

it("a concessão salva em outra sessão não descarta o que a pessoa marcava (#1385)", async () => {
  state.existing = { version: 3, active: true };
  const view = render(<Host grants={[saved]} version={1} />);
  fireEvent.click(webhooks());
  state.existing = { version: 4, active: true };
  view.rerender(<Host grants={[otherSession]} version={2} />);
  expect(screen.getByRole("alert").textContent).toContain(
    "Outra sessão salvou a concessão desta empresa enquanto você editava",
  );
  expect(checked("Webhooks")).toBe(true);
  expect(checked(/^Consultar documentos/)).toBe(true);
  expect(save()).toHaveProperty("disabled", true);
  fireEvent.submit(save().closest("form")!);
  expect(state.mutate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Manter minhas alterações" }));
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => void fireEvent.click(save()));
  expect(state.mutate).toHaveBeenCalledWith(
    "projects:grantCompany",
    expect.objectContaining({ scopes: ["documents:read", "webhooks:manage"], expectedVersion: 4 }),
  );
  expect(screen.getByText("Concessão salva para Empresa sintética.")).toBeTruthy();
});

it("descartar o conflito usa os valores salvos na outra sessão (#1385)", () => {
  state.existing = { version: 3, active: true };
  const view = render(<Host grants={[saved]} version={1} />);
  fireEvent.click(webhooks());
  state.existing = { version: 4, active: true };
  view.rerender(<Host grants={[otherSession]} version={2} />);
  fireEvent.click(screen.getByRole("button", { name: /^Descartar as minhas/ }));
  expect(checked("Webhooks")).toBe(false);
  expect(checked(/^Listar empresas concedidas/)).toBe(true);
  expect(save()).toHaveProperty("disabled", false);
});

it("a concessão de outra empresa remonta a página sem perder a edição nem acusar conflito (#1385)", () => {
  state.existing = { version: 3, active: true };
  const view = render(<Host grants={[saved]} version={1} />);
  fireEvent.click(webhooks());
  view.rerender(<Host grants={[saved]} version={2} />);
  expect(checked("Webhooks")).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(save()).toHaveProperty("disabled", false);
});

it("sem edição em curso, o formulário segue a concessão salva em outra sessão (#1385)", () => {
  state.existing = { version: 3, active: true };
  const view = render(<Host grants={[saved]} version={1} />);
  state.existing = { version: 4, active: true };
  view.rerender(<Host grants={[otherSession]} version={2} />);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(checked(/^Listar empresas concedidas/)).toBe(true);
  expect(checked(/^Consultar documentos/)).toBe(false);
});

it("a revogação em outra sessão pede escolha antes de conceder de novo (#1385)", () => {
  state.existing = { version: 3, active: true };
  const view = render(<Host grants={[saved]} version={1} />);
  // The edits end up equal to what a new grant starts with: still not a silent new grant.
  for (const name of ["Importar e consultar documentos", "Webhooks", /^Listar empresas/])
    fireEvent.click(screen.getByRole("checkbox", { name }));
  state.existing = { version: 4, active: false };
  view.rerender(<Host grants={[]} version={2} />);
  expect(screen.getByRole("alert").textContent).toContain("Outra sessão revogou o acesso");
  expect(save()).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "Manter minhas alterações" }));
  expect(save()).toHaveProperty("disabled", false);
});

it("revogar anuncia a conclusão, sem tratar a própria revogação como conflito (#1385)", async () => {
  state.existing = { version: 3, active: true };
  const view = render(<Host grants={[saved]} version={1} />);
  fireEvent.click(webhooks());
  fireEvent.click(screen.getByRole("button", { name: "Revogar acesso a Empresa sintética" }));
  await act(
    async () => void fireEvent.click(screen.getByRole("button", { name: "Confirmar revogação" })),
  );
  state.existing = { version: 4, active: false };
  view.rerender(<Host grants={[]} version={2} />);
  expect(
    screen.getByText("Acesso a Empresa sintética revogado.").closest("[role=status]"),
  ).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("libera Produção na concessão da empresa com a captura de NF-e ativada", () => {
  state.existing = null;
  render(
    <CompanyGrants org={org} contextKey="k" project={project} grants={[]} selection={selection} />,
  );
  expect(screen.getByRole("checkbox", { name: /Produção/ })).toHaveProperty("disabled", true);
  cleanup();
  state.offered = ["sandbox", "production"];
  state.releases = { capture: true, nfseCapture: false, issuance: false, withdrawn: noneWithdrawn };
  render(
    <CompanyGrants org={org} contextKey="k" project={project} grants={[]} selection={selection} />,
  );
  const production = screen.getByRole("checkbox", { name: "Produção" });
  expect(production).toHaveProperty("disabled", false);
  expect(screen.getByText(/A empresa ativou a captura de NF-e\./)).toBeTruthy();
});

const nfe = "a captura de NF-e",
  nfse = "a captura de NFS-e",
  issuance = "a emissão real de NFS-e";
it.each([
  { on: [nfe], active: nfe, off: "A captura de NFS-e e a emissão real de NFS-e não estão ativas." },
  {
    on: [nfse],
    active: nfse,
    off: "A captura de NF-e e a emissão real de NFS-e não estão ativas.",
  },
  {
    on: [issuance],
    active: issuance,
    off: "A captura de NF-e e a captura de NFS-e não estão ativas.",
  },
  { on: [nfe, nfse], active: `${nfe} e ${nfse}`, off: "A emissão real de NFS-e não está ativa." },
  {
    on: [nfe, issuance],
    active: `${nfe} e ${issuance}`,
    off: "A captura de NFS-e não está ativa.",
  },
  {
    on: [nfse, issuance],
    active: `${nfse} e ${issuance}`,
    off: "A captura de NF-e não está ativa.",
  },
  { on: [nfe, nfse, issuance], active: `${nfe}, ${nfse} e ${issuance}`, off: "" },
])("explica Produção só pelo que está ativo: $active (#1135)", ({ on, active, off }) => {
  state.existing = null;
  state.offered = ["sandbox", "production"];
  state.releases = {
    capture: on.includes(nfe),
    nfseCapture: on.includes(nfse),
    issuance: on.includes(issuance),
    withdrawn: noneWithdrawn,
  };
  render(
    <CompanyGrants org={org} contextKey="k" project={project} grants={[]} selection={selection} />,
  );
  const help = screen.getByText(/importação continua só no Sandbox/).textContent!;
  expect(help).toContain(`A empresa ativou ${active}. `);
  expect(help).not.toMatch(/não tem agora liberação/);
  // The commands reach only the captures that are on; issuing, only the released issuance.
  const [reach] = help.split("A importação");
  expect(reach!.includes("consulta e controla a captura de NF-e")).toBe(on.includes(nfe));
  expect(/controla (a captura de NF-e e )?a captura de NFS-e/.test(reach!)).toBe(on.includes(nfse));
  expect(reach!.includes("emite e cancela NFS-e")).toBe(on.includes(issuance));
  expect(help.endsWith(off || "só no Sandbox.")).toBe(true);
  expect(/não est(á|ão) ativas?/.test(help)).toBe(Boolean(off));
});

it("enquanto as liberações carregam, não nega nenhuma das três (#1135)", () => {
  state.existing = null;
  state.offered = ["sandbox", "production"];
  render(
    <CompanyGrants org={org} contextKey="k" project={project} grants={[]} selection={selection} />,
  );
  const help = screen.getByText(/importação continua só no Sandbox/).textContent!;
  expect(help).toContain("depende de uma captura (NF-e ou NFS-e) ou da emissão real");
  expect(help).not.toMatch(/não/);
});

/** The help under "Ambientes" while Produção is not offered to a new grant. */
function closedHelp(withdrawn?: Partial<typeof noneWithdrawn>) {
  state.existing = null;
  state.offered = ["sandbox"];
  state.releases = withdrawn && {
    capture: false,
    nfseCapture: false,
    issuance: false,
    withdrawn: { ...noneWithdrawn, ...withdrawn },
  };
  render(
    <CompanyGrants org={org} contextKey="k" project={project} grants={[]} selection={selection} />,
  );
  return screen.getByRole("group", { name: "Ambientes" }).querySelector(".gestao-help")!
    .textContent!;
}

it("a empresa que nunca abriu Produção lê que a API recusa as chamadas (#1189)", () => {
  const help = closedHelp({});
  expect(help).toContain("nunca ativou");
  expect(help).toContain("A API recusa as chamadas dela em Produção.");
  expect(help).not.toContain("continua");
});

const off = "desativa ou exclui destinos de webhook",
  company = "consulta a empresa, lê os documentos dela";
it.each([
  {
    withdrawn: { capture: true },
    kept: `${company}, consulta a captura de NF-e e ${off}`,
    refused: "importar, controlar captura e emitir NFS-e",
  },
  {
    withdrawn: { nfseCapture: true },
    kept: `${company}, consulta a captura de NFS-e, recebe os webhooks das NFS-e já capturadas e ${off}`,
    refused: "importar, controlar captura e emitir NFS-e",
  },
  {
    withdrawn: { issuance: true, cancellation: true },
    kept: `${company}, cancela NFS-e já emitidas e gerencia webhooks`,
    refused: "importar, controlar captura e emitir NFS-e",
  },
  {
    // Blocked by Freecorps or cut for the deployment: nothing more is cancelled.
    withdrawn: { issuance: true },
    kept: `${company} e gerencia webhooks`,
    refused: "importar, controlar captura, emitir NFS-e e cancelar NFS-e",
  },
  {
    withdrawn: { capture: true, nfseCapture: true, issuance: true, cancellation: true },
    kept: `${company}, consulta a captura de NF-e e a captura de NFS-e, cancela NFS-e já emitidas e gerencia webhooks`,
    refused: "importar, controlar captura e emitir NFS-e",
  },
])("diz o que continua em Produção depois de retirado $withdrawn (#1189)", (row) => {
  const help = closedHelp(row.withdrawn);
  expect(help).not.toContain("nunca ativou");
  expect(help).toContain(`conforme as permissões marcadas, ${row.kept}. `);
  expect(help).toContain(`A API recusa ${row.refused} em Produção. `);
  expect(help).toContain("Produção não entra em concessão nem em chave nova");
  // The label of the box beside it must not blame the platform for the company's situation.
  expect(screen.queryByText(/indisponível neste ambiente da plataforma/)).toBeNull();
});

it("enquanto a retirada carrega, não diz que a API recusa Produção (#1189)", () => {
  expect(closedHelp()).not.toMatch(/recusa|nunca/);
});

it("com a oferta de Produção ainda atrasada, segue a liberação já ativa (#1189)", () => {
  state.existing = null;
  state.offered = ["sandbox"];
  state.releases = {
    capture: true,
    nfseCapture: false,
    issuance: false,
    withdrawn: noneWithdrawn,
  };
  render(
    <CompanyGrants org={org} contextKey="k" project={project} grants={[]} selection={selection} />,
  );
  expect(screen.getByText(/A empresa ativou a captura de NF-e\./)).toBeTruthy();
  expect(screen.queryByText(/nunca ativou/)).toBeNull();
});

it("a empresa arquivada fica na lista, marcada, só para revogar o acesso (#1040)", () => {
  state.existing = { version: 3, active: true };
  render(
    <CompanyGrants
      org={org}
      contextKey="k"
      project={project}
      grants={[
        saved,
        { ...saved, companyId: "c2", name: "Padaria Encerrada", archived: true } as typeof saved,
      ]}
      selection={selection}
    />,
  );
  expect(screen.getByText("Arquivada")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Revogar acesso a Padaria Encerrada" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Editar acesso a Padaria Encerrada" })).toBeNull();
  expect(screen.getByRole("button", { name: "Editar acesso a Empresa sintética" })).toBeTruthy();
});
