// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { getFunctionName } from "convex/server";
import { RouterProvider } from "@tanstack/react-router";
import { accessKeyDigit } from "../../../../packages/fiscal-core/src/accessKey";
import { groupKey } from "../lib/format";
import type { PhotoRead } from "./danfe-photo";

/**
 * The DANFE lookup (#296) in the real route tree, with the Convex hooks answering as a member of
 * one organization. Synthetic keys only: the fictitious CNPJ 11.222.333/0001-81 and the RFB
 * example 12.ABC.345/01DE-35, with a check digit computed here.
 */
const state = vi.hoisted(() => ({
  role: "viewer" as "viewer" | "developer" | "owner",
  writes: 0,
}));
// Better Auth holds the session the transport was opened with.
vi.mock("../session/auth", () => ({
  authClient: {
    signOut: vi.fn(),
    useSession: () => ({ data: { session: { id: "s" } }, isPending: false, error: null }),
  },
}));
// The barcode decoder at its boundary: what it would read from the chosen image. The real
// reader runs on synthetic images in danfe-photo.test.ts.
const photo = vi.hoisted(() => ({
  readPhoto: vi.fn<(file: Blob) => Promise<PhotoRead>>(),
}));
vi.mock("./danfe-photo", () => photo);
vi.mock("convex/react", async (original) => {
  const real = await original<typeof import("convex/react")>();
  const useQuery = (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(reference);
    if (name === "access:session")
      return { name: "Ana Sintética", email: "a@x.invalid", role: null };
    if (name === "account:profile") return { name: "Ana Sintética" };
    if (name === "organizations:context") return organization();
    return undefined;
  };
  return {
    ...real,
    ConvexReactClient: class {
      connectionState() {}
      prewarmQuery() {}
    },
    useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
    useConvexConnectionState: () => ({ isWebSocketConnected: true, connectionCount: 1 }),
    useMutation: () => () => {
      state.writes++;
      return Promise.resolve(null);
    },
    useAction: () => () => {
      state.writes++;
      return Promise.resolve(null);
    },
    usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
    useQuery,
    useQueries: (queries: Record<string, { query: never; args: unknown }>) =>
      Object.fromEntries(
        Object.entries(queries).map(([key, { query, args }]) => [key, useQuery(query, args)]),
      ),
  };
});
// One object per role, stable across renders like a Convex query answer.
const organizations = new Map<string, ReturnType<typeof makeOrganization>>();
function organization() {
  if (!organizations.has(state.role)) organizations.set(state.role, makeOrganization());
  return organizations.get(state.role)!;
}
function makeOrganization() {
  const manager = state.role === "owner";
  return {
    id: "org",
    name: "Equipe Ipê",
    slug: "equipe",
    role: state.role,
    membershipId: "m",
    membershipVersion: 1,
    memberCount: 1,
    ownerCount: 1,
    closure: null,
    termsOfUse: null,
    custody: null,
    idleClosure: null,
    delinquency: null,
    capabilities: {
      manageOrganization: manager,
      manageMembers: manager,
      manageIntegrations: manager || state.role === "developer",
      operateDocuments: manager,
      readDocuments: state.role !== "developer",
    },
  };
}

const { router } = await import("../routes");

const withDigit = (base: string) => base + accessKeyDigit(base);
const valid = withDigit("3526091122233300018155001000000069112345678");
const printed = valid.replace(/(.{4})(?=.)/g, "$1 ");
const portal = "https://www.nfe.fazenda.gov.br/portal/consultaRecaptcha.aspx";

beforeEach(() => {
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  localStorage.clear();
  sessionStorage.clear();
  state.role = "viewer";
  state.writes = 0;
});
afterEach(cleanup);

async function open(
  path = "/app/equipe/imports/danfe",
  heading: string | null = "Consultar NF-e pelo DANFE",
) {
  window.history.replaceState(null, "", path);
  render(<RouterProvider router={router} />);
  // The router is the console's single instance: a later test moves it to its own address.
  await act(async () => {
    await router.navigate({ href: path, replace: true });
  });
  if (heading) await screen.findByRole("heading", { level: 1, name: heading });
}
const field = () => screen.getByLabelText("Chave de acesso da NF-e") as HTMLTextAreaElement;
function check(text: string) {
  fireEvent.change(field(), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Conferir chave" }));
}
const portalLink = () => screen.queryByRole("link", { name: /Consultar no Portal da NF-e/ });
/** The live region of the key's form (the copy button has another one, inside the result). */
const liveRegion = () =>
  within(screen.getByRole("region", { name: "Chave de acesso" })).getByRole("status");
const announced = () => liveRegion().textContent?.trim();
/** "Lido da chave" as term → definition, read the way a screen reader lists them. */
function readFrom(result: HTMLElement) {
  return Object.fromEntries(
    within(result)
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]),
  );
}
/** Everything the browser could keep beyond the component: address, history and storage. */
function kept() {
  const storage = (area: Storage) =>
    Array.from({ length: area.length }, (_, i) => `${area.key(i)}=${area.getItem(area.key(i)!)}`);
  return [
    window.location.href,
    JSON.stringify(window.history.state),
    router.state.location.href,
    ...storage(localStorage),
    ...storage(sessionStorage),
  ].join("\n");
}

describe("consulta pelo DANFE", () => {
  it("lê a chave colada como no DANFE, mostra o que leu e abre o portal oficial com ela", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await open();
    check(` ${printed.slice(0, 27)}\n${printed.slice(27).toLowerCase()} `);

    // The field shows the key in groups of four, for the person to compare with the DANFE.
    expect(field().value).toBe(printed);
    expect(field().getAttribute("aria-invalid")).toBeNull();
    const result = screen.getByRole("region", { name: "Lido da chave" });
    expect(within(result).getByText(printed)).toBeTruthy();
    expect(result.textContent).toContain("não que a NF-e exista ou esteja autorizada");
    // The person lands on what was read: the result's heading takes the focus.
    expect(document.activeElement).toBe(
      within(result).getByRole("heading", { name: "Lido da chave" }),
    );
    expect(readFrom(result)).toMatchObject({
      UF: "SP (código 35)",
      "Mês de emissão": "09/2026",
      Modelo: "55 (NF-e)",
      Série: "1",
      Número: "69",
      "CNPJ do emitente": "11.222.333/0001-81",
      "Tipo de emissão": "Normal",
    });

    const link = portalLink()!;
    expect(link.getAttribute("href")).toBe(`${portal}?tipoConsulta=resumo&nfe=${valid}`);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.textContent).toContain("abre em nova aba");
    expect(result.textContent).toContain("CAPTCHA");
    expect(result.textContent).toContain("parcialmente ocultos");
    expect(result.textContent).toContain("exigem certificado digital");

    await act(async () => {
      fireEvent.click(within(result).getByRole("button", { name: "Copiar chave" }));
    });
    expect(writeText).toHaveBeenCalledWith(valid);
    expect(within(result).getByRole("status").textContent).toBe("Copiado.");

    // Opening the portal is the person's own step: nothing is written to the platform.
    expect(state.writes).toBe(0);
  });

  it("mostra as duas leituras quando o emitente vale como CNPJ e como CPF", async () => {
    await open();
    // The placeholder CPF 001.234.567-97 after three zeros is also a valid CNPJ.
    check(withDigit("4326010000012345679755001000000001912345678"));
    const result = screen.getByRole("region", { name: "Lido da chave" });
    expect(readFrom(result)).toMatchObject({
      "CNPJ ou CPF do emitente": "00.000.123/4567-97 ou 001.234.567-97",
      "Tipo de emissão": "9 (contingência off-line, própria da NFC-e)",
    });
  });

  it("uma correção pede nova conferência antes do portal", async () => {
    await open();
    check(valid);
    expect(portalLink()).not.toBeNull();
    fireEvent.change(field(), { target: { value: valid.slice(0, 43) } });
    expect(portalLink()).toBeNull();
    // Enter reaches the field only while it has the focus.
    field().focus();
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(announced()).toMatch(/^A chave tem 43 de 44 posições/);
  });

  it("não guarda a chave no endereço nem no armazenamento do navegador", async () => {
    await open();
    check(printed);
    expect(portalLink()).not.toBeNull();
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/equipe/imports/danfe"));
    const everything = kept();
    expect(everything).not.toContain(valid);
    expect(everything).not.toContain(valid.slice(0, 20));
    expect(everything).not.toContain(printed.slice(0, 24));
  });
});

describe("chave lida pela foto do DANFE", () => {
  const second = withDigit("3526091122233300018155001000000070112345678");
  const compare = "Chave lida do código de barras. Compare com a chave impressa no DANFE.";
  const photoInput = () =>
    screen.getByLabelText(/^(Ler a chave pela foto|Lendo a imagem…)$/) as HTMLInputElement;
  const image = (type = "image/jpeg", name = "danfe-sintetico.jpg") =>
    new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], name, { type });
  const choose = (...files: File[]) => fireEvent.change(photoInput(), { target: { files } });
  const help = () => document.getElementById(`${field().id}-help`)?.textContent ?? "";
  const notice = (title: string) => screen.getByText(title).closest(".ui-callout")!;
  /** What the reader would return: CODE-128 texts, as read. */
  const barcodes = (...texts: string[]): PhotoRead => ({
    kind: "read",
    codes: texts.map((text) => ({ format: "Code128", text })),
  });
  /** A reading that ends when the test says so. */
  function pending() {
    let finish!: (read: PhotoRead) => void;
    photo.readPhoto.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    return (read: PhotoRead) => act(async () => finish(read));
  }
  const createObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");

  beforeEach(() => {
    photo.readPhoto.mockReset();
  });
  afterEach(() => {
    if (createObjectURL) Object.defineProperty(URL, "createObjectURL", createObjectURL);
    else delete (URL as { createObjectURL?: unknown }).createObjectURL;
  });

  it("põe a chave lida no campo, em grupos, confere e pede a comparação com a impressa", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const xhr = vi.spyOn(XMLHttpRequest.prototype, "open");
    const objectUrl = vi.fn(() => "blob:nunca");
    URL.createObjectURL = objectUrl;
    photo.readPhoto.mockResolvedValue(barcodes(valid));
    await open();
    const file = image();
    choose(file);

    const result = await screen.findByRole("region", { name: "Lido da chave" });
    // The image goes to the local reader only, once, and the picker forgets it.
    expect(photo.readPhoto).toHaveBeenCalledExactlyOnceWith(file);
    expect(photoInput().value).toBe("");
    expect(field().value).toBe(printed);
    expect(result.textContent).toContain(compare);
    expect(help()).toContain(compare);
    expect(announced()).toBe(compare);
    expect(readFrom(result)).toMatchObject({ "CNPJ do emitente": "11.222.333/0001-81" });
    expect(portalLink()?.getAttribute("href")).toBe(`${portal}?tipoConsulta=resumo&nfe=${valid}`);

    // Nothing leaves the tab or stays behind: no request, no object URL, no address or storage.
    expect(fetch).not.toHaveBeenCalled();
    expect(xhr).not.toHaveBeenCalled();
    expect(objectUrl).not.toHaveBeenCalled();
    const everything = kept();
    expect(everything).not.toContain(valid);
    expect(everything).not.toContain("danfe-sintetico");
    expect(state.writes).toBe(0);
    fetch.mockRestore();
    xhr.mockRestore();

    // Corrected by hand, the key is the person's: the request to compare goes away.
    fireEvent.change(field(), { target: { value: printed.slice(0, -1) } });
    expect(help()).not.toContain(compare);
    expect(portalLink()).toBeNull();
  });

  it("não troca o que a pessoa digitou enquanto a foto era lida", async () => {
    const finish = pending();
    await open();
    choose(image());
    await waitFor(() => expect(photo.readPhoto).toHaveBeenCalledTimes(1));
    fireEvent.change(field(), { target: { value: second } });
    await finish(barcodes(valid));

    expect(field().value).toBe(second);
    expect(portalLink()).toBeNull();
    const box = notice("Mantive o que você digitou");
    expect(box.textContent).toContain("Para usar a foto, escolha a imagem de novo.");
    expect(announced()?.startsWith("Mantive o que você digitou. ")).toBe(true);
    // The next photo, without typing meanwhile, fills the field again.
    photo.readPhoto.mockResolvedValue(barcodes(valid));
    choose(image());
    await screen.findByRole("region", { name: "Lido da chave" });
    expect(field().value).toBe(printed);
  });

  it("com duas chaves na imagem, lista as duas e usa só a que a pessoa escolhe", async () => {
    photo.readPhoto.mockResolvedValue(barcodes(valid, second));
    await open();
    choose(image());
    const list = await screen.findByRole("list", { name: "Chaves lidas da imagem" });
    expect(announced()).toBe(
      "Encontrei 2 chaves diferentes nesta imagem. Escolha a que você quer conferir.",
    );
    // Never picked by the console.
    expect(field().value).toBe("");
    expect(portalLink()).toBeNull();
    const options = within(list).getAllByRole("button");
    expect(options.map((option) => option.textContent)).toEqual([
      `Usar a chave ${groupKey(valid)}`,
      `Usar a chave ${groupKey(second)}`,
    ]);
    fireEvent.click(options[1]!);
    expect(field().value).toBe(groupKey(second));
    expect(screen.queryByRole("list", { name: "Chaves lidas da imagem" })).toBeNull();
    expect(portalLink()?.getAttribute("href")).toBe(`${portal}?tipoConsulta=resumo&nfe=${second}`);
  });

  it("lê a imagem solta sobre a área e recusa mais de uma", async () => {
    photo.readPhoto.mockResolvedValue(barcodes(valid));
    await open();
    const zone = photoInput().closest(".fiscal-dropzone")!;
    fireEvent.drop(zone, { dataTransfer: { types: ["Files"], files: [image(), image()] } });
    await waitFor(() => notice("Escolha uma imagem por vez"));
    expect(photo.readPhoto).not.toHaveBeenCalled();
    fireEvent.drop(zone, { dataTransfer: { types: ["Files"], files: [image()] } });
    await screen.findByRole("region", { name: "Lido da chave" });
    expect(field().value).toBe(printed);
  });
});
