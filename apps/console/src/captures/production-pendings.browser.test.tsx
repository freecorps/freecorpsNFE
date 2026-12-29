import { useLocation } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import { Companies } from "../companies/companies";
import { FixedProductEnvironment } from "../lib/product-environment";
import { OrganizationStart } from "../organizations/organization-home";
import type { Organization } from "../organizations/organizations";
import { AlertsBell } from "../organizations/sidebar-tools";

const operator = {
  id: "org",
  slug: "equipe",
  name: "Equipe",
  role: "operator",
  membershipId: "m1",
  membershipVersion: 1,
  capabilities: { operateDocuments: true, readDocuments: true },
} as unknown as Organization;
const item = (
  kind: string,
  fields: { service?: string; code?: string; recordId?: string | null } = {},
) => ({
  kind,
  companyId: "c1",
  companyName: "Ipê Serviços",
  recordId: `${kind}-${fields.service ?? "nfe"}`,
  at: Date.UTC(2026, 9, 8, 15),
  version: 1,
  ...fields,
});
const nfe = item("capture-attention", { code: "SOURCE_CONSUMPTION_BLOCKED" });
const nfse = item("capture-attention", {
  code: "CERTIFICATE_UNAVAILABLE",
  service: "nfse-distribution",
});
const quiet = item("capture-quiet");
const TITLE = "Captura em Produção pede atenção";

function server(pending: unknown[], capture: unknown = null) {
  const convex = new FakeConvex();
  convex.answer(api.deployment.current, { environment: "sandbox" });
  convex.answer(api.consoleHome.alerts, {
    pending,
    total: pending.length,
    rest: [],
    seen: [],
    seenRest: [],
    seenTotal: 0,
    failedImports: 0,
    partial: false,
  });
  convex.answer(api.consoleHome.summary, {
    environment: "sandbox",
    companies: { count: 1, truncated: false },
    month: {
      environment: "sandbox",
      issuances: { authorized: 0, processing: 0, rejected: 0, cancelled: 0 },
      received: 0,
      partial: false,
    },
    tasks: { import: null, issue: null, capture, integrate: null },
  });
  convex.answer(api.companies.get, {
    id: "c1",
    name: "Ipê Serviços",
    cnpj: "00000000000191",
    kind: "declared",
    version: 1,
    accessVersion: 1,
    archived: false,
    registryStatus: "not-consulted",
    fiscalAccess: "not-configured",
    fieldSources: { name: "manual", address: "manual" },
    address: {
      street: "Rua A",
      number: "1",
      complement: "",
      district: "Centro",
      city: "Campinas",
      state: "SP",
      postalCode: "13010000",
    },
    capabilities: { read: true, manage: false, operateDocuments: true },
  });
  // The test captures of the Sandbox were never activated, and the NF-e terms are in force.
  convex.answer(api.captures.get, null, { environment: "sandbox" });
  // Produção's was started once: what it needs now comes from the bell.
  convex.answer(
    api.captures.get,
    {
      id: "stream",
      state: "attention",
      code: "SOURCE_CONSUMPTION_BLOCKED",
      version: 1,
      checkpoint: "000000000000000",
      sourceMaxNsu: null,
      nextAllowedAt: 0,
      lastAttemptAt: null,
      lastSuccessAt: null,
      received: 0,
      operationId: null,
      operationState: null,
      certificateState: "active",
      certificateExpiresAt: null,
      origin: { kind: "console", integration: null },
    },
    { environment: "production" },
  );
  convex.answer(api.captureRelease.status, {
    available: true,
    state: "released",
    blocked: false,
    minIntervalHours: 1,
    releaseRecorded: true,
    updatedAt: null,
    canManage: false,
    requirements: { declared: true, certificate: true },
    terms: "captura-fiscal-2026-10-22",
    acceptedTerms: null,
  });
  return convex;
}
/** The bell beside the page of the address, as the shell shows them. */
function Shell() {
  const { pathname } = useLocation();
  return (
    <>
      {/* On the right, so the menu, aligned to the bell's end, opens inside the window. */}
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <AlertsBell org={operator} contextKey="k" />
      </div>
      {pathname.includes("/companies/") ? (
        <Companies org={operator} contextKey="k" companyId="c1" />
      ) : (
        <OrganizationStart org={operator} contextKey="k" />
      )}
    </>
  );
}
const panel = (
  environment: "sandbox" | "production",
  { chosen = [], offered }: { chosen?: string[]; offered?: ["sandbox"] } = {},
) => (
  <FixedProductEnvironment
    environment={environment}
    offered={offered}
    onChoose={(next) => chosen.push(next)}
  >
    <Shell />
  </FixedProductEnvironment>
);
const tab = "/app/equipe/companies/c1?aba=captura";

describe("atalho da tarefa de captura (#1510)", () => {
  const steps = (authorized: boolean) => ({
    complete: false,
    steps: [
      { key: "company", state: "done", companyId: "c1" },
      { key: "certificate", state: "done", companyId: "c1" },
      { key: "authorize", state: authorized ? "done" : "todo", companyId: "c1" },
      authorized
        ? { key: "start", state: "todo", companyId: "c1" }
        : { key: "start", state: "blocked", companyId: "c1", reason: "previous" },
    ],
  });
  it.each([
    ["Iniciar a captura", true],
    ["Ativar a captura", false],
  ])(
    "no Sandbox, “%s” abre o endereço de Produção, que oferece a troca",
    async (label, authorized) => {
      const chosen: string[] = [];
      await using _screen = await render(panel("sandbox", { chosen }), {
        convex: server([], steps(authorized)),
        path: "/app/equipe?tarefa=capturar",
      });
      await page.getByRole("link", { name: label }).click();
      await expect.element(page.getByText("Endereço de Produção")).toBeVisible();
      // The test capture, which would not complete the step, is not offered in its place.
      expect(page.getByText("Captura de NF-e de teste (Sandbox)").query()).toBeNull();
      expect(chosen).toEqual([]);
      await page.getByRole("button", { name: "Trocar para Produção" }).click();
      expect(chosen).toEqual(["production"]);
      // The tab itself still opens the capture of the environment on screen.
      await page.getByRole("tab", { name: "Captura" }).click();
      await expect.element(page.getByText("Captura de NF-e de teste (Sandbox)")).toBeVisible();
    },
  );
  it.each([
    ["integration", "Só a integração a retoma, pela API."],
    ["plan", "Proprietário ou Administrador contrata em Uso e plano."],
  ])("quem não consegue iniciar (%s) lê o motivo, sem atalho", async (reason, text) => {
    const capture = steps(true);
    capture.steps[3] = { key: "start", state: "blocked", companyId: "c1", reason };
    await using _screen = await render(panel("sandbox"), {
      convex: server([], capture),
      path: "/app/equipe?tarefa=capturar",
    });
    await expect.element(page.getByText(text, { exact: false })).toBeVisible();
    expect(page.getByRole("link", { name: "Iniciar a captura" }).query()).toBeNull();
  });
});

describe("pendência de captura em Produção com o painel no Sandbox (#1210)", () => {
  it.each([
    ["NF-e em atenção", nfe, "Captura de NF-e (Produção) em atenção"],
    ["NFS-e em atenção", nfse, "Captura de NFS-e (Produção) em atenção"],
    ["NF-e sem consulta há 30 dias", quiet, "Captura de NF-e (Produção) sem consulta"],
  ])(
    "%s: o Início e o sino levam ao aviso, e só a pessoa troca de ambiente",
    async (_, pending, title) => {
      // The page, not `screen`: its root is found by the text of the first page, which leaves.
      for (const from of ["Início", "sino"]) {
        const chosen: string[] = [];
        await using _screen = await render(panel("sandbox", { chosen }), {
          convex: server([pending]),
          path: "/app/equipe",
        });
        if (from === "Início") await page.getByRole("link", { name: "Abrir captura" }).click();
        else {
          await page.getByRole("button", { name: "Alertas: 1 pendência" }).click();
          await page.getByRole("menuitem").getByText(title).click();
        }
        await expect.element(page.getByText(TITLE), { message: from }).toBeVisible();
        await expect.element(page.getByText(title)).toBeVisible();
        expect(chosen).toEqual([]);
        await page.getByRole("button", { name: "Trocar para Produção" }).click();
        expect(chosen).toEqual(["production"]);
      }
    },
  );

  it("as duas capturas paradas cabem num aviso só; sem o que avisar ou sem Produção a escolher, nada", async () => {
    {
      await using screen = await render(panel("sandbox"), {
        convex: server([nfe, nfse]),
        path: tab,
      });
      await expect.element(screen.getByText("Captura de NF-e (Produção) em atenção")).toBeVisible();
      await expect
        .element(screen.getByText("Captura de NFS-e (Produção) em atenção"))
        .toBeVisible();
      expect(screen.getByRole("button", { name: "Trocar para Produção" }).all()).toHaveLength(1);
      // The tab reads the bell's subscription, not one of its own (#569).
      const asked = screen.convex.subscriptions.filter(({ name }) => name === "consoleHome:alerts");
      expect(new Set(asked.map(({ args }) => JSON.stringify(args))).size).toBe(1);
    }
    for (const [ui, pending] of [
      [panel("sandbox"), { ...nfe, companyId: "c2" }],
      [panel("sandbox"), item("certificate-expired", { recordId: null })],
      [panel("production"), nfe],
      [panel("sandbox", { offered: ["sandbox"] }), nfe],
    ] as const) {
      const convex = server([pending]);
      // Produção's own card asks for the session; this notice does not need it to load.
      if (ui.props.environment === "production")
        convex.answer(api.captures.get, undefined, { environment: "production" });
      await using screen = await render(ui, { convex, path: tab });
      await expect.element(screen.getByText(/^Captura de CT-e/).first()).toBeVisible();
      expect(screen.getByText(TITLE).query()).toBeNull();
    }
  });
});
