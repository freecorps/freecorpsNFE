// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { PrivacyPolicyNotice, pendingPrivacyPolicies } from "./privacy-policy-notice";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: (props: { to: string; className?: string; children: React.ReactNode }) => (
    <a href={props.to} className={props.className}>
      {props.children}
    </a>
  ),
}));
afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** Fictional archive: one version in effect and two waiting for their day. */
const archive = {
  "politica-de-privacidade-2026-11-09": { since: "2026-11-09", effective: "2026-11-09" },
  "politica-de-privacidade-2026-12-11": { since: "2026-12-11", effective: "2027-01-10" },
  "politica-de-privacidade-2026-12-13": { since: "2026-12-13", effective: "2027-01-12" },
};
/** The notice's text; it has no live role, since it is there when the page loads. */
const notice = () =>
  screen.getByText("Nova política de privacidade").closest(".ui-callout")?.textContent;
/** An instant in Brasília, UTC−3. */
const at = (local: string) => Date.parse(`${local}-03:00`);

describe("Aviso da política de privacidade no painel (#788)", () => {
  it("lista as versões que ainda não valem, pela data de vigência", () => {
    expect(pendingPrivacyPolicies("2026-12-14", archive).map((entry) => entry.version)).toEqual([
      "politica-de-privacidade-2026-12-11",
      "politica-de-privacidade-2026-12-13",
    ]);
    expect(pendingPrivacyPolicies("2027-01-10", archive).map((entry) => entry.version)).toEqual([
      "politica-de-privacidade-2026-12-13",
    ]);
    expect(pendingPrivacyPolicies("2027-01-12", archive)).toEqual([]);
  });

  it("antes da vigência, diz cada versão e o dia em que passa a valer, com o link", () => {
    render(<PrivacyPolicyNotice now={at("2026-12-14T10:00:00")} archive={archive} />);
    expect(notice()).toContain(
      "a versão de 11/12/2026 passa a valer em 10/01/2027 e a de 13/12/2026, em 12/01/2027",
    );
    expect(screen.getByRole("link", { name: "Ler a política de privacidade" })).toHaveProperty(
      "pathname",
      "/privacidade",
    );
  });

  it("no dia em que a primeira vale, sobra só a outra; a partir da última, some", () => {
    // 23h de 09/01 em Brasília já é 10/01 em UTC: a data é a de Brasília.
    render(<PrivacyPolicyNotice now={at("2027-01-09T23:30:00")} archive={archive} />);
    expect(notice()).toContain("Até a primeira dessas datas");
    cleanup();
    render(<PrivacyPolicyNotice now={at("2027-01-10T00:00:00")} archive={archive} />);
    expect(notice()).toContain(
      "a versão de 13/12/2026 passa a valer em 12/01/2027. Até lá, vale a versão em vigor hoje.",
    );
    cleanup();
    render(<PrivacyPolicyNotice now={at("2027-01-12T00:00:00")} archive={archive} />);
    expect(screen.queryByText("Nova política de privacidade")).toBeNull();
  });

  it("fechado, não volta para a mesma versão; volta quando sai outra mais nova", () => {
    const now = at("2026-12-14T10:00:00");
    render(<PrivacyPolicyNotice now={now} archive={archive} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Fechar aviso da política de privacidade" }),
    );
    expect(screen.queryByText("Nova política de privacidade")).toBeNull();
    cleanup();
    render(<PrivacyPolicyNotice now={now} archive={archive} />);
    expect(screen.queryByText("Nova política de privacidade")).toBeNull();
    cleanup();
    const newer = {
      ...archive,
      "politica-de-privacidade-2026-12-20": { since: "2026-12-20", effective: "2027-01-19" },
    };
    render(<PrivacyPolicyNotice now={at("2026-12-20T10:00:00")} archive={newer} />);
    expect(notice()).toContain("19/01/2027");
  });

  it("sem relógio injetado, some sozinho à meia-noite de Brasília do dia da vigência", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(at("2027-01-11T23:59:00"));
      render(<PrivacyPolicyNotice archive={archive} />);
      expect(notice()).toContain("12/01/2027");
      act(() => {
        vi.advanceTimersByTime(2 * 60_000);
      });
      expect(screen.queryByText("Nova política de privacidade")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
