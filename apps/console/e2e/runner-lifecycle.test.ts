import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const edge = vi.hoisted(() => ({
  run: vi.fn(),
  config: vi.fn(),
  reference: vi.fn(),
  git: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  launch: vi.fn(),
  newContext: vi.fn(),
  newPage: vi.fn(),
  browserClose: vi.fn(),
  contextClose: vi.fn(),
  goto: vi.fn(),
  screenshot: vi.fn(),
  pageUrl: vi.fn(),
  video: vi.fn(),
  fetch: vi.fn(),
  rpc: vi.fn(),
}));

// The callback is executed unchanged. Receipt/lock semantics belong to the real
// helper's subprocess tests; here we observe what each real consumer hands it.
vi.mock("../../../scripts/lib/local-browser.mjs", () => ({
  withLocalBrowser: edge.run,
  localBrowserFetch: edge.fetch,
}));
vi.mock("playwright", () => ({ chromium: { launch: edge.launch } }));
vi.mock("@axe-core/playwright", () => ({ default: vi.fn() }));
vi.mock("node:child_process", () => ({ execFileSync: edge.git }));
vi.mock("node:fs", () => ({
  mkdirSync: vi.fn(),
  readFileSync: edge.read,
  writeFileSync: edge.write,
}));
vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }));
vi.mock("../../../scripts/lib/worktree/paths.mjs", () => ({
  worktreePaths: () => ({ app: "platform" }),
}));
vi.mock("../../../scripts/lib/worktree/state.mjs", () => ({ assertLinkedWorktree: vi.fn() }));
vi.mock("../../../scripts/lib/worktree/deployment.mjs", () => ({
  readLocalConfig: edge.config,
  localUrls: () => ({ cloud: "http://localhost:3210" }),
}));
vi.mock("../../../scripts/lib/worktree/env-file.mjs", () => ({
  currentLocalSiteUrl: () => "http://localhost:5174",
}));
vi.mock("../../../scripts/lib/reference-local.mjs", () => ({ referenceLocal: edge.reference }));
vi.mock("./local-auth-pacing.mjs", () => ({ localAuthPacer: () => async () => {} }));
// These packages are not exercised before the injected first-action failure.
vi.mock("../../../packages/fiscal-nfe/dist/index.js", () => ({ processNfe: vi.fn() }));
vi.mock("../../../packages/sdk/dist/index.js", () => ({ FreecorpsClient: vi.fn() }));
vi.mock("../../../tests/helpers/certificates.ts", () => ({ syntheticCertificate: vi.fn() }));
vi.mock("../../../tests/helpers/distribution.ts", () => ({ distributionXml: vi.fn() }));
vi.mock("../../../tests/helpers/nfe-corpus.ts", () => ({ fixture: vi.fn() }));

// Um representante por desfecho: relança (foundation, imports) ou devolve "failed"
// (organizations, keys, captures), e cada formato de relatório de falha.
const consumers = [
  { name: "foundation", load: () => import("./foundation.mjs"), rethrows: true },
  { name: "imports", load: () => import("./imports.mjs"), rethrows: true },
  { name: "organizations", load: () => import("./organizations.mjs"), rethrows: false },
  { name: "keys", load: () => import("./keys.mjs"), rethrows: false },
  { name: "captures", load: () => import("./captures.mjs"), rethrows: false },
];
const consumer = (name: string) => consumers.find((item) => item.name === name)!;
const exitCode = process.exitCode;

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  edge.run.mockImplementation(async (_root, _journey, run) => run());
  edge.config.mockReturnValue({});
  edge.reference.mockReturnValue({
    site: "http://localhost:5174",
    urls: { cloud: "http://localhost:3210", site: "http://localhost:3211" },
    rpc: edge.rpc,
  });
  edge.git.mockReturnValue("fixture.ts");
  edge.read.mockReturnValue(Buffer.from("synthetic source"));
  edge.browserClose.mockResolvedValue(undefined);
  edge.contextClose.mockResolvedValue(undefined);
  edge.screenshot.mockResolvedValue(undefined);
  edge.pageUrl.mockReturnValue("http://localhost:5174/app/synthetic");
  edge.video.mockReturnValue(null);
  const page = {
    goto: edge.goto,
    screenshot: edge.screenshot,
    url: edge.pageUrl,
    on: vi.fn(),
    setDefaultTimeout: vi.fn(),
    video: edge.video,
    locator: () => ({ innerText: async () => "", allTextContents: async () => [] }),
    getByRole: () => ({ allTextContents: async () => [] }),
  };
  edge.newPage.mockResolvedValue(page);
  edge.newContext.mockResolvedValue({
    newPage: edge.newPage,
    close: edge.contextClose,
    on: vi.fn(),
    route: vi.fn(),
    routeWebSocket: vi.fn(),
    pages: () => (edge.newPage.mock.results.length ? [page] : []),
  });
  edge.launch.mockResolvedValue({ newContext: edge.newContext, close: edge.browserClose });
  const unexpectedNetwork = () => {
    throw new Error("Unexpected network call in the isolated runner test");
  };
  edge.fetch.mockImplementation(async (_url, options) => {
    // imports checks deployment readiness before its first browser navigation.
    if (JSON.parse(options.body).path !== "testing/importProof:ready") unexpectedNetwork();
    return { json: async () => ({ status: "success", value: "imports-published-history/2" }) };
  });
  edge.rpc.mockImplementation(unexpectedNetwork);
  vi.stubGlobal("fetch", vi.fn(unexpectedNetwork));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  process.exitCode = exitCode;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(consumers.filter(({ name }) => ["foundation", "organizations"].includes(name)))(
  "$name: falha de configuração anterior ao launch",
  (item) => {
    it("protege a falha de configuração e não abre o navegador", async () => {
      const primary = new Error("synthetic config");
      edge.config.mockImplementation(() => {
        throw primary;
      });
      edge.reference.mockImplementation(() => {
        throw primary;
      });

      await expect(item.load()).rejects.toBe(primary);
      expect(edge.run).toHaveBeenCalledExactlyOnceWith(
        expect.any(String),
        item.name,
        expect.any(Function),
      );
      await expect(edge.run.mock.results[0].value).rejects.toBe(primary);
      expect(edge.launch).not.toHaveBeenCalled();
      expect(edge.browserClose).not.toHaveBeenCalled();
      expect(edge.fetch).not.toHaveBeenCalled();
      expect(edge.rpc).not.toHaveBeenCalled();
    });
  },
);

it.each([
  ["foundation", "close"],
  ["imports", "launch"],
  ["imports", "persist"],
  ["organizations", "persist"],
  ["keys", "close"],
  ["captures", "close"],
])("%s preserva a falha primária e tenta finalizar quando falha %s", async (name, stage) => {
  const item = consumer(name);
  const primary = new Error("synthetic primary failure");
  const secondary = new Error("synthetic secondary failure");
  if (stage === "launch") edge.launch.mockRejectedValue(primary);
  else edge.goto.mockRejectedValue(primary);
  if (stage === "close") {
    edge.contextClose.mockRejectedValue(secondary);
    edge.browserClose.mockRejectedValue(secondary);
  }
  if (stage === "persist")
    edge.write.mockImplementation(() => {
      throw secondary;
    });

  const outcome = await item.load().then(
    () => ({ status: "fulfilled" as const }),
    (error: unknown) => ({ status: "rejected" as const, error }),
  );
  expect(edge.run).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    item.name,
    expect.any(Function),
  );
  if (outcome.status === "rejected") expect(outcome.error).toBe(primary);
  else {
    expect(item.rethrows).toBe(false);
    await expect(edge.run.mock.results[0].value).resolves.toBe("failed");
  }
  expect(edge.browserClose).toHaveBeenCalledTimes(stage === "launch" ? 0 : 1);
  expect(edge.contextClose).toHaveBeenCalledTimes(stage === "launch" ? 0 : 1);
  expect(edge.write).toHaveBeenCalledTimes(1);
  expect(JSON.parse(edge.write.mock.calls[0][1])).toMatchObject({ result: "failed" });
  if (stage !== "launch") expect(edge.goto).toHaveBeenCalledTimes(1);
  expect(edge.fetch).toHaveBeenCalledTimes(item.name === "imports" && stage !== "launch" ? 1 : 0);
  expect(edge.rpc).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

describe.each(consumers.filter(({ name }) => ["imports"].includes(name)))(
  "$name: diagnóstico secundário",
  (item) => {
    it("não substitui a falha da jornada nem impede fechamento e relatório", async () => {
      const primary = new Error("synthetic journey failure");
      const diagnostic = new Error("synthetic diagnostic failure");
      edge.goto.mockRejectedValue(primary);
      // Throw synchronously as well: chaining .catch on a screenshot promise
      // alone cannot protect URL extraction or a synchronously failing API.
      edge.screenshot.mockImplementation(() => {
        throw diagnostic;
      });
      edge.pageUrl.mockImplementation(() => {
        throw diagnostic;
      });
      const outcome = await item.load().then(
        () => ({ status: "fulfilled" as const }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      );
      expect(edge.goto).toHaveBeenCalledTimes(1);
      expect(edge.screenshot.mock.calls.length + edge.pageUrl.mock.calls.length).toBeGreaterThan(0);
      if (outcome.status === "rejected") expect(outcome.error).toBe(primary);
      else {
        expect(item.rethrows).toBe(false);
        await expect(edge.run.mock.results[0].value).resolves.toBe("failed");
      }
      expect(edge.browserClose).toHaveBeenCalledTimes(1);
      expect(edge.write).toHaveBeenCalledTimes(1);
      expect(JSON.parse(edge.write.mock.calls[0][1])).toMatchObject({ result: "failed" });
    });
  },
);

describe.each(consumers.filter(({ name }) => ["foundation", "organizations"].includes(name)))(
  "$name: falha sem objeto de erro",
  (item) => {
    it("preserva o diagnóstico e finaliza os recursos mesmo se a falha for undefined", async () => {
      const primary = undefined;
      edge.goto.mockRejectedValue(primary);
      if (item.rethrows) await expect(item.load()).rejects.toBe(primary);
      else {
        await item.load();
        await expect(edge.run.mock.results[0].value).resolves.toBe("failed");
      }
      const report = JSON.parse(edge.write.mock.calls[0][1]);
      expect(report.result).toBe("failed");
      if (item.name === "foundation") {
        expect(report.failedAfter).toBe(0);
        expect(report).not.toHaveProperty("error");
        expect(edge.screenshot).toHaveBeenCalledTimes(1);
      } else {
        expect(report.failure).toBe("UnknownError");
        expect(report.pages).toHaveLength(1);
      }
      expect(edge.contextClose).toHaveBeenCalledTimes(1);
      expect(edge.browserClose).toHaveBeenCalledTimes(1);
    });
  },
);

it("imports preserva falha da sonda anterior à navegação e fecha os recursos", async () => {
  const primary = new Error("synthetic readiness failure");
  edge.fetch.mockRejectedValue(primary);
  await expect(import("./imports.mjs")).rejects.toBe(primary);
  await expect(edge.run.mock.results[0].value).rejects.toBe(primary);
  expect(edge.goto).not.toHaveBeenCalled();
  expect(edge.contextClose).toHaveBeenCalledTimes(1);
  expect(edge.browserClose).toHaveBeenCalledTimes(1);
  expect(JSON.parse(edge.write.mock.calls[0][1])).toMatchObject({ result: "failed" });
});

it("imports tenta fechar o navegador e persistir mesmo se salvar o vídeo falhar", async () => {
  const primary = new Error("synthetic journey failure");
  const saveAs = vi.fn().mockRejectedValue(new Error("synthetic video failure"));
  edge.goto.mockRejectedValue(primary);
  edge.video.mockReturnValue({ saveAs });
  await expect(import("./imports.mjs")).rejects.toBe(primary);
  expect(saveAs).toHaveBeenCalledTimes(1);
  expect(edge.contextClose).toHaveBeenCalledTimes(1);
  expect(edge.browserClose).toHaveBeenCalledTimes(1);
  expect(JSON.parse(edge.write.mock.calls[0][1])).toMatchObject({ result: "failed" });
});

it("imports finaliza recursos e relatório se o fingerprint final falhar", async () => {
  const primary = new Error("synthetic journey failure");
  const fingerprint = new Error("synthetic final fingerprint failure");
  edge.goto.mockImplementation(async () => {
    // Initial metadata has already succeeded. Only final source reads fail.
    edge.git.mockImplementation(() => {
      throw fingerprint;
    });
    throw primary;
  });
  await expect(consumer("imports").load()).rejects.toBe(primary);
  expect(
    edge.git.mock.results.some((result) => result.type === "throw" && result.value === fingerprint),
  ).toBe(true);
  expect(edge.contextClose).toHaveBeenCalledTimes(1);
  expect(edge.browserClose).toHaveBeenCalledTimes(1);
  expect(JSON.parse(edge.write.mock.calls[0][1])).toMatchObject({ result: "failed" });
});
