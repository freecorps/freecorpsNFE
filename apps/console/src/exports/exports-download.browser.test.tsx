import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import type { Organization } from "../organizations/organizations";
import { Exports } from "./exports";

// O download do relatório de conferência, em trechos, no Chromium (#1024): SHA-256 e Blob de
// verdade, e o foco de quem cancela.

const org = {
  id: "org",
  slug: "equipe",
  name: "Equipe Sintética",
  capabilities: { manageOrganization: true },
} as unknown as Organization;
const text = ["situacao;numero\r\n", "Autorizada;1\r\n", "Lote;completo\r\n"];
const hex = async (content: BufferSource) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", content)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** O lote pronto; `answer` responde a cada trecho pedido pelo ticket. */
async function report(answer: (sequence: number) => Response | Promise<Response>) {
  const convex = new FakeConvex();
  const page = (rows: unknown[]) => ({ page: rows, isDone: true, continueCursor: "" });
  convex.answer(api.deployment.current, { environment: "sandbox" });
  convex.answer(api.exports.environments, ["sandbox"]);
  convex.answer(
    api.exports.list,
    page([
      {
        id: "exp1",
        selection: { kind: "nfse-competence", companyId: "c1", competence: "2026-09" },
        environment: "sandbox",
        state: "succeeded",
        createdAt: Date.UTC(2026, 9, 1),
        expiresAt: Date.UTC(2099, 0, 1),
        parts: 3,
        bytes: 45,
        code: null,
        description: null,
      },
    ]),
  );
  const parts = await Promise.all(
    text.map(async (content, sequence) => {
      const bytes = new TextEncoder().encode(content);
      return {
        id: `t${sequence}`,
        sequence,
        format: "csv",
        size: bytes.length,
        sha256: await hex(bytes),
      };
    }),
  );
  convex.answer(api.exports.parts, page(parts.reverse()));
  convex.handle(api.exportDownloads.ticket, ({ partId }) => ({ token: partId, expiresAt: 0 }));
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
    answer(Number(new Headers(init.headers).get("X-Download-Token")!.slice(1))),
  );
  const saved: Blob[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    saved.push(blob as Blob);
    return "about:blank";
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  return { convex, saved };
}
afterEach(() => vi.restoreAllMocks());

const reportButton = /Baixar relatório de conferência/;

describe("relatório de conferência em trechos (#1024)", () => {
  it("junta os trechos conferidos na ordem do relatório", async () => {
    const { convex, saved } = await report((sequence) => new Response(text[sequence]));
    await using screen = await render(<Exports org={org} />, { convex });
    await screen.getByRole("button", { name: /Ver arquivos/ }).click();
    await screen.getByRole("button", { name: reportButton }).click();
    await expect.poll(() => saved.length).toBe(1);
    expect(await saved[0]!.text()).toBe(text.join(""));
  });

  it("um trecho com conteúdo diferente do SHA-256 não salva nada", async () => {
    const { convex, saved } = await report(
      (sequence) => new Response(sequence === 1 ? "Autorizada;2\r\n" : text[sequence]),
    );
    await using screen = await render(<Exports org={org} />, { convex });
    await screen.getByRole("button", { name: /Ver arquivos/ }).click();
    await screen.getByRole("button", { name: reportButton }).click();
    await expect.element(screen.getByText(/Download indisponível/)).toBeVisible();
    expect(saved).toEqual([]);
  });

  it("cancelar não salva nada, avisa e devolve o foco ao download, que pode recomeçar", async () => {
    let answering = false;
    const { convex, saved } = await report((sequence) =>
      answering || sequence === 0 ? new Response(text[sequence]) : new Promise(() => undefined),
    );
    await using screen = await render(<Exports org={org} />, { convex });
    await screen.getByRole("button", { name: /Ver arquivos/ }).click();
    const download = screen.getByRole("button", { name: reportButton });
    await download.click();
    await screen.getByRole("button", { name: "Cancelar download" }).click();
    await expect.element(screen.getByText("Download cancelado. Nada foi salvo.")).toBeVisible();
    await expect.element(download).toHaveFocus();
    expect(saved).toEqual([]);

    answering = true;
    await download.click();
    await expect.poll(() => saved.length).toBe(1);
    expect(await saved[0]!.text()).toBe(text.join(""));
  });
});
