// @vitest-environment jsdom
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { inheritedKeyAccess, KeyForm } from "./project-keys";
import { ConfirmDialog } from "../ui/dialog";
import {
  DeveloperQuickstart,
  quickstartEnvironment,
  quickstartScopes,
  webhookExample,
} from "./developer-quickstart";
import { Webhooks } from "../webhooks/webhooks";

const shell = vi.hoisted(() => ({ environment: "sandbox" as "sandbox" | "production" }));
vi.mock("../lib/product-environment", () => ({
  useProductEnvironment: () => ({
    environment: shell.environment,
    offered: ["sandbox", "production"],
    choose: vi.fn(),
  }),
}));
vi.mock("convex/react", () => ({
  useAction: () => vi.fn(),
  useMutation: () => vi.fn(),
  useQuery: () => undefined,
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/rota">{children}</a>,
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
}));
afterEach(() => {
  cleanup();
  shell.environment = "sandbox";
  vi.useRealTimers();
});

type FormProps = Parameters<typeof KeyForm>[0];
const org = { id: "org", slug: "org" } as unknown as FormProps["org"];
const project = {
  id: "p1",
  name: "ERP",
  state: "active",
  deploymentEnvironment: "sandbox",
  grantableScopes: [
    "companies:read",
    "documents:read",
    "documents:import",
    "documents:issue",
    "webhooks:manage",
  ],
} as unknown as FormProps["project"];
const grant = (
  companyId: string,
  name: string,
  scopes: string[],
  environments = ["sandbox"],
  offeredEnvironments = ["sandbox"],
) =>
  ({
    companyId,
    name,
    scopes,
    environments,
    offeredEnvironments,
    version: 1,
  }) as unknown as FormProps["grants"][number];
const full = grant("c1", "Empresa Ipê", ["companies:read", "documents:read", "webhooks:manage"]);
const narrow = grant("c2", "Empresa Jatobá", ["companies:read"]);
const generate = () => screen.getByRole("button", { name: "Gerar chave" });
const box = (name: string | RegExp) => screen.getByRole("checkbox", { name }) as HTMLInputElement;

describe("chave de API herda a concessão do projeto", () => {
  it("nunca esconde uma empresa por escopo e explica o bloqueio sem perder a seleção", () => {
    render(<KeyForm org={org} project={project} grants={[full, narrow]} close={vi.fn()} />);
    // Só o escopo comum às duas empresas vem marcado.
    expect(box(/^Listar empresas concedidas/).checked).toBe(true);
    expect(box("Webhooks").checked).toBe(false);
    fireEvent.click(box("Webhooks"));
    expect(box("Empresa Jatobá").checked).toBe(true);
    expect(box("Empresa Ipê").checked).toBe(true);
    expect(screen.getByText("Falta concessão: Gerenciar destinos de webhook.")).toBeTruthy();
    expect(generate()).toHaveProperty("disabled", true);
    expect(generate().getAttribute("aria-describedby")).toBe("key-blocker");
    expect(document.getElementById("key-blocker")?.textContent).toMatch(
      /^Empresa Jatobá não tem concedido/,
    );
    fireEvent.click(box("Empresa Jatobá"));
    expect(generate()).toHaveProperty("disabled", false);
  });

  it("a chave nasce no ambiente da lateral, sem escolha no formulário", () => {
    render(<KeyForm org={org} project={project} grants={[full]} close={vi.fn()} />);
    const field = screen.getByLabelText("Ambiente da chave") as HTMLSelectElement;
    expect(field.disabled).toBe(true);
    expect([...field.options].map((o) => o.textContent)).toEqual(["Sandbox"]);
    expect(field.getAttribute("aria-describedby")).toBe("key-environment-help");
    expect(
      screen.getByText(/Para uma chave de Produção, troque o ambiente na lateral/),
    ).toBeTruthy();
  });

  it("abre Produção só para a empresa com a captura fiscal ativada", () => {
    const released = grant(
      "c3",
      "Empresa Embaúba",
      ["companies:read", "documents:read"],
      ["sandbox", "production"],
      ["sandbox", "production"],
    );
    const granted = grant("c4", "Empresa Cedro", ["companies:read"], ["sandbox", "production"]);
    shell.environment = "production";
    render(<KeyForm org={org} project={project} grants={[released, granted]} close={vi.fn()} />);
    expect((screen.getByLabelText("Ambiente da chave") as HTMLSelectElement).value).toBe(
      "production",
    );
    expect(box("Empresa Embaúba").checked).toBe(true);
    expect(box("Empresa Cedro").disabled).toBe(true);
    expect(
      screen.getByText("Produção indisponível para esta empresa neste ambiente da plataforma."),
    ).toBeTruthy();
  });

  it("deriva a herança só das empresas do ambiente e exige escopo em todas", () => {
    expect(inheritedKeyAccess([full, narrow], ["companies:read", "webhooks:manage"])).toEqual({
      companyIds: ["c1", "c2"],
      scopes: ["companies:read"],
    });
    expect(inheritedKeyAccess([], ["companies:read"]).scopes).toEqual([]);
  });
});

function DialogHarness({ onConfirm }: { onConfirm: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Revogar chave</button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Revogar chave?"
        description="Novas chamadas serão recusadas."
        confirmLabel="Confirmar revogação"
        busyLabel="Revogando…"
        onConfirm={async () => {
          onConfirm();
          return "";
        }}
      />
    </>
  );
}
describe("confirmação de ação destrutiva", () => {
  it("só executa a ação ao confirmar", async () => {
    const confirm = vi.fn();
    render(<DialogHarness onConfirm={confirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Revogar chave" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirmar revogação" }));
    });
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("primeira chamada", () => {
  const quickProject = { id: "p1", name: "ERP", state: "active", deploymentEnvironment: "sandbox" };
  const both = ["documents:import", "documents:read"];
  const declared = (...args: Parameters<typeof grant>) =>
    ({ ...grant(...args), kind: "declared" }) as never;
  it("com mais concessões a carregar, não afirma que falta a empresa de demonstração", () => {
    const view = render(
      <DeveloperQuickstart
        org={org}
        project={quickProject as never}
        grants={[declared("c1", "Empresa Ipê", both)]}
        complete={false}
      />,
    );
    expect(screen.queryByText(/Nenhuma destas é a empresa de demonstração/)).toBeNull();
    expect(screen.getByText(/não está entre as empresas carregadas até agora/)).toBeTruthy();
    view.unmount();
    render(
      <DeveloperQuickstart
        org={org}
        project={quickProject as never}
        grants={[declared("c1", "Empresa Ipê", ["companies:read"])]}
        complete={false}
      />,
    );
    expect(screen.queryByText(/Nenhuma empresa deste projeto/)).toBeNull();
    expect(screen.getByText(/Nenhuma das empresas carregadas até agora/)).toBeTruthy();
  });
  it("os escopos pedidos são exatamente os das rotas que o script chama", () => {
    const root = process.cwd();
    // /developer/quickstart-curl.mjs is this file, copied by the console build
    // (developer-plugin.ts; tests/publicSite.test.ts checks the bytes).
    const script = readFileSync(join(root, "examples/quickstart-curl.mjs"), "utf8");
    expect(script).toContain('"X-Environment: sandbox"');
    expect(new Set(script.match(/\/v1\/[a-z-]+/g))).toEqual(
      new Set(["/v1/imports", "/v1/operations", "/v1/documents"]),
    );
    const used: Record<string, string> = {
      reserveImport: '"/v1/imports", "POST"',
      getImport: "curl(`/v1/imports/${encodeURIComponent(reserved.importId)}`)",
      createUpload: "`${path}/upload`",
      uploadImport: "curl(ticket.url",
      confirmImport: "`${path}/confirm`",
      getOperation: "/v1/operations/",
      documentJson: "/json?",
      documentItems: "/items?",
    };
    const openapi = JSON.parse(readFileSync(join(root, "docs/v1.0/openapi.json"), "utf8")) as {
      paths: Record<string, Record<string, { operationId: string; "x-scope": string }>>;
    };
    const scopeOf = new Map(
      Object.values(openapi.paths)
        .flatMap((methods) => Object.values(methods))
        .map((op) => [op.operationId, op["x-scope"]]),
    );
    const scopes = new Set<string>();
    for (const [operationId, marker] of Object.entries(used)) {
      expect(script, operationId).toContain(marker);
      const scope = scopeOf.get(operationId);
      expect(scope, operationId).toBeTruthy();
      if (/^[a-z]+:[a-z]+$/.test(scope!)) scopes.add(scope!);
    }
    // getOperation takes the scope of the task: the import's, documents:import.
    expect(scopeOf.get("getOperation")).toBe("escopo da operação");
    expect([...scopes].sort()).toEqual([...quickstartScopes].sort());
    expect(quickstartEnvironment).toBe("sandbox");
  });
  it("o verificador de webhook do exemplo aceita os vetores do contrato e recusa adulteração", () => {
    const vectors = JSON.parse(
      readFileSync(join(process.cwd(), "packages/contracts/fixtures/webhooks.json"), "utf8"),
    ) as Array<{
      name: string;
      body: string;
      headers: Record<string, string>;
      secrets: Array<{ version: number; secret: string }>;
      now: number;
      expected: string;
    }>;
    // Run the exact text a person copies, as an ES module in a separate Node process.
    const valid = vectors.find((v) => v.name === "new")!;
    const secret = valid.secrets[0]!;
    expect(valid.expected).toBe("OK");
    const cases = [
      [secret.secret, valid.body, valid.now],
      [secret.secret, `${valid.body} `, valid.now],
      ["outro", valid.body, valid.now],
      [secret.secret, valid.body, valid.now + 400_000],
    ];
    const harness = `${webhookExample}
const cases = ${JSON.stringify(cases)};
const headers = ${JSON.stringify(valid.headers)};
console.log(JSON.stringify(cases.map(([s, body, now]) =>
  assinaturaValida(s, ${secret.version}, headers, Buffer.from(body), now))));`;
    const output = execFileSync("node", ["--input-type=module", "-e", harness], {
      encoding: "utf8",
    });
    expect(JSON.parse(output)).toEqual([true, false, false, false]);
  });
});

describe("webhooks em Produção", () => {
  const orgFull = { id: "org", slug: "org" } as unknown as Parameters<typeof Webhooks>[0]["org"];
  it("segue o ambiente da lateral, e Produção só para a empresa com a captura fiscal ativada", () => {
    const released = grant(
      "c3",
      "Empresa Embaúba",
      ["documents:read", "webhooks:manage"],
      ["sandbox", "production"],
      ["sandbox", "production"],
    );
    const view = render(
      <Webhooks org={orgFull} projectId={"p1" as never} grants={[released] as never} />,
    );
    // No environment field: the shell's choice, named on the card.
    expect(screen.queryByLabelText("Ambiente")).toBeNull();
    expect(screen.getByText("Sandbox", { selector: ".ui-badge" })).toBeTruthy();
    view.unmount();
    shell.environment = "production";
    const production = render(
      <Webhooks org={orgFull} projectId={"p1" as never} grants={[released] as never} />,
    );
    expect(screen.getByText("Produção", { selector: ".ui-badge" })).toBeTruthy();
    production.unmount();
    render(
      <Webhooks
        org={orgFull}
        projectId={"p1" as never}
        grants={[grant("c1", "Empresa Ipê", ["webhooks:manage"])] as never}
      />,
    );
    expect(screen.getByText(/Esta empresa não tem Produção/)).toBeTruthy();
  });
});
