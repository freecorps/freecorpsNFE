// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { Certificates, certificateError, uploadErrors } from "./certificates";

const state = vi.hoisted(() => ({ upload: vi.fn(), revoke: vi.fn() }));
vi.mock("convex/react", () => ({
  useAction: () => (args: unknown) => state.upload(args),
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.revoke(getFunctionName(fn), args),
}));
type Props = Parameters<typeof Certificates>[0];
const org = { id: "org" } as unknown as Props["org"];
const company = {
  id: "c1",
  kind: "declared",
  capabilities: { manage: true },
} as unknown as Props["company"];
const page = (results: Array<Record<string, unknown>>) =>
  ({ results, status: "Exhausted", loadMore: vi.fn() }) as unknown as Props["certificates"];
const active = {
  id: "cert1",
  version: 1,
  state: "active",
  code: null,
  metadata: {
    cnpj: "00000000000191",
    notAfter: Date.UTC(2027, 0, 1),
    notBefore: 0,
    fingerprint: "ab",
    subject: "CN=x",
  },
};
const flushFrames = () => act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("desativar pede confirmação num diálogo, devolve o foco ao cancelar e revoga ao confirmar", async () => {
  state.revoke.mockResolvedValue(null);
  render(<Certificates org={org} company={company} certificates={page([active])} />);
  expect(screen.getByText("00.000.000/0001-91")).toBeTruthy();
  // A click focuses the button in the browser; jsdom does not.
  screen.getByRole("button", { name: "Desativar versão 1" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "Desativar versão 1" }));
  const dialog = screen.getByRole("alertdialog", { name: "Desativar a versão 1 do certificado?" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancelar" }));
  expect(dialog.textContent).toContain("fica sem certificado ativo");
  fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  await flushFrames();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Desativar versão 1" }));
  expect(state.revoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Desativar versão 1" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar desativação" }));
  });
  await flushFrames();
  expect(state.revoke).toHaveBeenCalledWith("certificates:revoke", {
    organizationId: "org",
    companyId: "c1",
    id: "cert1",
  });
});

it.each([
  [
    "CERTIFICATE_CHANGED",
    "Este envio mudou em outra sessão ou seu acesso foi alterado. Selecione o arquivo e envie de novo.",
  ],
])("o envio do A1 recusado com %s mostra a causa", (code, text) => {
  // The upload form reads the file through FormData, which jsdom leaves empty: the refusal is
  // checked on the message the form shows, the same one the deactivation below renders.
  expect(certificateError(new ConvexError({ code }))).toBe(text);
});

it("desativar sem resposta fala da conexão, não do acesso", async () => {
  state.revoke.mockRejectedValue(new Error("rede"));
  render(<Certificates org={org} company={company} certificates={page([active])} />);
  fireEvent.click(screen.getByRole("button", { name: "Desativar versão 1" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirmar desativação" }));
  });
  expect(screen.getByRole("alertdialog").textContent).toContain("Confira sua conexão");
});

it("o arquivo acima do limite sai em KB ou MB, sempre maior que o limite (#1199)", () => {
  const message = (size: number) => uploadErrors({ name: "a1.pfx", size } as File, "").pfx;
  expect(message(262_144)).toBeUndefined();
  expect(message(262_145)).toBe("O arquivo tem 257 KB; o limite é 256 KB.");
  expect(message(5_242_880)).toBe("O arquivo tem 5 MB; o limite é 256 KB.");
});

it("empresa arquivada não recebe certificado novo e ainda desativa o que tem (#1040)", () => {
  render(
    <Certificates
      org={org}
      company={{ ...company, archived: true }}
      certificates={page([active])}
    />,
  );
  expect(screen.getByText("Uma empresa arquivada não recebe certificado novo.")).toBeTruthy();
  expect(document.querySelector('input[type="file"]')).toBeNull();
  expect(screen.getByRole("button", { name: /^Desativar/ })).toBeTruthy();
});
