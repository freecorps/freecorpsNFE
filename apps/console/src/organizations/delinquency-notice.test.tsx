// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { delinquencyMail } from "../../../../platform/convex/delinquency";
import { DelinquencyCallout } from "./delinquency-notice";
import { useDelinquency } from "./use-delinquency";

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
const standing = { canAct: true as const, dueAt, closeAt: dueAt + 70 * DAY, covered: [] };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(dueAt + 10 * DAY);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
type Standing = Parameters<typeof DelinquencyCallout>[0]["standing"];
/** The notice as the layout draws it: only while the delinquency holds. */
function Shown({ delinquency }: { delinquency: Standing }) {
  const standing = useDelinquency({ delinquency });
  return standing && <DelinquencyCallout slug="equipe" standing={standing} view="home" />;
}
const show = (delinquency: Standing) => render(<Shown delinquency={delinquency} />);

describe("Aviso da organização com plano vencido sem pagamento (#1041)", () => {
  it("quem gerencia a cobrança lê a data do e-mail, a consequência e o caminho até Cobrança", () => {
    show(standing);
    const text = screen.getByRole("status").textContent;
    expect(text).toContain("Organização será encerrada em 06/04/2027 por falta de pagamento");
    expect(text).toContain("O plano venceu em 26/01/2027");
    expect(text).toContain("antes de 06/04/2027 às 23:30, no horário de Brasília");
    expect(text).toContain(
      "Depois, os documentos fiscais e os cadastros são excluídos, salvo retenção",
    );
    // A payment for a period already over is held for review: no payment is said to be enough.
    expect(text).toContain("Se um pagamento estiver em análise, fale com o suporte");
    expect(text).not.toMatch(/pague/i);
    expect(
      delinquencyMail({
        ...standing,
        mail: "reminder",
        organization: "Equipe",
        slug: "equipe",
        siteUrl: "https://console.example.invalid",
        operator: null,
      }).subject,
    ).toContain("encerrada em 06/04/2027");
    expect(screen.getByRole("link", { name: "Ver opções em Cobrança" }).getAttribute("href")).toBe(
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
    expect(text).toContain("ainda está aberta");
    expect(text).not.toContain("será encerrada em");
    expect(screen.getByRole("link", { name: "Ver opções em Cobrança" })).toBeTruthy();
  });

  it("quem não pode pagar lê a quem recorrer, sem data nem ação", () => {
    show({ canAct: false, covered: [] });
    const text = screen.getByRole("status").textContent;
    expect(text).toContain("fale com um proprietário ou administrador");
    expect(text).not.toMatch(/\d{2}\/\d{2}\/\d{4}/);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("com a página aberta, some no início da vigência de um plano e volta no fim dela", () => {
    const now = Date.now();
    const covered = [{ startsAt: now + DAY, endsAt: now + 3 * DAY }];
    const pass = (ms: number) =>
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    for (const value of [
      { ...standing, covered },
      { canAct: false as const, covered },
    ]) {
      vi.setSystemTime(now);
      show(value);
      expect(screen.getByRole("status")).toBeTruthy();
      pass(DAY + 100);
      expect(screen.queryByRole("status")).toBeNull();
      pass(2 * DAY);
      expect(screen.getByRole("status")).toBeTruthy();
      cleanup();
    }
  });

  it("com a página aberta, o prazo que vence muda o texto", () => {
    vi.setSystemTime(standing.closeAt - DAY);
    show(standing);
    act(() => {
      vi.advanceTimersByTime(DAY + 100);
    });
    expect(screen.getByRole("status").textContent).toContain("terminou em 06/04/2027");
  });
});
