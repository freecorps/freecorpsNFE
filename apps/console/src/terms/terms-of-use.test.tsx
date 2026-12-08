// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import {
  TERMS_OF_USE_ARCHIVE,
  TERMS_OF_USE_VERSION,
} from "../../../../platform/convex/lib/termsOfUseArchive";
import {
  ISSUANCE_TERMS_ARCHIVE,
  ISSUANCE_TERMS_VERSION,
} from "../../../../platform/convex/lib/issuanceTerms";
import { termsBlocks } from "./capture-terms";
import {
  TermsOfUseLink,
  TermsOfUseNotice,
  archivedTermsOfUse,
  effectiveDate,
} from "./terms-of-use";

const accept = vi.hoisted(() => vi.fn());
/** The router's location; the test moves it together with the address bar. */
const route = vi.hoisted(() => ({ location: { pathname: "/", searchStr: "" } }));
vi.mock("convex/react", () => ({ useMutation: () => accept }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useLocation: (options?: { select?: (location: typeof route.location) => unknown }) =>
    options?.select ? options.select(route.location) : route.location,
  Link: (props: {
    to: string;
    params?: { version: string };
    search?: Record<string, string>;
    children: React.ReactNode;
  }) => (
    <a
      href={
        props.to.replace("$version", props.params?.version ?? "") +
        (props.search && Object.keys(props.search).length
          ? `?${new URLSearchParams(props.search)}`
          : "")
      }
    >
      {props.children}
    </a>
  ),
}));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  route.location = { pathname: "/", searchStr: "" };
  window.history.replaceState(null, "", "/");
});

/** The repository root, from the root or from `apps/console` (its `test` script). */
function repository(dir = process.cwd()): string {
  if (existsSync(join(dir, "docs/termos/arquivo"))) return dir;
  if (dirname(dir) === dir) throw new Error("docs/termos/arquivo não encontrado");
  return repository(dirname(dir));
}
const archive = join(repository(), "docs/termos/arquivo");

describe("Termos de uso arquivados (#586)", () => {
  it("cada arquivo tem a versão e o SHA-256 que o servidor registra, e só eles", () => {
    const names = readdirSync(archive).filter((name) => name.endsWith(".md"));
    // Every archived text belongs to the capture or issuance terms, the terms of use or the
    // privacy policy.
    for (const name of names)
      expect(name).toMatch(
        /^(captura-fiscal|emissao-fiscal|termos-de-uso|politica-de-privacidade)-.+\.md$/,
      );
    const files = names
      .filter((name) => name.startsWith("termos-de-uso-"))
      .map((name) => name.slice(0, -3));
    expect(files.sort()).toEqual(Object.keys(TERMS_OF_USE_ARCHIVE).sort());
    expect(Object.keys(archivedTermsOfUse).sort()).toEqual(files.sort());
    for (const version of files) {
      const data = readFileSync(join(archive, `${version}.md`));
      expect(data.includes(0x0d), `${version} tem CR`).toBe(false);
      expect(data.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), version).toBe(false);
      expect(createHash("sha256").update(data).digest("hex"), version).toBe(
        TERMS_OF_USE_ARCHIVE[version]?.sha256,
      );
      expect(TERMS_OF_USE_ARCHIVE[version]?.since, version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(archivedTermsOfUse[version]).toBe(data.toString("utf8"));
      expect(() => termsBlocks(archivedTermsOfUse[version]!)).not.toThrow();
    }
    if (TERMS_OF_USE_VERSION !== null)
      expect(TERMS_OF_USE_ARCHIVE).toHaveProperty(TERMS_OF_USE_VERSION);
  });

  it("os termos da emissão fiscal (ADR 0013) têm a versão e o SHA-256 que o servidor registra", () => {
    const files = readdirSync(archive)
      .filter((name) => name.startsWith("emissao-fiscal-") && name.endsWith(".md"))
      .map((name) => name.slice(0, -3));
    expect(files.sort()).toEqual(Object.keys(ISSUANCE_TERMS_ARCHIVE).sort());
    expect(ISSUANCE_TERMS_ARCHIVE).toHaveProperty(ISSUANCE_TERMS_VERSION);
    for (const version of files) {
      const data = readFileSync(join(archive, `${version}.md`));
      expect(data.includes(0x0d), `${version} tem CR`).toBe(false);
      expect(data.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), version).toBe(false);
      expect(createHash("sha256").update(data).digest("hex"), version).toBe(
        ISSUANCE_TERMS_ARCHIVE[version]?.sha256,
      );
      expect(ISSUANCE_TERMS_ARCHIVE[version]?.since, version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(() => termsBlocks(data.toString("utf8"))).not.toThrow();
    }
  });
});

describe("Aviso dos termos de uso pendentes (#586)", () => {
  const organizationId = "org" as Id<"organizations">;
  // 09/01/2027, midnight in Brasília.
  const pending = { version: "termos-de-uso-2026-12-10", effectiveAt: Date.UTC(2027, 0, 9, 3) };

  it("antes da vigência, avisa a data; o proprietário lê e aceita no console", () => {
    expect(effectiveDate(pending.effectiveAt)).toBe("09/01/2027");
    render(
      <TermsOfUseNotice
        organizationId={organizationId}
        role="owner"
        pending={pending}
        now={pending.effectiveAt - 1}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("passam a valer em 09/01/2027");
    fireEvent.click(screen.getByRole("button", { name: "Ler e aceitar" }));
    const dialog = screen.getByRole("alertdialog");
    // Without the text of the version the server asks for, nothing can be accepted.
    expect(dialog.textContent).toContain(
      `Esta página não tem o texto da versão ${pending.version} dos termos de uso.`,
    );
    expect(
      (screen.getByRole("checkbox") as HTMLInputElement).disabled &&
        (screen.getByRole("button", { name: "Aceitar os termos" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(accept).not.toHaveBeenCalled();
  });

  it("na vigência, diz o que parou e, para os outros papéis, quem aceita", () => {
    render(
      <TermsOfUseNotice
        organizationId={organizationId}
        role="admin"
        pending={pending}
        now={pending.effectiveAt}
      />,
    );
    const notice = screen.getByRole("alert");
    expect(notice.textContent).toContain("valem desde 09/01/2027");
    expect(notice.textContent).toContain("a organização não cria operações novas");
    expect(notice.textContent).toContain("Só um proprietário da organização aceita os termos.");
    expect(screen.queryByRole("button", { name: "Ler e aceitar" })).toBeNull();
    expect(screen.getByRole("link", { name: "Ler os termos" }).getAttribute("href")).toBe(
      `/termos/uso/${pending.version}`,
    );
  });
  it("sem relógio dado, passa a pendentes quando a vigência chega, com a página aberta", () => {
    vi.useFakeTimers();
    vi.setSystemTime(pending.effectiveAt - 1_000);
    render(<TermsOfUseNotice organizationId={organizationId} role="admin" pending={pending} />);
    expect(screen.getByRole("status").textContent).toContain("passam a valer em 09/01/2027");
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.getByRole("alert").textContent).toContain("valem desde 09/01/2027");
  });

  it("o link dos termos volta à página em que está, também quando a tela segue montada", () => {
    const go = (pathname: string, searchStr: string) => {
      route.location = { pathname, searchStr };
      window.history.pushState(null, "", pathname + searchStr);
    };
    const link = () => <TermsOfUseLink version={pending.version}>Ler os termos</TermsOfUseLink>;
    const href = () => screen.getByRole("link", { name: "Ler os termos" }).getAttribute("href");
    go("/app/equipe", "");
    const view = render(link());
    expect(href()).toBe(`/termos/uso/${pending.version}?voltar=%2Fapp%2Fequipe`);
    go("/app/equipe/usage", "?aba=planos");
    view.rerender(link());
    expect(href()).toBe(
      `/termos/uso/${pending.version}?${new URLSearchParams({ voltar: "/app/equipe/usage?aba=planos" })}`,
    );
  });
});
