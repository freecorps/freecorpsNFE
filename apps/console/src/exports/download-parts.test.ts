// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { PARTS_AT_ONCE, STREAM_FROM_BYTES, downloadParts } from "./download-parts";

/** Partes de um arquivo grande: o tamanho declarado passa do limite, os bytes são só o número. */
const parts = Array.from({ length: 12 }, (_, index) => ({ index, size: STREAM_FROM_BYTES / 8 }));
type Part = (typeof parts)[number];
const bytesOf = (part: Part) => new Uint8Array([part.index]).buffer;

/** O arquivo escolhido no seletor: só `close` troca o conteúdo, como no Chromium. */
function chosenFile(previous: number[] = []) {
  const file = {
    content: previous as number[] | null,
    writing: [] as number[],
    write: vi.fn(async (bytes: ArrayBuffer) => {
      file.writing.push(...new Uint8Array(bytes));
    }),
  };
  const picker = vi.fn(async () => ({
    createWritable: async () => ({
      write: file.write,
      close: async () => {
        file.content = file.writing;
      },
      abort: async () => {
        file.writing = [];
      },
    }),
    getFile: async () => ({ size: file.content?.length ?? 0 }),
    remove: async () => {
      file.content = null;
    },
  }));
  vi.stubGlobal("showSaveFilePicker", picker);
  return { file, picker };
}
function savedBlobs() {
  const create = vi.fn<(blob: Blob) => string>(() => "blob:teste");
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  return create;
}
const start = (
  load: (part: Part, signal: AbortSignal) => Promise<ArrayBuffer>,
  options: { parts?: Part[]; controller?: AbortController } = {},
) =>
  downloadParts({
    parts: options.parts ?? parts,
    load,
    controller: options.controller ?? new AbortController(),
    type: "text/csv",
    name: "relatorio.csv",
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("arquivo grande com seletor", () => {
  it("escreve em ordem com poucas partes na memória, e só aparece inteiro", async () => {
    const { file } = chosenFile();
    let held = 0,
      most = 0;
    file.write.mockImplementation(async (bytes) => {
      expect(file.content).toEqual([]);
      file.writing.push(...new Uint8Array(bytes));
      held--;
    });
    // As partes de cada leva respondem na ordem inversa do pedido.
    const pending: Array<() => void> = [];
    const place = await start(
      (part) =>
        new Promise((resolve) => {
          most = Math.max(most, ++held);
          pending.push(() => resolve(bytesOf(part)));
          queueMicrotask(() =>
            pending
              .splice(0)
              .reverse()
              .forEach((answer) => answer()),
          );
        }),
    );
    expect(place).toBe("disk");
    expect(file.content).toEqual(parts.map((part) => part.index));
    expect(most).toBe(PARTS_AT_ONCE);
  });

  it("uma parte que falha apaga o arquivo novo e aborta as outras", async () => {
    const { file } = chosenFile();
    const signals: AbortSignal[] = [];
    const corrupted = new Error("hash");
    await expect(
      start(async (part, signal) => {
        signals.push(signal);
        if (part.index === 3) throw corrupted;
        return bytesOf(part);
      }),
    ).rejects.toBe(corrupted);
    expect(file.write).toHaveBeenCalled();
    expect(file.content).toBeNull();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(signals.length).toBeLessThan(parts.length);
  });

  it("cancelar solta o que baixou, mesmo sem resposta, e mantém o arquivo que já existia", async () => {
    const { file } = chosenFile([7, 7]);
    const controller = new AbortController();
    const running = start(
      (part) => (part.index < 2 ? Promise.resolve(bytesOf(part)) : new Promise(() => undefined)),
      { controller },
    );
    await vi.waitFor(() => expect(file.writing).toEqual([0, 1]));
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    expect(file.content).toEqual([7, 7]);
    expect(file.writing).toEqual([]);
  });

  it("fechar o seletor não baixa nada", async () => {
    const { picker } = chosenFile();
    picker.mockRejectedValue(new DOMException("fechou", "AbortError"));
    const load = vi.fn(async (part: Part) => bytesOf(part));
    await expect(start(load)).rejects.toMatchObject({ name: "AbortError" });
    expect(load).not.toHaveBeenCalled();
  });
});

describe("em memória", () => {
  it("seletor recusado pelo navegador cai na memória e salva o arquivo inteiro", async () => {
    vi.stubGlobal("showSaveFilePicker", async () => {
      throw new DOMException("Must be handling a user gesture", "SecurityError");
    });
    const create = savedBlobs();
    await expect(start(async (part) => bytesOf(part))).resolves.toBe("downloads");
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]![0].size).toBe(parts.length);
  });

  it("sem seletor, junta as partes em ordem e salva uma vez", async () => {
    const saved = savedBlobs();
    expect(await start(async (part) => bytesOf(part))).toBe("downloads");
    expect(saved).toHaveBeenCalledTimes(1);
    expect(saved.mock.calls[0]![0]).toMatchObject({ size: parts.length, type: "text/csv" });
  });

  it("arquivo pequeno não abre o seletor", async () => {
    const { picker } = chosenFile();
    const saved = savedBlobs();
    await start(async (part) => bytesOf(part), { parts: parts.slice(0, 2) });
    expect(picker).not.toHaveBeenCalled();
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it("falha ou cancelamento no meio não salva nada", async () => {
    const saved = savedBlobs();
    await expect(
      start(async (part) => {
        if (part.index === 11) throw new Error("hash");
        return bytesOf(part);
      }),
    ).rejects.toThrow("hash");
    const controller = new AbortController();
    const running = start(() => new Promise(() => undefined), { controller });
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    expect(saved).not.toHaveBeenCalled();
  });
});
