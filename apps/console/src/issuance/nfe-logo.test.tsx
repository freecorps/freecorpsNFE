// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { NfeLogoCard, type NfeScope } from "./nfe-profile";

/** The DANFE logo card (#1129). Queries and mutations are replaced; the server decides. */
type Fn = Parameters<typeof getFunctionName>[0];
const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  mutate: vi.fn(),
}));
vi.mock("../lib/convex-query", () => ({
  useQuery: (fn: Fn) => state.queries[getFunctionName(fn)],
}));
vi.mock("convex/react", () => ({
  useMutation: (fn: Fn) => (args: unknown) => state.mutate(getFunctionName(fn), args),
  useAction: (fn: Fn) => (args: unknown) => state.mutate(getFunctionName(fn), args),
}));

const scope = { organizationId: "org", companyId: "company" } as unknown as NfeScope;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const logo = {
  bytes: PNG.buffer,
  sha256: "a".repeat(64),
  format: "png",
  width: 120,
  height: 40,
  size: 9_805,
  updatedAt: Date.UTC(2026, 11, 20, 15),
};

beforeEach(() => {
  state.queries = {
    "nfeIssuanceConsole:profile": { version: 1 },
    "nfeIssuanceConsole:logo": null,
  };
  state.mutate.mockReset();
});
afterEach(cleanup);

async function choose(file: File) {
  const input = document.getElementById("nfe-logo-file") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
  await act(async () => {
    fireEvent.submit(input.form!);
  });
}

it("envia a logo como bytes e recusa no formulário a que passa de 128 KB", async () => {
  state.mutate.mockResolvedValue({ changed: true });
  render(<NfeLogoCard scope={scope} manage demonstration={false} />);
  expect(screen.getByText(/Sem logomarca/)).toBeTruthy();
  await choose(new File([new Uint8Array(128 * 1024 + 1)], "grande.png", { type: "image/png" }));
  expect(screen.getByRole("alert").textContent).toContain("passa de 128 KB");
  expect(state.mutate).not.toHaveBeenCalled();
  await choose(new File([PNG], "logo.png", { type: "image/png" }));
  expect(state.mutate).toHaveBeenCalledWith("nfeLogoWorker:setLogo", {
    ...scope,
    bytes: expect.any(ArrayBuffer),
  });
  expect(screen.getByRole("status").textContent).toContain("Logomarca salva");
});

it("mostra a recusa do servidor e a prévia da logo atual, que pode ser retirada", async () => {
  state.mutate.mockRejectedValueOnce(new ConvexError({ code: "NFE_LOGO_INVALID" }));
  state.queries["nfeIssuanceConsole:logo"] = logo;
  render(<NfeLogoCard scope={scope} manage demonstration={false} />);
  const preview = screen.getByAltText("Logomarca atual do DANFE") as HTMLImageElement;
  expect(preview.src.startsWith("data:image/png;base64,")).toBe(true);
  expect(screen.getByText(/120 × 40 pixels, 9,6 KB ·/)).toBeTruthy();
  await choose(new File([PNG], "logo.svg", { type: "image/svg+xml" }));
  expect(screen.getByRole("alert").textContent).toContain("PNG ou JPEG");
  state.mutate.mockRejectedValueOnce(new ConvexError({ code: "NFE_LOGO_INCOMPLETE" }));
  await choose(new File([PNG], "logo.jpg", { type: "image/jpeg" }));
  expect(screen.getByRole("alert").textContent).toContain("incompleto ou danificado");
  state.mutate.mockResolvedValueOnce({ changed: true });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Retirar logomarca" }));
  });
  expect(state.mutate).toHaveBeenLastCalledWith("nfeIssuanceConsole:removeLogo", scope);
  expect(screen.getByRole("status").textContent).toContain("Logomarca retirada");
});

it("quem não administra, empresa arquivada ou sem perfil só lê", () => {
  state.queries["nfeIssuanceConsole:logo"] = logo;
  const { rerender } = render(<NfeLogoCard scope={scope} manage={false} demonstration={false} />);
  expect(document.getElementById("nfe-logo-file")).toBeNull();
  expect(screen.getByText(/Somente proprietários e administradores/)).toBeTruthy();
  rerender(<NfeLogoCard scope={scope} manage demonstration={false} archived />);
  expect(screen.getByText(/empresa arquivada/)).toBeTruthy();
  state.queries["nfeIssuanceConsole:profile"] = null;
  rerender(<NfeLogoCard scope={scope} manage demonstration={false} />);
  expect(screen.getByText(/Salve o perfil NF-e/)).toBeTruthy();
  expect(document.getElementById("nfe-logo-file")).toBeNull();
});
