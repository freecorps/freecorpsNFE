import { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render, type Rendered } from "../../test/render";
import { OrganizationStart } from "../organizations/organization-home";
import { Issuances } from "../issuance/issuances";
import { NfseProfile } from "../issuance/nfse-profile";
import type { Organization } from "../organizations/organizations";
import { Projects } from "../projects/projects";
import { storageKey } from "./page-queries";
import { FixedProductEnvironment } from "./product-environment";

/**
 * How many round trips to the server a page takes to fill, with `FakeConvex({ roundTrips: true })`:
 * each round trip answers, together, every query asked since the previous one, as the server does
 * with a batch of the WebSocket. A query asked only after another answered costs one more round
 * trip, about 150 ms measured from São Paulo (#564).
 */
const owner: Organization = {
  id: "org" as Organization["id"],
  name: "Equipe Ipê",
  slug: "equipe",
  role: "owner",
  membershipId: "m" as Organization["membershipId"],
  membershipVersion: 1,
  memberCount: 3,
  ownerCount: 1,
  closure: null,
  termsOfUse: null,
  custody: null,
  idleClosure: null,
  delinquency: null,
  capabilities: {
    manageOrganization: true,
    manageMembers: true,
    manageIntegrations: true,
    operateDocuments: true,
    readDocuments: true,
  },
};
const company = {
  id: "c1",
  name: "Ipê Serviços Ltda",
  cnpj: "11444777000161",
  kind: "declared",
  canRead: true,
  canWrite: true,
  canManage: true,
};
const page = <T,>(rows: T[]) => ({ page: rows, isDone: true, continueCursor: "" });
const summary = {
  environment: "sandbox",
  companies: { count: 1, truncated: false },
  month: {
    environment: "sandbox",
    issuances: { authorized: 0, processing: 0, rejected: 0, cancelled: 0 },
    received: 1,
    partial: false,
  },
  tasks: {
    import: { complete: true, steps: [], demonstrationCompanyId: null },
    issue: { complete: true, steps: [] },
    capture: { complete: true, steps: [] },
    integrate: { complete: true, steps: [] },
  },
};
/** `consoleHome.alerts`: nothing pending; the Início asks it with the summary (#569). */
const alerts = {
  pending: [],
  total: 0,
  rest: [],
  seen: [],
  seenRest: [],
  seenTotal: 0,
  failedImports: 0,
  partial: false,
};
const document = {
  id: "d1",
  model: "55",
  number: "4821",
  issuer: "Fornecedor Sintético Ltda",
  issuedAt: null,
  importedAt: Date.UTC(2026, 11, 1, 15),
  total: "150.00",
  fiscalStatus: "authorized",
};

/** The server of these tests: the deployment answered before the page, as the shell asks it. */
function server() {
  const convex = new FakeConvex({ roundTrips: true });
  convex.ready(api.deployment.current);
  convex.answer(api.deployment.current, { environment: "sandbox" });
  convex.answer(api.companies.list, page([company]));
  convex.answer(api.consoleCompany.context, company);
  convex.answer(api.consoleCompany.sole, company);
  return convex;
}
/** Round trips until `filled` holds; stops at `max` so a page that never fills fails the test. */
async function roundTripsUntil(screen: Rendered, filled: () => boolean, max = 6) {
  let trips = 0;
  while (!filled() && trips < max) {
    await screen.roundTrip();
    trips += 1;
  }
  return trips;
}
const shows = (screen: Rendered, text: string) => () =>
  (screen.container.textContent ?? "").includes(text);

describe("primeiras consultas na mesma ida (#564)", () => {
  beforeEach(() => localStorage.clear());

  it("o Início com empresa lembrada mostra os recentes na primeira ida", async () => {
    localStorage.setItem(storageKey(owner.id), company.id);
    const convex = server();
    convex.answer(api.consoleHome.summary, summary);
    convex.answer(api.consoleHome.alerts, alerts);
    convex.answer(api.documents.list, page([document]));
    convex.answer(api.imports.recent, []);
    await using screen = await render(<OrganizationStart org={owner} contextKey="k" />, {
      convex,
      path: "/app/equipe",
    });
    expect(await roundTripsUntil(screen, shows(screen, "NF-e 4821"))).toBe(1);
    await expect.element(screen.getByText("Nenhuma importação nesta empresa ainda.")).toBeVisible();
  });

  it("o Início sem empresa lembrada espera só a empresa única, uma ida a mais", async () => {
    const convex = server();
    convex.answer(api.consoleHome.summary, summary);
    convex.answer(api.consoleHome.alerts, alerts);
    convex.answer(api.documents.list, page([document]));
    convex.answer(api.imports.recent, []);
    await using screen = await render(<OrganizationStart org={owner} contextKey="k" />, {
      convex,
      path: "/app/equipe",
    });
    expect(await roundTripsUntil(screen, shows(screen, "NF-e 4821"))).toBe(2);
  });

  it("o Início em Produção só pede a lista depois de o servidor dizer que a empresa a tem", async () => {
    localStorage.setItem(storageKey(owner.id), company.id);
    const convex = server();
    convex.answer(api.consoleHome.summary, summary);
    convex.answer(api.consoleHome.alerts, alerts);
    convex.answer(api.documents.served, true);
    convex.answer(api.documents.list, page([document]));
    await using screen = await render(
      <FixedProductEnvironment environment="production">
        <OrganizationStart org={owner} contextKey="k" />
      </FixedProductEnvironment>,
      { convex, path: "/app/equipe" },
    );
    expect(await roundTripsUntil(screen, shows(screen, "NF-e 4821"))).toBe(2);
    const asked = convex.prewarms.map((entry) => entry.name);
    expect(asked).toContain("documents:served");
    // The server refuses both ahead of that answer, and the imports always.
    expect(asked).not.toContain("documents:list");
    expect(asked).not.toContain("imports:recent");
  });

  it("Emissões com a empresa da URL mostra a lista na primeira ida", async () => {
    const convex = server();
    convex.answer(api.issuanceConsole.context, {
      companyId: company.id,
      company: { name: company.name, cnpj: company.cnpj, demonstration: false },
      canIssue: true,
      transport: "simulated",
      productionGate: null,
    });
    convex.answer(api.nfseProfiles.get, null);
    convex.answer(api.issuanceConsole.list, page([]));
    await using screen = await render(<Issuances org={owner} contextKey="k" />, {
      convex,
      path: `/app/equipe/issuances?company=${company.id}`,
    });
    expect(await roundTripsUntil(screen, shows(screen, "Nenhuma emissão desta empresa"))).toBe(1);
  });

  it("Emissões de uma empresa sem acesso mostra só a recusa, nunca a lista pedida antes", async () => {
    const convex = server();
    // The server refuses the company: no confirmation, and the list asked ahead fails.
    convex.answer(api.consoleCompany.context, null);
    convex.answer(api.issuanceConsole.list, new Error("NOT_FOUND"));
    const asked = () => convex.prewarms.filter((entry) => entry.name === "issuanceConsole:list");
    const path = "/app/equipe/issuances?company=alheia";
    {
      await using screen = await render(<Issuances org={owner} contextKey="k" />, { convex, path });
      // Asked while the server confirms the company, as Documentos does.
      expect(asked().length).toBeGreaterThan(0);
      expect(await roundTripsUntil(screen, shows(screen, "Empresa indisponível"))).toBe(1);
      await screen.roundTrip();
      expect(shows(screen, "Nenhuma emissão")()).toBe(false);
      expect(convex.subscriptions.some((entry) => entry.name === "issuanceConsole:list")).toBe(
        false,
      );
    }
    // Back to the page with the refusal already known: nothing is asked for that company.
    const before = asked().length;
    await using screen = await render(<Issuances org={owner} contextKey="k" />, { convex, path });
    await expect.element(screen.getByText("Empresa indisponível")).toBeVisible();
    expect(asked().length).toBe(before);
  });
});

describe("rota direta de um projeto (#1025)", () => {
  // The sections' own chunks (#1022), already served: the wait below is for data, not for code.
  beforeAll(() => Promise.all([import("../stripe/stripe"), import("../projects/project-keys")]));
  /** The project as the route opens it: `projects.get` asked first, the rest after its answer. */
  function projectServer() {
    const convex = server();
    convex.answer(api.projects.get, {
      id: "p1",
      name: "Loja",
      externalReference: "erp-loja",
      state: "active",
      version: 1,
      accessVersion: "1:1:",
    });
    convex.answer(api.projects.companies, page([]));
    convex.answer(api.stripe.listConnections, page([]));
    convex.answer(api.keys.list, page([]));
    return convex;
  }
  const project = (section: string) => (
    <Projects org={owner} contextKey="k" projectId="p1" section={section} />
  );
  const path = (section: string) => `/app/equipe/developer/${section}/p1`;

  it.each([
    ["stripe", "stripe:listConnections", "Nenhuma conexão"],
    ["keys", "keys:list", "Nenhuma chave"],
  ])("%s chega junto das concessões, na segunda ida", async (section, list, empty) => {
    const convex = projectServer();
    await using screen = await render(project(section), { convex, path: path(section) });
    // The section's code (#1022) arrives by itself, so the wait counts the trips it is given: after
    // the second one, nothing else is asked for the list to show.
    await screen.roundTrip();
    expect(shows(screen, empty)()).toBe(false);
    await screen.roundTrip();
    await expect.poll(shows(screen, empty)).toBe(true);
    // Asked ahead and by the page with the same arguments: one subscription at the server.
    const args = (entries: FakeConvex["prewarms"]) => [
      ...new Set(entries.filter((e) => e.name === list).map((e) => JSON.stringify(e.args))),
    ];
    expect(args(convex.prewarms)).toHaveLength(1);
    expect(args(convex.subscriptions)).toEqual(args(convex.prewarms));
  });

  it("um projeto que a pessoa não abre não pede concessões nem conexões", async () => {
    const convex = projectServer();
    convex.answer(api.projects.get, null);
    await using screen = await render(project("stripe"), { convex, path: path("stripe") });
    expect(await roundTripsUntil(screen, shows(screen, "Projeto indisponível"))).toBe(1);
    await screen.roundTrip();
    const asked = [...convex.prewarms, ...convex.subscriptions].map((entry) => entry.name);
    expect(asked).toContain("projects:get");
    expect(asked).not.toContain("projects:companies");
    expect(asked).not.toContain("stripe:listConnections");
  });
});

describe("perfil NFS-e entre as telas (#567)", () => {
  beforeEach(() => localStorage.clear());

  it("de Emissões para Empresa › Fiscal, o perfil é a mesma assinatura, sem nova execução", async () => {
    const convex = server();
    convex.answer(api.issuanceConsole.context, {
      companyId: company.id,
      company: { name: company.name, cnpj: company.cnpj, demonstration: false },
      canIssue: true,
      transport: "simulated",
      productionGate: null,
    });
    convex.answer(api.nfseProfiles.get, null);
    convex.answer(api.issuanceConsole.list, page([]));
    // The company page's record, enough for its NFS-e section.
    const record = { ...company, kind: "declared" } as unknown as Parameters<
      typeof NfseProfile
    >[0]["company"];
    function Tour() {
      const [where, setWhere] = useState<"issuances" | "company">("issuances");
      return (
        <>
          <button type="button" onClick={() => setWhere("company")}>
            Ir para a empresa
          </button>
          {where === "issuances" ? (
            <Issuances org={owner} contextKey="k" />
          ) : (
            <NfseProfile org={owner} company={record} contextKey="k" />
          )}
        </>
      );
    }
    await using screen = await render(<Tour />, {
      convex,
      path: `/app/equipe/issuances?company=${company.id}`,
    });
    await roundTripsUntil(screen, shows(screen, "Nenhuma emissão desta empresa"));
    await screen.getByRole("button", { name: "Ir para a empresa" }).click();
    await screen.roundTrip();
    // Every subscription of the profile, from both screens, has the same arguments: the client
    // sends the server one, and the cache keeps it across the navigation.
    const profiles = new Set(
      convex.subscriptions
        .filter((entry) => entry.name === "nfseProfiles:get")
        .map((entry) => JSON.stringify(entry.args)),
    );
    expect([...profiles]).toEqual([
      JSON.stringify({ organizationId: owner.id, companyId: company.id, contextKey: "k" }),
    ]);
  });
});
