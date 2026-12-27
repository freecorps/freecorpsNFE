import { ConvexError } from "convex/values";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { api } from "../../../../platform/convex/_generated/api";
import { FakeConvex, render } from "../../test/render";
import type { Organization } from "../organizations/organizations";
import { STREAM_FROM_BYTES, TICKET_PAUSE_MS } from "./download-parts";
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

const list = (rows: unknown[]) => ({ page: rows, isDone: true, continueCursor: "" });
const lot = {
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
};

/** O lote pronto; `answer` responde a cada trecho pedido pelo ticket. */
async function report(answer: (sequence: number) => Response | Promise<Response>) {
  const convex = new FakeConvex();
  convex.answer(api.deployment.current, { environment: "sandbox" });
  convex.answer(api.exports.environments, ["sandbox"]);
  convex.answer(api.exports.list, list([lot]));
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
  convex.answer(api.exports.parts, list(parts.reverse()));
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
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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

  it("no limite de downloads por minuto, avisa, espera e termina sozinho (#1108)", async () => {
    const served: number[] = [];
    const { convex, saved } = await report((sequence) => {
      served.push(sequence);
      return new Response(text[sequence]);
    });
    const limited = new Set<unknown>(["t1", "t2"]);
    let grantLate = () => {};
    const late = new Promise<void>((resolve) => (grantLate = resolve));
    convex.handle(api.exportDownloads.ticket, async ({ partId }) => {
      if (limited.has(partId)) throw new ConvexError({ code: "RATE_LIMITED" });
      if (partId === "t2") await late;
      return { token: partId, expiresAt: 0 };
    });
    await using screen = await render(<Exports org={org} />, { convex });
    await screen.getByRole("button", { name: /Ver arquivos/ }).click();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await screen.getByRole("button", { name: reportButton }).click();
      const notice = screen.getByText(/O download continua sozinho em até um minuto/);
      await expect.element(notice).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Cancelar download" })).toBeVisible();
      expect(saved).toEqual([]);
      // One part gets its ticket after the other was refused again: the notice stays.
      limited.delete("t2");
      await vi.advanceTimersByTimeAsync(TICKET_PAUSE_MS);
      grantLate();
      await expect.poll(() => served).toEqual([0, 2]);
      // The screen had the time to drop the notice, if it were going to.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      // Looked at once: a retrying matcher advances the fake clock until the next refusal.
      expect(notice.query()).not.toBeNull();
      expect(saved).toEqual([]);
      limited.delete("t1");
      await vi.advanceTimersByTimeAsync(TICKET_PAUSE_MS);
      await expect.poll(() => saved.length).toBe(1);
      expect(await saved[0]!.text()).toBe(text.join(""));
      await expect.element(notice).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("arquivos em partes (#1363)", () => {
  it.each(["jsonl", "zip"])("%s: nome salvo, aviso e botão usam o mesmo número", async (format) => {
    // A segunda é grande: o navegador pergunta onde salvar, e a tela avisa o nome.
    const contents = [new Uint8Array(9), new Uint8Array(STREAM_FROM_BYTES)];
    const { convex, saved } = await report((sequence) => new Response(contents[sequence]));
    const parts = await Promise.all(
      contents.map(async (content, sequence) => ({
        id: `t${sequence}`,
        sequence,
        format,
        size: content.length,
        sha256: await hex(content),
      })),
    );
    if (format === "jsonl")
      convex.answer(api.exports.list, list([{ ...lot, selection: { kind: "organization" } }]));
    convex.answer(api.exports.parts, list(parts));
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    const file = { write: async () => {}, close: async () => {}, abort: async () => {} };
    vi.stubGlobal("showSaveFilePicker", async ({ suggestedName }: { suggestedName: string }) => {
      names.push(suggestedName);
      return { createWritable: async () => file };
    });
    await using _screen = await render(<Exports org={org} />, { convex });
    await page.getByRole("button", { name: /Ver arquivos/ }).click();
    // O SHA-256 fica à vista, com o rótulo, em cada parte.
    for (const { sha256 } of parts)
      await expect.element(page.getByText(`SHA-256 ${sha256}`)).toBeVisible();
    await page.getByRole("button", { name: /parte 1\b/i }).click();
    await expect.poll(() => saved.length).toBe(1);
    await page.getByRole("button", { name: /parte 2\b/i }).click();
    await expect
      .element(
        page.getByText(/^Arquivo .*-2(\.jsonl\.gz|-sandbox-sem-validade-fiscal\.zip) salvo\.$/),
      )
      .toBeVisible();
    expect(names).toEqual([
      expect.stringMatching(/-1(\.jsonl\.gz|-sandbox-sem-validade-fiscal\.zip)$/),
      expect.stringMatching(/-2(\.jsonl\.gz|-sandbox-sem-validade-fiscal\.zip)$/),
    ]);
  });
});

describe("nome dos arquivos da competência (#1514)", () => {
  it.each([
    [
      "sandbox",
      "nfse-2026-09-conferencia-sandbox-sem-validade-fiscal.csv",
      "nfse-2026-09-xml-sandbox-sem-validade-fiscal.zip",
    ],
    ["production", "nfse-2026-09-conferencia.csv", "nfse-2026-09-xml.zip"],
  ])("%s", async (environment, csv, zip) => {
    const { convex } = await report((sequence) => new Response(text[sequence]));
    convex.answer(api.exports.list, list([{ ...lot, environment }]));
    const parts = await Promise.all(
      ["csv", "zip"].map(async (format, sequence) => {
        const bytes = new TextEncoder().encode(text[sequence]);
        return {
          id: `t${sequence}`,
          sequence,
          format,
          size: bytes.length,
          sha256: await hex(bytes),
        };
      }),
    );
    convex.answer(api.exports.parts, list(parts));
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    await using screen = await render(<Exports org={org} />, { convex });
    await screen.getByRole("button", { name: /Ver arquivos/ }).click();
    await screen.getByRole("button", { name: reportButton }).click();
    await expect.poll(() => names).toEqual([csv]);
    await screen.getByRole("button", { name: "Baixar XMLs (.zip)" }).click();
    await expect.poll(() => names).toEqual([csv, zip]);
  });
});
