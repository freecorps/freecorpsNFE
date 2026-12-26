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
  bashExample,
  DeveloperQuickstart,
  powershellExample,
  quickstartEnvironment,
  pollingNote,
  quickstartFailures,
  quickstartScopes,
  quickstartSteps,
  resultExample,
  runExample,
  webhookExample,
} from "./developer-quickstart";
import { publicApiUrl } from "../lib/api-origin";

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
const box = (name: string | RegExp) => screen.getByRole("checkbox", { name }) as HTMLInputElement;

describe("chave de API herda a concessão do projeto", () => {
  it("abre Produção só para a empresa com a captura de NF-e ativada", () => {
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
      screen.getByText("Produção só entra com uma captura ou a emissão real ativa na empresa."),
    ).toBeTruthy();
  });

  it("sem empresa liberada, não atribui à plataforma a falta de ativação (#1205)", () => {
    const withdrawn = grant("c4", "Empresa Cedro", ["companies:read"], ["sandbox", "production"]);
    shell.environment = "production";
    render(<KeyForm org={org} project={project} grants={[withdrawn]} close={vi.fn()} />);
    expect(box("Empresa Cedro").disabled).toBe(true);
    expect(screen.getByRole("option", { name: /Produção/ }).textContent).toBe(
      "Produção · sem empresa disponível",
    );
    expect(document.body.textContent).not.toMatch(/indisponível|plataforma/);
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
  const demo = (...args: Parameters<typeof grant>) =>
    ({ ...grant(...args), kind: "demonstration" }) as never;
  it("o painel e o guia listam as mesmas falhas, com a mesma recuperação", () => {
    const guide = readFileSync(
      join(process.cwd(), "apps/docs/content/docs/primeira-chamada.mdx"),
      "utf8",
    ).replaceAll("\r\n", "\n");
    const section = guide.slice(guide.indexOf("## Se algo falhar"), guide.indexOf("## O que"));
    const plain = (cell: string) =>
      cell
        .replace(/<Ui>([^<]*)<\/Ui>/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replaceAll("`", "")
        .trim();
    const rows = section
      .split("\n")
      .filter((line) => line.startsWith("| ") && !/^\| (O script imprime|-)/.test(line))
      .map((line) => line.split(" | ").map((cell) => plain(cell.replace(/^\| | \|$/g, ""))));
    expect(rows).toEqual(
      quickstartFailures.map((f) => [`${f.message}${f.when ? ` ${f.when}` : ""}`, f.fix]),
    );
    expect(rows.map(([message]) => message)).toEqual(
      expect.arrayContaining([
        "reserva: NOT_FOUND",
        "reserva: IDEMPOTENCY_CONFLICT",
        "resultado: COMPANY_MISMATCH",
        "…: RATE_LIMITED",
      ]),
    );
    // Every step and message in the table is one the script prints.
    const script = readFileSync(join(process.cwd(), "examples/quickstart-curl.mjs"), "utf8");
    const steps = quickstartFailures
      .map((f) => /^([a-zçãõ]+): /.exec(f.message)?.[1])
      .filter((s): s is string => Boolean(s));
    expect(new Set(steps)).toEqual(new Set(["reserva", "envio", "processamento", "resultado"]));
    // The script's steps, in order, are the ones the guide names before the table.
    const scriptSteps = [...script.matchAll(/step = "([^"]+)"/g)].map((m) => m[1]);
    expect(scriptSteps[0]).toBe("reserva");
    for (const step of steps) expect(scriptSteps, step).toContain(step);
    const prose = /parou: (.+?)\. /.exec(section)![1]!;
    expect(prose.replaceAll("`", "").split(/, | ou /)).toEqual(scriptSteps);
    expect(scriptSteps).toEqual([...quickstartSteps]);
    expect(guide).toContain("se ele estourar, o script espera o `Retry-After` e continua");
    for (const literal of [
      "throw new Error(`Defina ${name}`)",
      '"Origem inválida"',
      "Origem de upload inesperada",
      "curl falhou",
      "resposta sem JSON",
      "processamento: Operação ${operation.state}",
      "resultado: ${batch.files[0].code",
      "requestId=${value.requestId}",
      "console.error(error instanceof Error ? error.message : String(error));",
    ])
      expect(script).toContain(literal);
    render(
      <DeveloperQuickstart
        org={org}
        project={quickProject as never}
        grants={[demo("c1", "Empresa Ipê", both)]}
      />,
    );
    for (const f of quickstartFailures)
      expect(screen.getAllByText(f.fix).length).toBeGreaterThan(0);
    // The panel's help names every step, in the script's order, and what has no requestId.
    const help = screen.getByText(/A mensagem começa pela etapa/).textContent ?? "";
    expect(help).toContain(
      `parou: ${quickstartSteps.slice(0, -1).join(", ")} ou ${quickstartSteps.at(-1)}.`,
    );
    expect(help).toContain("(Origem inválida, curl falhou, resposta sem JSON) não têm requestId");
    expect(help).toContain("…: vale para qualquer etapa");
    expect(screen.getByText(pollingNote)).toBeTruthy();
    expect(pollingNote).toContain("Retry-After");
    expect(screen.getByRole("link", { name: "Documentos" })).toBeTruthy();
  });
  it("o guia público pede os mesmos escopos e mostra os mesmos comandos do painel", () => {
    const guide = readFileSync(
      join(process.cwd(), "apps/docs/content/docs/primeira-chamada.mdx"),
      "utf8",
    ).replaceAll("\r\n", "\n");
    expect(guide).toContain(powershellExample(publicApiUrl));
    expect(guide).toContain(bashExample(publicApiUrl));
    expect(guide).toContain(runExample);
    expect(guide).toContain(resultExample);
    for (const scope of quickstartScopes) expect(guide).toContain(`\`${scope}\``);
    expect(guide).not.toContain("companies:read");
    for (const file of ["/examples/nfe-demonstracao.xml", "/developer/quickstart-curl.mjs"])
      expect(guide).toContain(`href="${file}"`);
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
});
