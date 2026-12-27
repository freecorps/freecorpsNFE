import { useQuery } from "convex/react";
import { page } from "vite-plus/test/browser";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { api } from "../../../../platform/convex/_generated/api";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { FakeConvex, render } from "../../test/render";
import { IssuanceRelease } from "./issuance-release";

const ids = {
  organizationId: "org" as Id<"organizations">,
  companyId: "company" as Id<"companies">,
};
const status = (releaseRecorded: boolean) => ({
  available: false,
  state: "cut" as const,
  blocked: false,
  releaseRecorded,
  updatedAt: 1,
  canManage: true,
  requirements: { declared: true, certificate: true, profile: true },
  terms: "emissao-fiscal",
  acceptedTerms: null,
  stripe: { on: 0, awaiting: 0, projects: [] },
});
afterEach(() => vi.useRealTimers());

function Host() {
  const release = useQuery(api.issuanceFiscal.status, ids);
  return release ? <IssuanceRelease {...ids} organizationSlug="equipe" status={release} /> : null;
}

describe("retirada da emissão real durante o corte geral (#1132)", () => {
  it("o foco vai ao aviso, que fica, quando o botão sai com a liberação", async () => {
    const convex = new FakeConvex();
    convex.answer(api.issuanceFiscal.status, status(true));
    convex.handle(api.issuanceFiscal.disable, () => {
      convex.answer(api.issuanceFiscal.status, status(false));
      return { version: 2 };
    });
    await using screen = await render(<Host />, { convex });
    await screen.getByRole("button", { name: "Desativar emissão real" }).click();
    // Past the dialog's settle time, when a click is a decision and not the opening gesture.
    vi.setSystemTime(Date.now() + 400);
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Desativar emissão real" })
      .click();
    await expect.element(screen.getByText(/não volta sozinha/)).toBeVisible();
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    // The page itself holds the same text: the focus has to be inside it.
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain("Emissão real interrompida neste site");
    expect(convex.calls.map(({ name }) => name)).toEqual(["issuanceFiscal:disable"]);
  });
});
