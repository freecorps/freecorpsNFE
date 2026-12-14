// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  PRIVACY_POLICY_ARCHIVE,
  PRIVACY_POLICY_VERSION,
} from "../../../../platform/convex/lib/privacyPolicyArchive";
import {
  TERMS_OF_USE_ARCHIVE,
  TERMS_OF_USE_VERSION,
} from "../../../../platform/convex/lib/termsOfUseArchive";
import { termsBlocks } from "./capture-terms";
import {
  CurrentPrivacyPolicyPage,
  CurrentTermsOfUsePage,
  PrivacyPolicyVersion,
  TERMS_NOTICE_DAYS,
  TermsOfUseVersion,
  archivedPrivacyPolicy,
} from "./public-texts";

vi.mock("../session/auth-layout", () => ({
  AuthLayout: (props: { children: React.ReactNode }) => <main>{props.children}</main>,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  Link: (props: { to: string; children: React.ReactNode }) => (
    <a href={props.to}>{props.children}</a>
  ),
}));
afterEach(cleanup);

/** The repository root, from the root or from `apps/console` (its `test` script). */
function repository(dir = process.cwd()): string {
  if (existsSync(join(dir, "docs/termos/arquivo"))) return dir;
  if (dirname(dir) === dir) throw new Error("docs/termos/arquivo não encontrado");
  return repository(dirname(dir));
}
const archive = join(repository(), "docs/termos/arquivo");

describe("Política de privacidade arquivada (#428)", () => {
  it("cada arquivo tem a versão e o SHA-256 registrados, e só eles", () => {
    const files = readdirSync(archive)
      .filter((name) => name.startsWith("politica-de-privacidade-") && name.endsWith(".md"))
      .map((name) => name.slice(0, -3));
    expect(files.sort()).toEqual(Object.keys(PRIVACY_POLICY_ARCHIVE).sort());
    expect(Object.keys(archivedPrivacyPolicy).sort()).toEqual(files.sort());
    for (const version of files) {
      const data = readFileSync(join(archive, `${version}.md`));
      expect(data.includes(0x0d), `${version} tem CR`).toBe(false);
      expect(data.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), version).toBe(false);
      expect(createHash("sha256").update(data).digest("hex"), version).toBe(
        PRIVACY_POLICY_ARCHIVE[version]?.sha256,
      );
      expect(PRIVACY_POLICY_ARCHIVE[version]?.since, version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(PRIVACY_POLICY_ARCHIVE[version]?.effective, version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(
        PRIVACY_POLICY_ARCHIVE[version]!.effective >= PRIVACY_POLICY_ARCHIVE[version]!.since,
      ).toBe(true);
      expect(archivedPrivacyPolicy[version]).toBe(data.toString("utf8"));
      expect(() => termsBlocks(archivedPrivacyPolicy[version]!)).not.toThrow();
    }
    expect(PRIVACY_POLICY_ARCHIVE).toHaveProperty(PRIVACY_POLICY_VERSION);
  });

  it("cada versão vale 30 dias depois de publicada, salvo o motivo registrado (#753)", () => {
    // Section 9: a change in what is processed is noticed at least 30 days before it holds; one
    // required by law or security may hold earlier, with the reason in `shortNotice`.
    const day = 86_400_000;
    for (const [version, entry] of Object.entries(PRIVACY_POLICY_ARCHIVE)) {
      const days = (Date.parse(entry.effective) - Date.parse(entry.since)) / day;
      if (days < 30)
        expect(entry.shortNotice?.trim(), `${version} vale ${days} dias depois`).toBeTruthy();
      if (entry.noticeWaived !== undefined) expect(entry.noticeWaived.trim(), version).toBeTruthy();
    }
  });
});

describe("Textos legais públicos (#428)", () => {
  it("/privacidade mostra a política em vigor, com versão, data e hash", () => {
    render(<CurrentPrivacyPolicyPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Política de privacidade" })).toBeTruthy();
    expect(screen.getByText(/Encarregado: Wolf Stievano/)).toBeTruthy();
    expect(screen.getByText(PRIVACY_POLICY_ARCHIVE[PRIVACY_POLICY_VERSION]!.sha256)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Termos de uso" }).getAttribute("href")).toBe(
      "/termos",
    );
  });

  it("/privacidade diz qual versão vale hoje e quando entra a publicada (#703)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // 11/12/2026 in Brasília: 1.3 published, 1.2 waiting for 08/01/2027, 1.1 holding.
      vi.setSystemTime(Date.parse("2026-12-11T12:00:00-03:00"));
      const { container } = render(
        <PrivacyPolicyVersion version="politica-de-privacidade-2026-12-11" />,
      );
      expect(
        screen.getByText(
          "Vale de 10/01/2027 a 11/01/2027. Hoje vale a versão publicada em 09/11/2026.",
        ),
      ).toBeTruthy();
      const list = container.querySelector(".public-text__versions")!.textContent;
      expect(list).toContain("politica-de-privacidade-2026-12-13 (vale a partir de 12/01/2027)");
      expect(list).toContain("politica-de-privacidade-2026-12-11 (vale a partir de 10/01/2027)");
      expect(list).toContain("politica-de-privacidade-2026-12-09 (vale a partir de 08/01/2027)");
      expect(list).toContain("politica-de-privacidade-2026-11-09 (em vigor)");
      cleanup();

      render(<PrivacyPolicyVersion version="politica-de-privacidade-2026-12-09" />);
      expect(
        screen.getByText(
          "Vale de 08/01/2027 a 09/01/2027. Hoje vale a versão publicada em 09/11/2026.",
        ),
      ).toBeTruthy();
      cleanup();

      render(<PrivacyPolicyVersion version="politica-de-privacidade-2026-11-01" />);
      expect(screen.getByText("Substituída em 09/11/2026.")).toBeTruthy();
      cleanup();

      // 07/01/2027 at 23:30 in Brasília is already 08/01 in UTC: the day is Brasília's.
      vi.setSystemTime(Date.parse("2027-01-07T23:30:00-03:00"));
      render(<PrivacyPolicyVersion version="politica-de-privacidade-2026-11-09" />);
      expect(screen.getByText("Em vigor desde 09/11/2026.")).toBeTruthy();
      cleanup();

      vi.setSystemTime(Date.parse("2027-01-08T00:30:00-03:00"));
      render(<PrivacyPolicyVersion version="politica-de-privacidade-2026-12-09" />);
      expect(screen.getByText("Em vigor desde 08/01/2027.")).toBeTruthy();
      cleanup();
      render(<PrivacyPolicyVersion version="politica-de-privacidade-2026-11-09" />);
      expect(screen.getByText("Substituída em 08/01/2027.")).toBeTruthy();
      cleanup();

      vi.setSystemTime(Date.parse("2027-01-10T00:00:00-03:00"));
      render(<PrivacyPolicyVersion version="politica-de-privacidade-2026-12-11" />);
      expect(screen.getByText("Em vigor desde 10/01/2027.")).toBeTruthy();
      cleanup();
      render(<PrivacyPolicyVersion version="politica-de-privacidade-2026-12-13" />);
      expect(
        screen.getByText(
          "Vale a partir de 12/01/2027. Hoje vale a versão publicada em 11/12/2026.",
        ),
      ).toBeTruthy();
      cleanup();

      vi.setSystemTime(Date.parse("2027-01-12T00:00:00-03:00"));
      render(<PrivacyPolicyVersion version="politica-de-privacidade-2026-12-13" />);
      expect(screen.getByText("Em vigor desde 12/01/2027.")).toBeTruthy();
      cleanup();
      render(<PrivacyPolicyVersion version="politica-de-privacidade-2026-12-11" />);
      expect(screen.getByText("Substituída em 12/01/2027.")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("/termos diz para quem cada versão vale e até quando a substituída vale para quem a aceitou (#703)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.parse("2026-12-13T12:00:00-03:00"));
      const { container } = render(<TermsOfUseVersion version="termos-de-uso-2026-12-13" />);
      expect(
        screen.getByText(
          "Versão atual. Vale para as organizações criadas desde 13/12/2026; para as que já existiam, desde o aceite ou a partir de 12/01/2027.",
        ),
      ).toBeTruthy();
      const list = container.querySelector(".public-text__versions")!.textContent;
      expect(list).toContain("termos-de-uso-2026-12-13 (atual)");
      expect(list).toContain("termos-de-uso-2026-12-12 (vale até 11/01/2027 para quem a aceitou)");
      expect(list).toContain("termos-de-uso-2026-12-11 (vale até 10/01/2027 para quem a aceitou)");
      expect(list).toContain("termos-de-uso-2026-12-09 (vale até 09/01/2027 para quem a aceitou)");
      expect(list).toContain("termos-de-uso-2026-11-09 (vale até 07/01/2027 para quem a aceitou)");
      cleanup();
      render(<TermsOfUseVersion version="termos-de-uso-2026-12-12" />);
      expect(
        screen.getByText(
          "Substituída em 13/12/2026 para as organizações novas. Para as que a aceitaram, vale até o aceite de uma versão mais nova ou até 11/01/2027.",
        ),
      ).toBeTruthy();
      cleanup();
      render(<TermsOfUseVersion version="termos-de-uso-2026-12-11" />);
      expect(
        screen.getByText(
          "Substituída em 12/12/2026 para as organizações novas. Para as que a aceitaram, vale até o aceite de uma versão mais nova ou até 10/01/2027.",
        ),
      ).toBeTruthy();
      cleanup();
      render(<TermsOfUseVersion version="termos-de-uso-2026-12-09" />);
      expect(
        screen.getByText(
          "Substituída em 11/12/2026 para as organizações novas. Para as que a aceitaram, vale até o aceite de uma versão mais nova ou até 09/01/2027.",
        ),
      ).toBeTruthy();
      cleanup();
      render(<TermsOfUseVersion version="termos-de-uso-2026-11-05" />);
      expect(screen.getByText("Substituída em 09/11/2026.")).toBeTruthy();
      cleanup();

      // 09/01/2027 at 23:59 in Brasília is its last day; the 10th is not.
      vi.setSystemTime(Date.parse("2027-01-09T23:59:00-03:00"));
      render(<TermsOfUseVersion version="termos-de-uso-2026-12-09" />);
      expect(
        screen.getByText(/vale até o aceite de uma versão mais nova ou até 09\/01\/2027/),
      ).toBeTruthy();
      cleanup();
      vi.setSystemTime(Date.parse("2027-01-10T00:00:00-03:00"));
      render(<TermsOfUseVersion version="termos-de-uso-2026-12-09" />);
      expect(screen.getByText("Substituída em 11/12/2026.")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("os 30 dias do console são os do servidor, e a vigência da política acompanha a publicação (#703)", async () => {
    const { TERMS_OF_USE_NOTICE_DAYS } = await import("../../../../platform/convex/lib/termsOfUse");
    expect(TERMS_NOTICE_DAYS).toBe(TERMS_OF_USE_NOTICE_DAYS);
    // A newer version never takes effect before an older one: otherwise the older would replace it.
    const bySince = Object.values(PRIVACY_POLICY_ARCHIVE).sort((a, b) =>
      a.since.localeCompare(b.since),
    );
    for (let i = 1; i < bySince.length; i++)
      expect(bySince[i]!.effective >= bySince[i - 1]!.effective).toBe(true);
    // The day written in each text is the one registered.
    const months = [
      "janeiro",
      "fevereiro",
      "março",
      "abril",
      "maio",
      "junho",
      "julho",
      "agosto",
      "setembro",
      "outubro",
      "novembro",
      "dezembro",
    ];
    for (const [version, entry] of Object.entries(PRIVACY_POLICY_ARCHIVE)) {
      const [year, month, day] = entry.effective.split("-").map(Number);
      const written = `${day} de ${months[month! - 1]} de ${year}`;
      if (entry.effective !== entry.since)
        expect(archivedPrivacyPolicy[version], version).toContain(`vigente a partir de ${written}`);
    }
  });

  it("/termos mostra os termos de uso em vigor, com a cláusula de operadora", () => {
    expect(TERMS_OF_USE_VERSION).not.toBeNull();
    render(<CurrentTermsOfUsePage />);
    expect(screen.getByRole("heading", { level: 1, name: "Termos de uso" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Cláusula de operadora" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "5A. Cobrança" })).toBeTruthy();
    expect(screen.getByText(TERMS_OF_USE_ARCHIVE[TERMS_OF_USE_VERSION!]!.sha256)).toBeTruthy();
    // Without a return address there is nothing to go back to, only the other text.
    expect(screen.queryByText("Voltar")).toBeNull();
    expect(screen.getByRole("link", { name: "Política de privacidade" }).getAttribute("href")).toBe(
      "/privacidade",
    );
  });

  it("aberta do console, a página dos termos volta para onde estava", () => {
    render(<TermsOfUseVersion version={TERMS_OF_USE_VERSION!} voltar="/app/acme" />);
    expect(screen.getByRole("link", { name: "Voltar" }).getAttribute("href")).toBe("/app/acme");
  });

  it("uma versão desconhecida não mostra outro texto no lugar", () => {
    render(<TermsOfUseVersion version="termos-de-uso-2099-01-01" />);
    expect(screen.getByText("Versão dos termos de uso não encontrada")).toBeTruthy();
    expect(screen.queryByText("SHA-256 do texto")).toBeNull();
    cleanup();
    render(<PrivacyPolicyVersion version="politica-de-privacidade-2099-01-01" />);
    expect(screen.getByText("Versão da política de privacidade não encontrada")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ler a política atual" })).toBeTruthy();
  });
});
