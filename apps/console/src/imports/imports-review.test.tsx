// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { ImportFlow } from "./imports";

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  mutate: vi.fn(),
  query: vi.fn(),
  subscriptions: vi.fn(),
  detail: undefined as { versionId: string; result: string } | null | undefined,
  batch: "old-batch" as string | undefined,
  selected: "ready" as "ready" | "loading" | "missing",
  history: [] as Array<Record<string, unknown>>,
  recent: [] as Array<Record<string, unknown>>,
  refused: { count: 0, more: false },
  operation: { state: "queued" },
  result: {
    id: "old-batch",
    createdAt: 1,
    files: [] as Array<Record<string, unknown>>,
    origin: { kind: "console", integration: null } as {
      kind: "console" | "integration";
      integration: string | null;
    },
    currentProcessor: "xml-import/3",
  },
}));
vi.mock("@tanstack/react-router", () => ({
  useSearch: () => ({ batch: state.batch }),
  useNavigate: () => state.navigate,
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("../documents/content", async () => {
  const { useQuery } = await import("convex/react");
  const { getFunctionName, makeFunctionReference } = await import("convex/server");
  // The B6 readers answer, in these tests, under the names of the queries they replaced.
  const names: Record<string, string> = {
    "documentContentNode:documentDetailRead": "documents:detail",
    "documentContentNode:documentItemsRead": "documents:items",
    "documentContentNode:documentVersionsRead": "documents:versions",
    "documentContentNode:importDetailRead": "imports:detail",
    "documentContentNode:importHistoryRead": "importHistory:get",
  };
  return {
    useContent: (_token: unknown, read: Parameters<typeof getFunctionName>[0], args: unknown) =>
      useQuery(makeFunctionReference<"query">(names[getFunctionName(read)]!), args as never),
  };
});
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: state.query }),
  useMutation: (fn: Parameters<typeof getFunctionName>[0]) => (args: unknown) =>
    state.mutate(getFunctionName(fn), args),
  useQuery: (fn: Parameters<typeof getFunctionName>[0], args: unknown) => {
    state.subscriptions(getFunctionName(fn), args);
    return args === "skip"
      ? undefined
      : getFunctionName(fn) === "imports:selected"
        ? state.selected === "loading"
          ? undefined
          : state.selected === "missing"
            ? null
            : state.result
        : getFunctionName(fn) === "imports:detail"
          ? state.detail
          : getFunctionName(fn) === "importHistory:get"
            ? state.history
            : getFunctionName(fn) === "operations:get"
              ? state.operation
              : getFunctionName(fn) === "imports:recent"
                ? state.recent
                : getFunctionName(fn) === "documents:unclassifiedCount"
                  ? state.refused
                  : getFunctionName(fn) === "documents:unclassified"
                    ? { page: [], nextCursor: null }
                    : [];
  },
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
}));
const scope = {
  organizationId: "org",
  companyId: "company",
  environment: "sandbox",
} as unknown as Parameters<typeof ImportFlow>[0]["scope"];
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  state.batch = "old-batch";
  state.selected = "ready";
  state.result.files = [];
  state.result.origin = { kind: "console", integration: null };
  state.history = [];
  state.recent = [];
  state.refused = { count: 0, more: false };
  state.detail = undefined;
  state.operation = { state: "queued" };
});

it("blocks submission and file selection until new-import navigation commits", async () => {
  // Uploaded: resumable without choosing XMLs, so only the navigation holds the button.
  state.result.files = [{ id: "file", name: "nota.xml", state: "uploaded" }];
  let finish!: () => void;
  state.navigate.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  fireEvent.click(screen.getByRole("button", { name: "Nova importação" }));
  expect(
    (screen.getByRole("button", { name: "Retomar esta importação" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(
    screen
      .getByLabelText("Arraste os XMLs aqui ou escolha os arquivos")
      .getAttribute("aria-disabled"),
  ).toBe("true");
  // The area says why too, without a second reading of the reason under the buttons (#526).
  const area = screen
    .getByLabelText("Arraste os XMLs aqui ou escolha os arquivos")
    .closest(".fiscal-dropzone")!;
  expect(area.lastElementChild!.textContent).toBe("Aguarde a troca de importação.");
  expect(area.lastElementChild!.getAttribute("aria-hidden")).toBe("true");
  expect(state.mutate).not.toHaveBeenCalled();
  await act(async () => finish());
});

it("does not turn a missing batch into a new import", () => {
  state.selected = "missing";
  render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  expect(screen.getByRole("alert").textContent).toContain(
    "não existe na empresa e no ambiente selecionados",
  );
  expect(
    (screen.getByRole("button", { name: "Importar arquivos" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(state.mutate).not.toHaveBeenCalled();
});

it("does not start an upload when its ticket arrives after leaving the page", async () => {
  const file = new File(["<xml/>"], "nota.xml", { type: "application/xml" });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => new TextEncoder().encode("<xml/>").buffer,
  });
  vi.stubGlobal("crypto", {
    randomUUID: () => "intent",
    subtle: { digest: async () => new Uint8Array(32).buffer },
  });
  state.result.files = [
    { id: "file", name: "nota.xml", state: "reserved", sha256: "00".repeat(32) },
  ];
  state.query.mockResolvedValue({ files: state.result.files });
  let finish!: (value: unknown) => void;
  state.mutate.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const view = render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Arraste os XMLs aqui ou escolha os arquivos"), {
      target: { files: [file] },
    }),
  );
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Retomar esta importação" })),
  );
  expect(state.mutate).toHaveBeenCalledWith("imports:upload", { fileId: "file" });
  view.unmount();
  await act(async () => finish({ url: "http://localhost/upload", token: "synthetic" }));
  expect(send).not.toHaveBeenCalled();
  send.mockRestore();
});

describe("seleção recusada (#1376)", () => {
  const xml = (name: string, read = async () => new ArrayBuffer(6), content = "<xml/>") => {
    const file = new File([content], name);
    Object.defineProperty(file, "arrayBuffer", { value: read });
    return file;
  };
  const input = () => screen.getByLabelText("Arraste os XMLs aqui ou escolha os arquivos");
  const choose = (...files: File[]) =>
    act(async () => fireEvent.change(input(), { target: { files } }));
  const chosen = () => screen.queryByRole("list", { name: "Arquivos escolhidos" })?.textContent;
  beforeEach(() => {
    state.batch = undefined;
    vi.stubGlobal("crypto", {
      randomUUID: () => "intent",
      subtle: { digest: async () => new Uint8Array(32).buffer },
    });
  });
  const big = xml("grande.xml");
  Object.defineProperty(big, "size", { value: 2 * 1024 * 1024 + 1 });

  it.each([
    [
      "arquivos inválidos",
      [xml("boa.xml"), xml("notas.zip"), xml("nota.pdf"), xml("vazia.xml", undefined, ""), big],
      [
        "notas.zip: ZIP não é aceito; extraia os XMLs e escolha-os.",
        "nota.pdf: não é um arquivo .xml.",
        "vazia.xml: está vazio.",
        "grande.xml: passa de 2 MB.",
      ],
    ],
    [
      "falha de leitura",
      [xml("boa.xml"), xml("sumiu.xml", () => Promise.reject(new DOMException("NotFoundError")))],
      ["sumiu.xml: o navegador não conseguiu ler; confira se ele ainda existe e está acessível."],
    ],
  ])("%s: nomeia cada um e não deixa a seleção anterior pronta", async (_, files, reasons) => {
    render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
    await choose(xml("antiga.xml"));
    expect(chosen()).toContain("antiga.xml");
    // A closed picker changes nothing.
    await choose();
    expect(chosen()).toContain("antiga.xml");
    await choose(...files);
    const alert = screen.getByRole("alert");
    expect([...alert.querySelectorAll("li")].map((item) => item.textContent)).toEqual(reasons);
    expect(chosen()).toBeUndefined();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Importar arquivos" }).disabled,
    ).toBe(true);
    // The next valid choice clears the refusal.
    await choose(xml("nova.xml"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(chosen()).toContain("nova.xml");
  });

  it("acima de 20 arquivos, diz quantos vieram e não deixa a seleção anterior pronta", async () => {
    render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
    await choose(xml("antiga.xml"));
    await choose(...Array.from({ length: 21 }, (_, index) => xml(`${index}.xml`)));
    expect(screen.getByRole("alert").textContent).toContain("Você escolheu 21 arquivos");
    expect(chosen()).toBeUndefined();
  });
});

it("an interrupted batch mounted again (a reconnect) waits for the person to resume, sending nothing alone (#31)", async () => {
  state.result.files = [
    { id: "sent", name: "enviada.xml", state: "uploaded" },
    { id: "reserved", name: "reservada.xml", state: "reserved" },
  ];
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  // A disconnect unmounts the page in the middle of the batch; the reconnect mounts it again.
  render(<ImportFlow scope={scope} writable organizationSlug="organization" />).unmount();
  render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  await act(async () => {});
  expect(screen.getByRole("button", { name: "Retomar esta importação" })).toBeTruthy();
  expect(state.mutate).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("never reads a paused, refused or unsent batch as concluded (#507)", () => {
  const batch = (id: string, files: Array<{ state: string; code: string | null }>) => ({
    id,
    createdAt: Date.UTC(2026, 9, 9, 13),
    origin: { kind: "console", integration: null },
    files,
  });
  state.recent = [
    batch("refused", [{ state: "succeeded", code: "XML_SCHEMA_UNSUPPORTED" }]),
    batch("paused", [{ state: "paused", code: "ACCESS_REVOKED" }]),
    batch("paused-mixed", [
      { state: "paused", code: null },
      { state: "succeeded", code: "DUPLICATE" },
    ]),
    batch("unsent", [{ state: "expired", code: null }]),
    batch("failed", [
      { state: "failed", code: "ORIGINAL_UNAVAILABLE" },
      { state: "succeeded", code: "COMPANY_MISMATCH" },
      { state: "succeeded", code: "XML_MALFORMED" },
    ]),
    batch("refused-running", [
      { state: "succeeded", code: "XML_SCHEMA_UNSUPPORTED" },
      { state: "running", code: null },
    ]),
  ];
  render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  const rows = [
    ...screen.getByRole("region", { name: "Importações recentes" }).querySelectorAll("li"),
  ].map((row) => row.textContent);
  expect(rows[0]).toMatch(/1 arquivo · 1 recusado.*Falhou/);
  expect(rows[1]).toMatch(/1 arquivo · 1 pausado.*Pausada/);
  expect(rows[2]).toMatch(/2 arquivos · 1 importado · 1 pausado.*Parcial/);
  expect(rows[3]).toMatch(/1 arquivo · 1 não enviado.*Envio não concluído/);
  // The Início lists this batch now; the screen agrees instead of saying only "Em andamento".
  // Refused and failed counted apart, each matching its file badge.
  expect(rows[4]).toMatch(/3 arquivos · 2 recusados · 1 com falha.*Falhou/);
  expect(rows[5]).toMatch(/2 arquivos · 1 recusado · 1 em andamento.*Requer atenção/);
  expect(rows.join(" ")).not.toMatch(/Concluída/);
});

it("diz a espera só no botão clicado e não repete o pedido no clique duplo (#1361)", async () => {
  const succeeded = { state: "succeeded", code: "IMPORTED", processorVersion: "xml-import/3" };
  state.result.files = [
    {
      id: "paused",
      name: "pausado.xml",
      state: "paused",
      code: null,
      operationId: "op",
      resumable: true,
    },
    { id: "done", name: "pronto.xml", ...succeeded },
    { id: "other", name: "outro.xml", ...succeeded },
  ];
  const answers: Array<(value: unknown) => void> = [];
  state.mutate.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  const twice = (name: string) => {
    const button = screen.getByRole<HTMLButtonElement>("button", { name });
    fireEvent.click(button);
    fireEvent.click(button);
    return button;
  };
  const retry = twice("Retomar processamento de pausado.xml");
  expect(retry.textContent).toBe("Retomando… pausado.xml");
  const again = twice("Reprocessar pronto.xml");
  expect(again.textContent).toBe("Pedindo… pronto.xml");
  // The other file waits for nothing: its button keeps the action and stays available.
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Reprocessar outro.xml" }).disabled,
  ).toBe(false);
  expect(state.mutate.mock.calls.map(([name]) => name)).toEqual([
    "operations:control",
    "importProcessing:reprocess",
  ]);
  await act(async () => {
    for (const answer of answers) answer({ operationId: "new-operation" });
  });
  expect(retry.textContent).toBe("Retomar processamento de pausado.xml");
  expect(again.textContent).toBe("Reprocessar pronto.xml");
});

describe("arquivo pausado (#1519)", () => {
  const paused = (code: string, resumable: boolean) => ({
    id: "file",
    name: "nota.xml",
    state: "paused",
    code,
    operationId: "op",
    generation: 7,
    processorVersion: null,
    resumable,
  });
  const show = (props: { writable: boolean; archived?: boolean }) =>
    render(<ImportFlow scope={scope} organizationSlug="organization" {...props} />);
  const actions = () =>
    screen
      .queryAllByRole("button", { name: /^(Retomar processamento|Reprocessar)/ })
      .map((button) => button.textContent);

  it.each([
    ["PAUSED_BY_USER", true, "Pausada por uma pessoa", "Retomar processamento de nota.xml"],
    ["ATTEMPTS_EXHAUSTED", false, "Pausada: tentativas esgotadas", "Reprocessar nota.xml"],
    ["RECOVERY_BUDGET_EXHAUSTED", false, "Pausada: recuperações esgotadas", "Reprocessar nota.xml"],
    [
      "ACCESS_REVOKED",
      false,
      "O acesso à empresa mudou durante o processamento",
      "Reprocessar nota.xml",
    ],
  ])("%s mostra a frase e só a ação que o servidor aceita", (code, resumable, text, action) => {
    state.result.files = [paused(code, resumable)];
    show({ writable: true });
    expect(screen.getByText(text)).toBeTruthy();
    expect(actions()).toEqual([action]);
  });

  it("não oferece ação a quem só lê nem no lote de uma integração", () => {
    state.result.files = [paused("ATTEMPTS_EXHAUSTED", false)];
    show({ writable: false });
    expect(screen.getByText("Pausada: tentativas esgotadas")).toBeTruthy();
    expect(actions()).toEqual([]);
    cleanup();
    state.result.origin = { kind: "integration", integration: "ERP" };
    show({ writable: true });
    expect(actions()).toEqual([]);
  });

  it("na empresa arquivada, diz que reativar é o caminho para reprocessar", () => {
    state.result.files = [paused("ATTEMPTS_EXHAUSTED", false)];
    show({ writable: true, archived: true });
    expect(actions()).toEqual([]);
    expect(screen.getByText(/Reative a empresa para reprocessar o arquivo/)).toBeTruthy();
  });

  it("repete a mesma chave após a falha e usa outra só quando o reprocesso também parou", async () => {
    state.result.files = [paused("ATTEMPTS_EXHAUSTED", false)];
    state.mutate.mockRejectedValueOnce(new Error("conexão perdida"));
    state.mutate.mockResolvedValue({ operationId: "second", reused: false });
    show({ writable: true });
    const press = () =>
      act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Reprocessar nota.xml" }));
      });
    await press();
    await press();
    // The requested operation is on its way: another press asks for nothing.
    await press();
    expect(state.mutate).toHaveBeenCalledTimes(2);
    state.operation = { state: "paused" };
    cleanup();
    show({ writable: true });
    await press();
    state.mutate.mockRejectedValueOnce(new Error("conexão perdida"));
    await press();
    await press();
    const keys = state.mutate.mock.calls.map(([, args]) => (args as { key: string }).key);
    expect(keys[1]).toBe(keys[0]);
    expect(keys).toHaveLength(5);
    expect(keys[3]).not.toBe(keys[2]);
    expect(keys[4]).toBe(keys[3]);
  });
});

it.each([
  [1, /^1 NFS-e registrada\. /, "Mostrar mais 1 importado"],
  [2, /^2 NFS-e registradas\. /, "Mostrar mais 2 importados"],
])("conta %i no singular e no plural (#1361)", (count, notes, more) => {
  state.result.files = Array.from({ length: 5 + count }, (_, index) => ({
    id: `file-${index}`,
    name: `nota-${index}.xml`,
    state: "succeeded",
    code: "IMPORTED",
    documents: index
      ? []
      : Array.from({ length: count }, (_, note) => ({
          versionId: `version-${note}`,
          documentId: `document-${note}`,
          number: String(note + 1),
          code: "IMPORTED",
        })),
  }));
  render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  expect(screen.getByText(notes)).toBeTruthy();
  expect(screen.getByRole("button", { name: more })).toBeTruthy();
});

it.each([
  [{ count: 1, more: false }, "1 arquivo recebido sem"],
  [{ count: 1, more: true }, "1+ arquivos recebidos sem"],
  [{ count: 3, more: false }, "3 arquivos recebidos sem"],
])("conta os arquivos recusados com a concordância certa (#1361)", (refused, text) => {
  state.refused = refused;
  const org = { slug: "equipe", capabilities: { manageOrganization: false } };
  render(<ImportFlow scope={scope} writable organizationSlug="equipe" org={org} />);
  expect(
    screen.getByText(new RegExp(`^${text.replace("+", "\\+")} documento reconhecido`)),
  ).toBeTruthy();
});

/** Network double: each request records the file it sends and finishes only when the test says. */
class FakeUpload {
  static sent: FakeUpload[] = [];
  upload: {
    onprogress: ((event: ProgressEvent) => void) | null;
    onload: (() => void) | null;
  } = { onprogress: null, onload: null };
  status = 0;
  responseText = "";
  aborted = false;
  body: File | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open() {}
  setRequestHeader() {}
  send(body: File) {
    this.body = body;
    FakeUpload.sent.push(this);
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  finish() {
    this.status = 200;
    this.onload?.();
  }
  /** The server's refusal, in the shape of the upload route's error body. */
  refuse(status: number, code: string) {
    this.status = status;
    this.responseText = JSON.stringify({ error: { code, message: "", retryable: false } });
    this.onload?.();
  }
  /** Every byte handed to the network: from now on only the server's answer is awaited. */
  handOver() {
    this.upload.onprogress?.({ lengthComputable: true, loaded: 6, total: 6 } as ProgressEvent);
    this.upload.onload?.();
  }
}
type Held = {
  settled?: boolean;
  name: string;
  fileId: string;
  resolve: (v?: unknown) => void;
  reject: (e: unknown) => void;
};
/** Two reserved files of the same batch, selected again, with every server call held by the test. */
async function twoFileBatch() {
  FakeUpload.sent = [];
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  vi.stubGlobal("crypto", {
    randomUUID: () => "intent",
    subtle: { digest: async () => new Uint8Array(32).buffer },
  });
  const local = ["a.xml", "b.xml"].map((name) => {
    const file = new File(["<xml/>"], name, { type: "application/xml" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => new ArrayBuffer(6) });
    return file;
  });
  const remote = (name: string, fileState: string) => ({
    id: name,
    name,
    state: fileState,
    sha256: "00".repeat(32),
  });
  state.result.files = [remote("a.xml", "reserved"), remote("b.xml", "reserved")];
  state.query.mockImplementation(async () => ({ files: state.result.files }));
  const held: Held[] = [];
  state.mutate.mockImplementation(
    (name: string, args: { fileId: string }) =>
      new Promise((resolve, reject) => held.push({ name, fileId: args.fileId, resolve, reject })),
  );
  const view = render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Arraste os XMLs aqui ou escolha os arquivos"), {
      target: { files: local },
    }),
  );
  const call = (name: string, fileId: string) => {
    // The oldest answer still pending: a file may be requested again by a later run.
    const found = held.find(
      (item) => item.name === name && item.fileId === fileId && !item.settled,
    );
    if (!found) throw new Error(`${name} ${fileId} was not requested`);
    found.settled = true;
    return found;
  };
  return {
    view,
    local,
    remote,
    call,
    calls: () => held.map(({ name, fileId }) => `${name} ${fileId}`),
    settle: (name: string, fileId: string, value?: unknown) =>
      act(async () => call(name, fileId).resolve(value)),
    refuse: (name: string, fileId: string, error: unknown) =>
      act(async () => call(name, fileId).reject(error)),
    sentFiles: () => FakeUpload.sent.map((request) => request.body?.name),
    click: (name: string) => act(async () => fireEvent.click(screen.getByRole("button", { name }))),
  };
}
const ticket = { url: "http://localhost/upload", token: "synthetic", expiresAt: 1 };

it("a lista dos arquivos escolhidos mostra o tamanho em bytes, KB ou MB (#1199)", async () => {
  state.batch = undefined;
  vi.stubGlobal("crypto", {
    randomUUID: () => "intent",
    subtle: { digest: async () => new Uint8Array(32).buffer },
  });
  render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Arraste os XMLs aqui ou escolha os arquivos"), {
      target: {
        files: [6, 9_805, 2 * 1024 * 1024].map((size) => xmlFile(`${size}.xml`, "x".repeat(size))),
      },
    }),
  );
  const list = screen.getByRole("list", { name: "Arquivos escolhidos" });
  expect([...list.children].map((item) => item.lastElementChild!.textContent)).toEqual([
    "6 bytes",
    "9,6 KB",
    "2 MB",
  ]);
});

it.each([false, true])(
  "envia dois XMLs por vez e confirma em ordem ou aborta ambos ao sair (sair = %s)",
  async (leave) => {
    state.batch = undefined;
    state.navigate.mockResolvedValue(undefined);
    vi.stubGlobal("XMLHttpRequest", FakeUpload);
    FakeUpload.sent = [];
    vi.stubGlobal("crypto", {
      randomUUID: () => "intent",
      subtle: { digest: async () => new Uint8Array(32).buffer },
    });
    const files = ["a.xml", "b.xml", "c.xml"].map((name) => xmlFile(name, "<xml/>"));
    const fileIds = files.map((file) => file.name);
    state.query.mockResolvedValue({
      files: fileIds.map((id) => ({ id, name: id, sha256: "00".repeat(32), state: "reserved" })),
    });
    state.mutate.mockImplementation(async (name: string) =>
      name === "imports:reserve" ? { importId: "new-batch", fileIds, reused: false } : ticket,
    );
    const view = render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
    await act(async () =>
      fireEvent.change(screen.getByLabelText("Arraste os XMLs aqui ou escolha os arquivos"), {
        target: { files },
      }),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Importar arquivos" })),
    );
    const confirms = () =>
      state.mutate.mock.calls
        .filter(([name]) => name === "imports:confirm")
        .map(([, args]) => args.fileId);
    expect(FakeUpload.sent.map((x) => x.body)).toEqual(files.slice(0, 2));
    if (leave) {
      view.unmount();
      expect(FakeUpload.sent.map((request) => request.aborted)).toEqual([true, true]);
      expect(confirms()).toEqual([]);
      return;
    }
    await act(async () => FakeUpload.sent[1]!.finish());
    expect(confirms()).toEqual([]);
    await act(async () => FakeUpload.sent[0]!.finish());
    expect(confirms()).toEqual(fileIds.slice(0, 2));
    expect(FakeUpload.sent[2]!.body).toBe(files[2]);
    await act(async () => FakeUpload.sent[2]!.finish());
    expect(confirms()).toEqual(fileIds);
  },
);

it("never starts the second file after cancelling during the first, even with a slow cancel", async () => {
  const batch = await twoFileBatch();
  await batch.click("Retomar esta importação");
  await batch.settle("imports:upload", "a.xml", ticket);
  expect(batch.sentFiles()).toEqual(["a.xml"]);
  await batch.click("Cancelar envios pendentes");
  // A's cancellation is still on its way to the server: nothing else may start meanwhile.
  expect(batch.calls()).toEqual(["imports:upload a.xml", "imports:cancel a.xml"]);
  // The run is over: nothing says it is still sending, and nothing new can start.
  expect(screen.queryByRole("button", { name: "Enviando…" })).toBeNull();
  expect(screen.getByRole("button", { name: "Cancelando…" })).toBeTruthy();
  // No row describes a resume that is not available while the cancel is pending.
  expect(screen.queryByText(/XML original selecionado/)).toBeNull();
  const resume = screen.getByRole("button", { name: "Retomar esta importação" });
  expect((resume as HTMLButtonElement).disabled).toBe(true);
  expect(document.getElementById(resume.getAttribute("aria-describedby")!)!.textContent).toBe(
    "Aguarde a resposta do cancelamento.",
  );
  expect(
    screen
      .getByLabelText("Arraste os XMLs aqui ou escolha os arquivos")
      .getAttribute("aria-disabled"),
  ).toBe("true");
  await batch.settle("imports:cancel", "a.xml");
  await batch.settle("imports:cancel", "b.xml");
  expect(batch.sentFiles()).toEqual(["a.xml"]);
  expect(batch.calls()).toEqual([
    "imports:upload a.xml",
    "imports:cancel a.xml",
    "imports:cancel b.xml",
  ]);
  expect(
    screen.getByText("2 envios cancelados; esses arquivos não serão processados."),
  ).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    (screen.getByRole("button", { name: "Nova importação" }) as HTMLButtonElement).disabled,
  ).toBe(false);
});

// The focus on the file input during the reading (#535) runs in the browser, where a disabled
// input really loses it (imports-review.browser.test.tsx).

/** An XML whose fake SHA-256 depends on its content: 32 bytes, each equal to its length. */
function xmlFile(name: string, content: string) {
  const file = new File([content], name, { type: "application/xml" });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => new TextEncoder().encode(content).buffer,
  });
  return file;
}
const contentHash = (content: string) =>
  new TextEncoder().encode(content).length.toString(16).padStart(2, "0").repeat(32);

it("asks again for the reserved XML after a reload and sends only the original, checked by name and hash", async () => {
  FakeUpload.sent = [];
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  vi.stubGlobal("crypto", {
    randomUUID: () => "intent",
    subtle: {
      digest: async (_: string, data: ArrayBuffer) =>
        new Uint8Array(32).fill(data.byteLength).buffer,
    },
  });
  const reserved = {
    id: "file",
    name: "nota.xml",
    state: "reserved",
    sha256: contentHash("<nfe/>"),
  };
  state.result.files = [reserved];
  state.query.mockResolvedValue({ files: [reserved] });
  state.mutate.mockResolvedValue(ticket);
  render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  const item = () => screen.getByText("nota.xml", { selector: "strong" }).closest("li")!;
  const resume = () =>
    screen.getByRole("button", { name: "Retomar esta importação" }) as HTMLButtonElement;
  const reason = () => document.getElementById(resume().getAttribute("aria-describedby")!);
  const choose = (file: File) =>
    act(async () =>
      fireEvent.change(screen.getByLabelText("Arraste os XMLs aqui ou escolha os arquivos"), {
        target: { files: [file] },
      }),
    );
  // Nothing local after the reload: the row and the button say which file to choose.
  expect(item().textContent).toMatch(/Selecione de novo o XML original nota\.xml/);
  expect(resume().disabled).toBe(true);
  expect(reason()!.textContent).toBe("Para retomar, selecione de novo o XML original de nota.xml.");
  // Same name, other content: not the reserved file, so still nothing to send.
  await choose(xmlFile("nota.xml", "<outra-nfe/>"));
  expect(item().textContent).toMatch(/nota\.xml escolhido tem conteúdo diferente do reservado/);
  expect(resume().disabled).toBe(true);
  // Same content, other name: not it either.
  await choose(xmlFile("outra.xml", "<nfe/>"));
  expect(resume().disabled).toBe(true);
  await act(async () => fireEvent.click(resume()));
  expect(state.mutate).not.toHaveBeenCalled();
  const original = xmlFile("nota.xml", "<nfe/>");
  await choose(original);
  expect(item().textContent).toMatch(/XML original selecionado/);
  expect(resume().disabled).toBe(false);
  expect(reason()).toBeNull();
  await act(async () => fireEvent.click(resume()));
  expect(state.mutate.mock.calls).toEqual([["imports:upload", { fileId: "file" }]]);
  expect(FakeUpload.sent.map((request) => request.body)).toEqual([original]);
});

it("confirms an uploaded file without uploading it again and names the file still missing", async () => {
  FakeUpload.sent = [];
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  state.result.files = [
    { id: "a", name: "a.xml", state: "uploaded", sha256: "00".repeat(32) },
    { id: "b", name: "b.xml", state: "reserved", sha256: "00".repeat(32) },
  ];
  state.query.mockImplementation(async () => ({ files: state.result.files }));
  state.mutate.mockResolvedValue({ operationId: "op", reused: false });
  render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  expect(screen.getByText("a.xml", { selector: "strong" }).closest("li")!.textContent).toMatch(
    /já recebeu este arquivo. “Retomar esta importação” confirma sem enviar de novo/,
  );
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Retomar esta importação" })),
  );
  expect(state.mutate.mock.calls).toEqual([["imports:confirm", { fileId: "a" }]]);
  expect(FakeUpload.sent).toHaveLength(0);
  expect(screen.getByRole("alert").textContent).toBe(
    "Falta o XML original de b.xml: selecione-o de novo para enviá-lo.",
  );
});

it("gives up on an upload silent for 30 seconds, asks the server and confirms what already arrived", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const batch = await twoFileBatch();
    await batch.click("Retomar esta importação");
    await batch.settle("imports:upload", "a.xml", ticket);
    const request = FakeUpload.sent[0]!;
    await act(async () => vi.advanceTimersByTime(20_000));
    await act(async () =>
      request.upload.onprogress?.({
        lengthComputable: true,
        loaded: 50,
        total: 100,
      } as ProgressEvent),
    );
    // Slow but moving: the wait counts from the last progress, not from the start.
    await act(async () => vi.advanceTimersByTime(29_999));
    expect(request.aborted).toBe(false);
    expect(screen.getByRole("button", { name: "Enviando…" })).toBeTruthy();
    expect(state.query).toHaveBeenCalledTimes(1);
    // The server stored A; only its answer is missing.
    state.result.files = [batch.remote("a.xml", "uploaded"), batch.remote("b.xml", "reserved")];
    await act(async () => vi.advanceTimersByTime(1));
    expect(request.aborted).toBe(true);
    expect(state.query).toHaveBeenCalledTimes(2);
    expect(batch.calls()).toEqual(["imports:upload a.xml", "imports:confirm a.xml"]);
    await batch.settle("imports:confirm", "a.xml", { operationId: "op-a", reused: false });
    await batch.settle("imports:upload", "b.xml", ticket);
    await act(async () => FakeUpload.sent[1]!.finish());
    await batch.settle("imports:confirm", "b.xml", { operationId: "op-b", reused: false });
    // A was sent once and confirmed; the sequence went on to B.
    expect(batch.sentFiles()).toEqual(["a.xml", "b.xml"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Enviando…" })).toBeNull();
    // B finished: no timer is left to abort it later.
    await act(async () => vi.advanceTimersByTime(10 * 60_000));
    expect(FakeUpload.sent[1]!.aborted).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

/** A, refused or failed, stays reserved; B is sent and confirmed; the batch shows that. */
async function afterFailingA(batch: Awaited<ReturnType<typeof twoFileBatch>>) {
  expect(batch.calls()).toEqual(["imports:upload a.xml", "imports:upload b.xml"]);
  await batch.settle("imports:upload", "b.xml", ticket);
  await act(async () => FakeUpload.sent.at(-1)!.finish());
  await batch.settle("imports:confirm", "b.xml", { operationId: "op-b", reused: false });
  state.result.files = [batch.remote("a.xml", "reserved"), batch.remote("b.xml", "queued")];
  batch.view.rerender(<ImportFlow scope={scope} writable organizationSlug="organization" />);
  const alert = screen.getByRole("alert").textContent!;
  expect(alert).not.toMatch(/Um ou mais arquivos não foram confirmados/);
  const resume = screen.getByRole("button", {
    name: "Retomar esta importação",
  }) as HTMLButtonElement;
  return {
    alert,
    row: screen.getByText("a.xml", { selector: "strong" }).closest("li")!.textContent!,
    resume,
    reason: document.getElementById(resume.getAttribute("aria-describedby") ?? "")?.textContent,
  };
}

it("asks for the file again when its upload is refused with INVALID_FILE", async () => {
  const batch = await twoFileBatch();
  // Chrome fails to read a file changed on disk after it was chosen.
  Object.defineProperty(batch.local[0]!, "slice", {
    value: () => ({
      arrayBuffer: () => Promise.reject(new DOMException("changed", "NotReadableError")),
    }),
  });
  await batch.click("Retomar esta importação");
  await batch.settle("imports:upload", "a.xml", ticket);
  await act(async () => FakeUpload.sent[0]!.refuse(400, "INVALID_FILE"));
  const after = await afterFailingA(batch);
  expect(after.alert).toMatch(/O conteúdo de a\.xml não confere mais .* Escolha-o de novo/);
  // The same bytes would be refused again: the chosen copy is dropped, so nothing resends them.
  expect(after.row).toMatch(/Selecione de novo o XML original a\.xml/);
  expect(after.resume.disabled).toBe(true);
  expect(after.reason).toBe("Para retomar, selecione de novo o XML original de a.xml.");
});

it("ignores the ticket answered after cancelling", async () => {
  const batch = await twoFileBatch();
  await batch.click("Retomar esta importação");
  await batch.click("Cancelar envios pendentes");
  await batch.settle("imports:cancel", "a.xml");
  await batch.settle("imports:upload", "a.xml", ticket);
  await batch.settle("imports:cancel", "b.xml");
  expect(batch.sentFiles()).toEqual([]);
  expect(batch.calls()).not.toContain("imports:upload b.xml");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("confirms instead when an expired ticket hides an upload that already landed", async () => {
  const batch = await twoFileBatch();
  await batch.click("Retomar esta importação");
  // An earlier attempt's late upload landed after this run read the batch.
  state.result.files = [batch.remote("a.xml", "uploaded"), batch.remote("b.xml", "reserved")];
  await batch.refuse("imports:upload", "a.xml", new ConvexError({ code: "UPLOAD_EXPIRED" }));
  expect(batch.calls()).toEqual(["imports:upload a.xml", "imports:confirm a.xml"]);
  expect(batch.sentFiles()).toEqual([]);
});

describe("importar o XML de exemplo (#510)", () => {
  // The public file itself, from the root or from `apps/console` (its `test` script): the
  // reservation must declare exactly its bytes.
  const file = "public/examples/nfe-demonstracao.xml";
  const example = readFileSync(existsSync(file) ? file : join("apps/console", file));
  const exampleHash = createHash("sha256").update(example).digest("hex");
  const button = () =>
    screen.queryByRole("button", { name: "Importar o XML de exemplo" }) as HTMLButtonElement | null;
  /** An answer to the example request: the real file unless a body is given. */
  const answer = (
    body: BlobPart = example,
    { ok = true, status = 200, headers = {} as Record<string, string> } = {},
  ) => ({ ok, status, headers: new Headers(headers), blob: async () => new Blob([body]) });
  const served = () => vi.fn(async () => answer());
  const reserves = () => state.mutate.mock.calls.filter(([name]) => name === "imports:reserve");
  beforeEach(() => {
    // A fresh import: no batch open in the URL.
    state.batch = undefined;
    state.navigate.mockResolvedValue(undefined);
    state.query.mockResolvedValue({ files: [] });
    state.mutate.mockImplementation(async (name: string) =>
      name === "imports:reserve" ? { importId: "new-batch", fileIds: [], reused: false } : null,
    );
  });

  it("reserva uma vez o arquivo público, com o SHA-256 dos seus bytes, mesmo com clique duplo", async () => {
    const fetch = served(),
      timeout = vi.spyOn(AbortSignal, "timeout");
    vi.stubGlobal("fetch", fetch);
    // WebCrypto hashes the file outside the microtask queue, for as long as the machine
    // takes: the wait is for the request that follows the hash, not for a deadline.
    const asked = new Promise<void>((resolve) =>
      state.query.mockImplementation(async () => {
        resolve();
        return { files: [] };
      }),
    );
    render(<ImportFlow scope={scope} writable demonstration organizationSlug="organization" />);
    await act(async () => {
      fireEvent.click(button()!);
      fireEvent.click(button()!);
      await asked;
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    // With a 15 s deadline: a hung request ends in the failure path, never as a spinner forever.
    expect(timeout).toHaveBeenCalledWith(15_000);
    expect(fetch).toHaveBeenCalledWith("/examples/nfe-demonstracao.xml", {
      signal: timeout.mock.results[0]!.value,
    });
    expect(reserves()).toEqual([
      [
        "imports:reserve",
        {
          ...scope,
          key: expect.any(String),
          files: [{ name: "nfe-demonstracao.xml", size: example.length, sha256: exampleHash }],
        },
      ],
    ]);
    // The same path as a chosen file: the batch opens and its outcome comes from the server.
    expect(state.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: { company: "company", batch: "new-batch" } }),
    );
    expect(state.query).toHaveBeenCalledWith(expect.anything(), {
      importId: "new-batch",
      expectedScope: scope,
      includeResults: false,
    });
    expect(screen.getByText("nfe-demonstracao.xml")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("perdida a resposta da reserva, cada conjunto de arquivos volta à sua intenção (A, B, A)", async () => {
    const keys = ["first", "second"];
    vi.stubGlobal("crypto", {
      randomUUID: () => keys.shift() ?? "later",
      subtle: {
        digest: async (_: string, data: ArrayBuffer) =>
          new Uint8Array(32).fill(data.byteLength).buffer,
      },
    });
    // The server may have stored the reservation; the answer never arrives.
    state.mutate.mockRejectedValue(new Error("Connection lost"));
    render(<ImportFlow scope={scope} writable organizationSlug="organization" />);
    const send = async (file: File, count: number) => {
      await act(async () =>
        fireEvent.change(screen.getByLabelText("Arraste os XMLs aqui ou escolha os arquivos"), {
          target: { files: [file] },
        }),
      );
      const submit = () =>
        screen.getByRole("button", { name: "Importar arquivos" }) as HTMLButtonElement;
      expect(submit().disabled).toBe(false);
      await act(async () => fireEvent.click(submit()));
      expect(reserves()).toHaveLength(count);
    };
    await send(xmlFile("a.xml", "<NFe>a</NFe>"), 1);
    await send(xmlFile("b.xml", "<NFe>bb</NFe>"), 2);
    await send(xmlFile("b.xml", "<NFe>bb</NFe>"), 3);
    await send(xmlFile("a.xml", "<NFe>a</NFe>"), 4);
    expect(reserves().map(([, args]) => (args as { key: string }).key)).toEqual([
      "first",
      "second",
      "second",
      "first",
    ]);
  });

  it.each([["um lote aberto na URL", "ready"]] as const)(
    "busca em andamento e %s: o exemplo não reserva nada",
    async (_, selected) => {
      let deliver!: (value: ReturnType<typeof answer>) => void;
      vi.stubGlobal(
        "fetch",
        vi.fn(() => new Promise((resolve) => (deliver = resolve))),
      );
      const webDigest = crypto.subtle.digest.bind(crypto.subtle);
      const digested = new Promise<void>((resolve) => {
        vi.spyOn(crypto.subtle, "digest").mockImplementation(async (algorithm, data) => {
          const hash = await webDigest(algorithm, data);
          resolve();
          return hash;
        });
      });
      const view = render(
        <ImportFlow scope={scope} writable demonstration organizationSlug="organization" />,
      );
      await act(async () => fireEvent.click(button()!));
      // While the file is on its way, the button says it is busy and only it shows the wait.
      expect(
        screen.getByRole("button", { name: "Carregando o exemplo…" }).getAttribute("aria-busy"),
      ).toBe("true");
      const send = screen.getByRole<HTMLButtonElement>("button", { name: "Importar arquivos" });
      expect(send.disabled).toBe(true);
      expect(send.getAttribute("aria-busy")).toBeNull();
      // Another batch opens (browser history, another tab's link) before the file arrives.
      state.batch = "old-batch";
      state.selected = selected;
      view.rerender(
        <ImportFlow scope={scope} writable demonstration organizationSlug="organization" />,
      );
      // The attempt ends only after the body is read and hashed, outside the microtask queue: wait
      // for the hash. Without the recheck it would reserve before ending, so this proves the refusal.
      await act(async () => {
        deliver(answer());
        await digested;
      });
      expect(button()!.getAttribute("aria-busy")).toBeNull();
      expect(reserves()).toEqual([]);
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );
});

it("empresa arquivada não recebe importação nova e mantém as anteriores (#1040)", () => {
  state.batch = undefined;
  render(<ImportFlow scope={scope} writable archived organizationSlug="organization" />);
  expect(screen.getByText(/Uma empresa arquivada não recebe importações novas/)).toBeTruthy();
  expect(screen.queryByLabelText("Arraste os XMLs aqui ou escolha os arquivos")).toBeNull();
  expect(screen.queryByRole("button", { name: /Importar|Nova importação/ })).toBeNull();
});
