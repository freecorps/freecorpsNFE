// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { PrivacyPolicyNotice } from "./privacy-policy-notice";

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
  it("com várias versões pendentes, anuncia só a última e diz que há outras antes, com o link (#1155)", () => {
    render(<PrivacyPolicyNotice now={at("2026-12-14T10:00:00")} archive={archive} />);
    expect(notice()).toContain(
      "A versão de 13/12/2026 passa a valer em 12/01/2027. Outras mudanças passam a valer antes; as datas estão na página da política.",
    );
    expect(notice()).not.toContain("10/01/2027");
    expect(screen.getByRole("link", { name: "Ler a política de privacidade" })).toHaveProperty(
      "pathname",
      "/privacidade",
    );
  });

  it("no dia em que a penúltima vale, só a última está pendente; a partir da última, some", () => {
    // 23h de 09/01 em Brasília já é 10/01 em UTC: a data é a de Brasília.
    render(<PrivacyPolicyNotice now={at("2027-01-09T23:30:00")} archive={archive} />);
    expect(notice()).toContain("Outras mudanças passam a valer antes");
    cleanup();
    render(<PrivacyPolicyNotice now={at("2027-01-10T00:00:00")} archive={archive} />);
    expect(notice()).toContain(
      "A versão de 13/12/2026 passa a valer em 12/01/2027. Até lá, vale a versão em vigor hoje.",
    );
    cleanup();
    render(<PrivacyPolicyNotice now={at("2027-01-12T00:00:00")} archive={archive} />);
    expect(screen.queryByText("Nova política de privacidade")).toBeNull();
  });

  it("com duas versões para o mesmo dia, a mais nova é a única mudança anunciada", () => {
    const sameDay = {
      ...archive,
      "politica-de-privacidade-2026-12-11": { since: "2026-12-11", effective: "2027-01-12" },
    };
    render(<PrivacyPolicyNotice now={at("2026-12-14T10:00:00")} archive={sameDay} />);
    expect(notice()).toContain(
      "A versão de 13/12/2026 passa a valer em 12/01/2027. Até lá, vale a versão em vigor hoje.",
    );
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
});
