// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  PRIVACY_POLICY_ARCHIVE,
  PRIVACY_POLICY_VERSION,
} from "../../../../platform/convex/lib/privacyPolicyArchive";
import {
  TERMS_OF_USE_ARCHIVE,
  TERMS_OF_USE_VERSION,
} from "../../../../platform/convex/lib/termsOfUseArchive";
import { archivedTextUrls } from "./archived-text";
import { legalPages } from "./legal-pages";
import { PrivacyPolicyVersion, TermsOfUseVersion, archivedPrivacyPolicy } from "./public-texts";
import { archivedTermsOfUse } from "./terms-of-use";
import { termsBlocks } from "./terms-text";

vi.mock("../session/auth-layout", () => ({
  AuthLayout: (props: { children: React.ReactNode }) => <main>{props.children}</main>,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: (props: { to: string; children: React.ReactNode }) => (
    <a href={props.to}>{props.children}</a>
  ),
}));

/** The repository root, from the root or from `apps/console` (its `test` script). */
function repository(dir = process.cwd()): string {
  if (existsSync(join(dir, "docs/termos/arquivo"))) return dir;
  if (dirname(dir) === dir) throw new Error("docs/termos/arquivo não encontrado");
  return repository(dirname(dir));
}
const bytesOf = (version: string) =>
  readFileSync(join(repository(), "docs/termos/arquivo", `${version}.md`));

const read = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
/** The archived file, as /assets/ serves it. */
const archived = (url: string) => {
  const version = Object.keys(archivedTextUrls).find((name) => archivedTextUrls[name] === url)!;
  return Promise.resolve(new Response(new Uint8Array(bytesOf(version))));
};
const pageOf = (version: string) =>
  version.startsWith("termos") ? (
    <TermsOfUseVersion version={version} />
  ) : (
    <PrivacyPolicyVersion version={version} />
  );
const page = (version: string) => render(pageOf(version));
/**
 * Nothing took the focus. What `waitFor` sees may be on the page before its effects run, and the
 * focus would move in one of them: drawing the same page again makes React run them first.
 */
function expectFocusUntouched(view: ReturnType<typeof page>, version: string) {
  view.rerender(pageOf(version));
  expect(document.activeElement).toBe(document.body);
}
const retry = () => screen.getByRole<HTMLButtonElement>("button", { name: /Tentar de novo/ });
const FAILED = /Não foi possível carregar o texto desta versão/;
const OLD = "termos-de-uso-2026-11-01";

const webDigest = crypto.subtle.digest.bind(crypto.subtle);
/**
 * The same SHA-256, without WebCrypto's thread pool: on a busy machine it answers after the 1 s that
 * `waitFor` allows. The loading test below uses the real one, and waits for its answer.
 */
const digest: SubtleCrypto["digest"] = async (algorithm, data) => {
  expect(algorithm).toBe("SHA-256");
  const bytes = new Uint8Array(data as ArrayBuffer);
  return new Uint8Array(createHash("sha256").update(bytes).digest()).buffer;
};

beforeEach(() => {
  read.mockReset();
  read.mockImplementation(archived);
  vi.stubGlobal("fetch", read);
  vi.spyOn(crypto.subtle, "digest").mockImplementation(digest);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("o que fica no código e o que se busca", () => {
  it("só os termos aceitos hoje e as políticas em vigor ou anunciadas na última publicação ficam no código", () => {
    expect(Object.keys(archivedTermsOfUse)).toEqual([TERMS_OF_USE_VERSION]);
    // No clock: as of the day the newest policy was published, so a build is the same any day.
    const published = PRIVACY_POLICY_ARCHIVE[PRIVACY_POLICY_VERSION]!.since;
    const byEffective = Object.entries(PRIVACY_POLICY_ARCHIVE).sort(([, a], [, b]) =>
      a.effective.localeCompare(b.effective),
    );
    const inForce = byEffective.findLastIndex(([, entry]) => entry.effective <= published);
    expect(Object.keys(archivedPrivacyPolicy).sort()).toEqual(
      byEffective
        .slice(inForce)
        .map(([version]) => version)
        .sort(),
    );
  });

  it("toda versão do registro abre, do código ou de um arquivo só dela", () => {
    const inCode = { ...archivedTermsOfUse, ...archivedPrivacyPolicy };
    expect([...Object.keys(inCode), ...Object.keys(archivedTextUrls)].sort()).toEqual(
      [...Object.keys(TERMS_OF_USE_ARCHIVE), ...Object.keys(PRIVACY_POLICY_ARCHIVE)].sort(),
    );
    for (const [version, url] of Object.entries(archivedTextUrls)) expect(url).toContain(version);
  });

  it.each(legalPages().map((entry) => [entry.path, entry.version] as const))(
    "%s mostra o texto inteiro do arquivo",
    async (_, version) => {
      const { container } = page(version);
      const shown = () => container.querySelector(".capture-terms")?.textContent ?? "";
      await waitFor(() => expect(shown()).not.toBe(""));
      const text = termsBlocks(bytesOf(version).toString("utf8"))
        .map((block) => (block.kind === "list" ? block.items.join("") : block.text))
        .join("");
      expect(shown()).toBe(text);
      expect(read).toHaveBeenCalledTimes(version in archivedTextUrls ? 1 : 0);
    },
  );

  it.each([
    ["2027-01-08", "politica-de-privacidade-2026-12-09", "politica-de-privacidade-2026-11-09"],
    ["2027-01-10", "politica-de-privacidade-2026-12-11", "politica-de-privacidade-2026-12-09"],
    ["2027-01-12", "politica-de-privacidade-2026-12-13", "politica-de-privacidade-2026-12-11"],
  ])("na virada de %s, a que entra e a que sai abrem sem busca", (day, enters, leaves) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const midnight = Date.parse(`${day}T00:00:00-03:00`);
    const situation = (version: string, now: number) => {
      vi.setSystemTime(now);
      const { container } = page(version);
      expect(container.querySelector(".capture-terms h2"), version).not.toBeNull();
      const label = container.querySelector("dd")!.textContent;
      cleanup();
      return label;
    };
    expect(situation(leaves, midnight - 1)).toMatch(/^Em vigor desde/);
    expect(situation(enters, midnight - 1)).toMatch(/^Vale/);
    expect(situation(leaves, midnight)).toMatch(/^Substituída em/);
    expect(situation(enters, midnight)).toMatch(/^Em vigor desde/);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("carregamento e erro", () => {
  it("mostra a identificação e as versões enquanto o texto carrega", async () => {
    let answer: (response: Response) => void = () => {};
    read.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    let digested: (hash: Promise<ArrayBuffer>) => void = () => {};
    const hash = new Promise<ArrayBuffer>((resolve) => (digested = resolve));
    vi.spyOn(crypto.subtle, "digest").mockImplementation((algorithm, data) => {
      digested(webDigest(algorithm, data));
      return hash;
    });
    const view = page(OLD);
    expect(screen.getByText("Carregando o texto desta versão…").closest("[role=status]")).not.toBe(
      null,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Termos de uso" })).toBeTruthy();
    expect(screen.getByText(TERMS_OF_USE_ARCHIVE[OLD]!.sha256)).toBeTruthy();
    answer(await archived(archivedTextUrls[OLD]!));
    await hash;
    await waitFor(() => expect(screen.getByText("Texto carregado.")).toBeTruthy());
    expect(screen.queryByText("Carregando o texto desta versão…")).toBeNull();
    // The person did not ask for this reading: nothing takes the focus.
    expectFocusUntouched(view, OLD);
  });

  it.each<[string, () => Promise<Response>]>([
    ["sem rede", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["arquivo ausente", async () => new Response("Arquivo não encontrado.\n", { status: 404 })],
    [
      "o HTML do painel com 200",
      async () => new Response("<!doctype html><title>Painel</title><p>Painel intruso</p>"),
    ],
    ["arquivo cortado", async () => new Response(new Uint8Array(bytesOf(OLD).subarray(0, 5000)))],
    [
      "o texto de outra versão",
      async () => new Response(new Uint8Array(bytesOf("termos-de-uso-2026-11-02"))),
    ],
  ])("%s é erro, e nada do que veio aparece", async (_, answer) => {
    read.mockImplementation(answer);
    const { container } = page(OLD);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(FAILED));
    expect(container.querySelector(".capture-terms")).toBeNull();
    expect(container.textContent).not.toMatch(/intruso|Arquivo não encontrado/);
    expect(retry()).toBeTruthy();
  });

  it("tentar de novo busca além da cópia do navegador, anuncia outra falha e leva o foco ao texto", async () => {
    read.mockRejectedValue(new TypeError("Failed to fetch"));
    const view = page(OLD);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    const first = screen.getByRole("alert");
    expectFocusUntouched(view, OLD);
    retry().focus();
    fireEvent.click(retry());
    await waitFor(() => expect(screen.getByRole("alert")).not.toBe(first));
    // The focus after this failure is in `archived-text.browser.test.tsx`: jsdom leaves it on a
    // disabled button, so here it would never be lost.
    expect(read.mock.calls.map(([, init]) => init.cache)).toEqual(["default", "reload"]);
    read.mockImplementation(archived);
    fireEvent.click(retry());
    await waitFor(() => expect(screen.getByText("Texto carregado.")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
    // The body holds the text too: the focus has to be on the text's own region. An effect
    // moves it after the text is on the page, and `waitFor` may answer between the two.
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement!.querySelector(".capture-terms")).not.toBeNull();
    });
  });

  it("uma busca que não termina vira erro pelo limite de tempo", async () => {
    const limit = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    read.mockImplementation(
      (_, init) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener("abort", () => reject(new Error("timeout"))),
        ),
    );
    page(OLD);
    expect(screen.queryByRole("alert")).toBeNull();
    limit.abort();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(FAILED));
    expect(retry()).toBeTruthy();
  });

  it("uma versão que não existe não busca nada", () => {
    for (const version of ["termos-de-uso-2099-01-01", "politica-2099", "toString"]) {
      page(version);
      expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/não encontrada$/);
      cleanup();
    }
    expect(read).not.toHaveBeenCalled();
  });
});
