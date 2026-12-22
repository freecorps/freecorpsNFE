// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { delinquencyMail } from "../../../../platform/convex/delinquency";
import { DelinquencyCallout } from "./delinquency-notice";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    hash,
    children,
  }: {
    to: string;
    params: { organizationSlug: string };
    hash?: string;
    children: React.ReactNode;
  }) => (
    <a href={to.replace("$organizationSlug", params.organizationSlug) + (hash ? `#${hash}` : "")}>
      {children}
    </a>
  ),
}));

const DAY = 86_400_000;
// 26/01/2027 at 23:30 in Brasília, already the 27th in UTC; the 70th day falls on 06/04/2027.
const dueAt = Date.UTC(2027, 0, 27, 2, 30);
const standing = { canAct: true as const, dueAt, closeAt: dueAt + 70 * DAY };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(dueAt + 10 * DAY);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const show = (value: Parameters<typeof DelinquencyCallout>[0]["standing"], view = "home") =>
  render(<DelinquencyCallout slug="equipe" standing={value} view={view} />);

describe("Aviso da organização com plano vencido sem pagamento (#1041)", () => {
  it("quem gerencia a cobrança lê a data do e-mail, a consequência e o caminho até Cobrança", () => {
    show(standing);
    const text = screen.getByRole("status").textContent;
    expect(text).toContain("Organização será encerrada em 06/04/2027 por falta de pagamento");
    expect(text).toContain("O plano venceu em 26/01/2027");
    expect(text).toContain("antes de 06/04/2027 às 23:30, no horário de Brasília");
    expect(text).toContain("apaga os documentos fiscais e os cadastros");
    expect(
      delinquencyMail({
        ...standing,
        mail: "reminder",
        organization: "Equipe",
        slug: "equipe",
        siteUrl: "https://console.example.invalid",
      }).subject,
    ).toContain("encerrada em 06/04/2027");
    expect(screen.getByRole("link", { name: "Regularizar em Cobrança" }).getAttribute("href")).toBe(
      "/app/equipe/usage#usage-plans",
    );
    expect(screen.getByRole("link", { name: "Exportar dados" }).getAttribute("href")).toBe(
      "/app/equipe/exports",
    );
  });

  it("passado o prazo sem encerramento, não promete data futura nem diz que já encerrou", () => {
    vi.setSystemTime(standing.closeAt + DAY);
    show(standing);
    const text = screen.getByRole("status").textContent;
    expect(text).toContain("O prazo para regularizar o plano terminou em 06/04/2027");
    expect(text).toContain("ainda não foi encerrada");
    expect(text).not.toContain("será encerrada em");
    expect(screen.getByRole("link", { name: "Regularizar em Cobrança" })).toBeTruthy();
  });

  it("quem não pode pagar lê a quem recorrer, sem data nem ação", () => {
    show({ canAct: false });
    const text = screen.getByRole("status").textContent;
    expect(text).toContain("fale com um proprietário ou administrador");
    expect(text).not.toMatch(/\d{2}\/\d{2}\/\d{4}/);
    expect(screen.queryByRole("link")).toBeNull();
  });
});
