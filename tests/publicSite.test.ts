import { describe, expect, it, vi } from "vite-plus/test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, type FC } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { landing } from "../apps/console/src/site/render.tsx";
import { destinationEntryHref, taskEntryHref } from "../apps/console/src/console-task.ts";
import { safeRedirect } from "../apps/console/src/session/session-handoff.ts";
import { developerPlugin, developerSources } from "../apps/console/developer-plugin.ts";
import {
  indexableHeaders,
  landingSheets,
  landingStyles,
  landingStylesheets,
  legalPageFile,
  publicSitePlugin,
  publication,
  sharePreview,
} from "../apps/console/site-plugin.ts";
import { hashedFileName, withHashedUrls } from "../apps/console/site-assets.ts";
import {
  ContractProvider,
  ErrorCodes,
  ErrorReasons,
  Operations,
} from "../apps/docs/app/components/contract.tsx";
import { contractData } from "../apps/docs/app/lib/contract.server.ts";
import { baseOptions } from "../apps/docs/app/lib/layout.tsx";
import { apiOperations, apiSlug, type Spec } from "../apps/docs/app/lib/openapi.ts";
import { initAdvancedSearch, withOperation } from "../apps/docs/app/lib/search-index.ts";
import { publicErrorStatus, retryablePublicErrors } from "../packages/contracts/src/external.ts";
import { validateAccessKey } from "../packages/fiscal-core/src/accessKey.ts";
import { verifyWebhook, webhookEvents } from "../packages/contracts/src/webhooks.ts";
import { signatureExample } from "../apps/console/src/site/landing/build.tsx";
import { normalizeNfe, parseNfeModel } from "../packages/fiscal-nfe/src/index.ts";
import { exampleXml, NfeView } from "../apps/docs/app/components/xml-viewer.tsx";
import {
  decodeNfeXml,
  problemMessage,
  readNfe,
  VIEWER_MAX_BYTES,
  ViewerError,
} from "../apps/docs/app/lib/nfe-viewer.ts";
import { formatBRL, formatBRLExact, groupKey } from "../apps/console/src/lib/format.ts";
import { legalPages } from "../apps/console/src/terms/legal-pages.ts";
import { documentTitle } from "../apps/console/src/lib/screen.tsx";
// The project already uses jsdom at runtime; this test needs only its document surface.
// The published terms of use: the platform's setup takes them away (tests/setup/terms-of-use.ts),
// and the build writes /termos from them (#711).
vi.mock("../platform/convex/lib/termsOfUseArchive", async (importOriginal) => importOriginal());

const { JSDOM }: { JSDOM: new (html: string) => { window: { document: Document } } } =
  createRequire(import.meta.url)("jsdom");
const parse = (html: string) => new JSDOM(html).window.document;

const api = JSON.parse(readFileSync("docs/v1.0/openapi.json", "utf8"));
const apiPages = new Set(
  Object.values(api.paths).flatMap((methods) =>
    Object.values(methods as Record<string, { operationId: string }>).map((op) =>
      apiSlug(op.operationId),
    ),
  ),
);
const content = "apps/docs/content/docs";
const guides = Object.fromEntries(
  readdirSync(content)
    .filter((file) => file.endsWith(".mdx"))
    .map((file) => [file.replace(/\.mdx$/, ""), readFileSync(join(content, file), "utf8")]),
);
// The capture and the NFS-e issuance are real since 22/10 and 08/12/2026 (#6, PUBLIC.md): the
// issuance runs in production for each company that turns it on, the sandbox simulates the tax
// authority. Neither the landing nor the guides say the platform issues NF-e, NFC-e or CT-e,
// open the issuance to everyone, issue through the cities' own systems, or keep the old
// sandbox-only wording.
const issuanceClaims = [
  /emit(e|imos|ir)( a)? (NF-e|NFC-e|CT-e)\b/i,
  /emissão (de )?(NF-e|NFC-e|CT-e)\b/i,
  /emissão[^.\n]{0,40}(aberta|liberada) (a|para) (todas|todos|qualquer)/i,
  /(emiss|emit)\w*[^.\n]{0,60}(sistemas?( próprios?)? d[ao]s? prefeituras?|campinas-adn|\bIMA\b)/i,
  /(emiss|emit)\w*[^.\n]{0,40}\bsó (no|em) sandbox|NFS-e nacional só é emitida no sandbox/i,
  /produção (está |fica )?desligada|validade fiscal desligada|notas emitidas com validade fiscal/i,
  /únic[ao] (consulta|caminho)[^.\n]{0,40}produção/i,
];
// The repository is public since 03/11/2026 (#267). Neither the landing nor the guides call it
// private or condition access to it; "privado" next to a package (`@freecorps/contracts`) is not
// about the repository.
const repositoryPrivate =
  /reposit[oó]rio[^.\n]{0,40}\bprivad|\bprivad[^.\n]{0,40}reposit[oó]rio|GitHub \(privado\)|404 sem acesso/i;
const contract = (component: FC) =>
  parse(
    renderToStaticMarkup(
      createElement(ContractProvider, {
        data: contractData(),
        children: createElement(component),
      }),
    ),
  );

// A stand-in for apps/docs/dist: the plugin copies whatever the docs build
// produced, so these tests do not need the docs build.
function docsFixture() {
  const dir = mkdtempSync(join(tmpdir(), "docs-"));
  mkdirSync(join(dir, "docs/assets"), { recursive: true });
  const page = (title: string) =>
    `<!doctype html><html lang="pt-BR"><head><title>${title}</title><meta name="description" content="Guia ${title} &amp; &quot;exemplo&quot;"/></head><body><main><h1>${title}</h1></main></body></html>`;
  writeFileSync(join(dir, "docs/index.html"), page("Início"));
  // The date the guide's footer shows (page-nav.tsx), read back into its schema.org data.
  writeFileSync(
    join(dir, "docs/contrato.html"),
    page("Contrato").replace(
      "</main>",
      '<footer class="page-end"><p class="page-updated">Atualizado em <time dateTime="2026-12-11">11/12/2026</time></p></footer></main>',
    ),
  );
  writeFileSync(join(dir, "docs/404.html"), page("Página não encontrada"));
  writeFileSync(join(dir, "docs/assets/app.js"), "export {};");
  writeFileSync(join(dir, "docs.data"), "[]");
  // Left by another build and absent from this one's list: never shipped.
  writeFileSync(join(dir, "docs/removida.html"), page("Removida"));
  writeFileSync(
    join(dir, "files.json"),
    JSON.stringify([
      "docs.data",
      "docs/404.html",
      "docs/assets/app.js",
      "docs/contrato.html",
      "docs/index.html",
    ]),
  );
  return dir;
}

// The page Vite is transforming: the landing's index.html or the panel's console.html.
const home = { path: "/index.html" };

describe("distribuição pública estática", () => {
  it("serve o painel num HTML próprio, sem a landing, sua folha ou metadados públicos", () => {
    const shell = readFileSync("apps/console/console.html", "utf8");
    for (const origin of ["", "https://fiscal.example"]) {
      const html = publicSitePlugin(origin).transformIndexHtml(shell, { path: "/console.html" });
      const doc = parse(html);
      // Only the loading notice's own small sheet: the landing's stays out.
      expect(
        Array.from(doc.querySelectorAll('link[rel="stylesheet"]'), (link) =>
          link.getAttribute("href"),
        ),
      ).toEqual(["/src/session/boot-loading.css"]);
      expect(doc.querySelector("[data-landing], #public-site")).toBeNull();
      expect(doc.querySelector('link[rel="canonical"]')).toBeNull();
      expect(doc.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
        "noindex, nofollow, noarchive",
      );
      expect(doc.querySelector('script[type="module"]')?.getAttribute("src")).toBe(
        "/src/console-entry.ts",
      );
    }
  });

  it("dá às páginas legais título, descrição e texto próprios e indexa só as vigentes (#711)", () => {
    // The built console.html, as Vite writes it: the scripts at their hashed addresses.
    const shell = readFileSync("apps/console/console.html", "utf8").replace(
      '<script type="module" src="/src/console-entry.ts"></script>',
      '<script type="module" crossorigin src="/assets/console-AbCd1234.js"></script><link rel="preload" as="style" crossorigin href="/assets/main-AbCd1234.css">',
    );
    const write = (origin: string) => {
      const dir = mkdtempSync(join(tmpdir(), "console-"));
      writeFileSync(join(dir, "console.html"), shell);
      publicSitePlugin(origin).writeBundle({ dir });
      return {
        dir,
        page: (path: string) => parse(readFileSync(join(dir, legalPageFile(path)), "utf8")),
      };
    };
    const pages = legalPages();
    expect(pages.filter((page) => page.indexable).map((page) => page.path)).toEqual([
      "/termos",
      "/privacidade",
    ]);
    expect(pages.filter((page) => !page.indexable).length).toBeGreaterThanOrEqual(2);
    const candidate = write("");
    const published = write("https://fiscal.example");
    try {
      for (const page of pages) {
        for (const [build, origin] of [
          [candidate, ""],
          [published, "https://fiscal.example"],
        ] as const) {
          const doc = build.page(page.path);
          // The tab the router names (#657) is the one the HTML already has.
          expect(doc.title).toBe(documentTitle(page.title));
          expect(
            doc.querySelector('meta[name="description"]')?.getAttribute("content"),
            page.path,
          ).toBe(page.description);
          // The panel's scripts, and the text where the loading notice was, for who reads the
          // HTML without them.
          expect(doc.querySelector('script[type="module"]')?.getAttribute("src")).toBe(
            "/assets/console-AbCd1234.js",
          );
          // The panel's stylesheet applies to the text, the first paint (console.html only
          // preloads it).
          expect(
            doc.querySelector('link[rel="stylesheet"][href="/assets/main-AbCd1234.css"]'),
          ).not.toBeNull();
          expect(doc.querySelector('link[rel="preload"][as="style"]')).toBeNull();
          expect(doc.querySelector("#root h1")?.textContent).toBe(page.title);
          expect(doc.querySelectorAll("#root h2").length, page.path).toBeGreaterThan(3);
          expect(doc.getElementById("root")?.textContent).not.toContain("Carregando");
          expect(doc.getElementById("root")?.textContent).toContain(page.version);
          const indexed = origin !== "" && page.indexable;
          expect(doc.querySelector('meta[name="robots"]')?.getAttribute("content"), page.path).toBe(
            indexed ? "index, follow" : "noindex, nofollow, noarchive",
          );
          expect(doc.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null).toBe(
            indexed ? `${origin}${page.path}` : null,
          );
        }
      }
      // An earlier version names its date; the stable address does not.
      expect(published.page("/termos").title).toBe("Termos de uso · Freecorps Fiscal");
      expect(published.page("/termos/uso/termos-de-uso-2026-11-01").title).toBe(
        "Termos de uso de 01/11/2026 · Freecorps Fiscal",
      );
    } finally {
      rmSync(candidate.dir, { recursive: true, force: true });
      rmSync(published.dir, { recursive: true, force: true });
    }
    // A console.html without the loading notice would publish the page without its text.
    const dir = mkdtempSync(join(tmpdir(), "console-"));
    try {
      writeFileSync(join(dir, "console.html"), shell.replace("Carregando o painel…", ""));
      expect(() => publicSitePlugin("").writeBundle({ dir })).toThrow(/aviso de carregamento/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("mantém a raiz candidata noindex e gera meta e canonical somente no opt-in", () => {
    const shell = readFileSync("apps/console/index.html", "utf8");
    const candidate = parse(publicSitePlugin("").transformIndexHtml(shell, home));
    expect(candidate.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "noindex, nofollow, noarchive",
    );
    expect(candidate.querySelector('link[rel="canonical"]')).toBeNull();
    const published = parse(
      publicSitePlugin("https://fiscal.example").transformIndexHtml(shell, home),
    );
    expect(published.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "index, follow",
    );
    expect(published.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(
      "https://fiscal.example/",
    );
    expect(published.querySelectorAll("h1")).toHaveLength(1);
  });

  it("descreve a landing publicada com os termos buscados, prévia de link e schema.org", () => {
    const shell = readFileSync("apps/console/index.html", "utf8");
    const candidate = parse(publicSitePlugin("").transformIndexHtml(shell, home));
    // What people search: issuing NFS-e and importing NF-e. Never "emissão de NF-e": the
    // platform issues NFS-e only, and NF-e model 55 is imported.
    expect(candidate.title).toMatch(/Emissão de NFS-e/);
    expect(candidate.title).toMatch(/importação de NF-e/);
    expect(candidate.title).not.toMatch(/emiss[aã]o de NF-e|emit\S* NF-e/i);
    expect(candidate.querySelector('meta[property^="og:"]')).toBeNull();
    expect(candidate.querySelector('script[type="application/ld+json"]')).toBeNull();

    const published = parse(
      publicSitePlugin("https://fiscal.example").transformIndexHtml(shell, home),
    );
    const og = (name: string) =>
      published.querySelector(`meta[property="og:${name}"]`)?.getAttribute("content");
    const description = published
      .querySelector('meta[name="description"]')
      ?.getAttribute("content");
    expect(og("url")).toBe("https://fiscal.example/");
    expect(og("title")).toBe(published.title);
    expect(og("description")).toBe(description);
    expect(og("locale")).toBe("pt_BR");
    // The large preview: an absolute address under /landing/, which robots.txt lets go.
    expect(og("image")).toBe("https://fiscal.example/landing/share-preview.png");
    expect(og("image:type")).toBe("image/png");
    expect(og("image:width")).toBe("1200");
    expect(og("image:height")).toBe("630");
    // Whole, so an alt with a quote that breaks the attribute fails here.
    expect(og("image:alt")).toBe(sharePreview.alt);
    expect(published.querySelector('meta[name="twitter:card"]')?.getAttribute("content")).toBe(
      "summary_large_image",
    );
    const blocks = published.querySelectorAll('script[type="application/ld+json"]');
    expect(blocks).toHaveLength(1);
    const data = JSON.parse(blocks[0]!.textContent!);
    expect(data["@context"]).toBe("https://schema.org");
    const types = data["@graph"].map((node: { "@type": string }) => node["@type"]);
    expect(types).toEqual(["Organization", "WebSite", "SoftwareApplication"]);
    // The catalog is switched off: no price announced as an offer.
    expect(JSON.stringify(data)).not.toMatch(/Offer|price/i);
    for (const claim of issuanceClaims) expect(JSON.stringify(data)).not.toMatch(claim);
  });

  it("serve a imagem de prévia como PNG do tamanho declarado e leve para os apps de mensagem", () => {
    const png = readFileSync(`apps/console/public${sharePreview.path}`);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    // IHDR: width and height, big-endian, right after the chunk header.
    expect(png.readUInt32BE(16)).toBe(sharePreview.width);
    expect(png.readUInt32BE(20)).toBe(sharePreview.height);
    // WhatsApp skips large preview images; 300 KB is the usual ceiling.
    expect(png.length).toBeLessThan(300 * 1024);
  });

  it("oferece a landing legível sem JavaScript, sem estilo inline e com links existentes", () => {
    const html = landing();
    const doc = parse(html);
    expect(doc.querySelectorAll("h1")).toHaveLength(1);
    expect(doc.querySelector("main")?.textContent?.length).toBeGreaterThan(500);
    expect(doc.querySelector("script")).toBeNull();
    // style-src in public/_headers: inline styles would be blocked by the CSP.
    expect(doc.querySelector("[style]")).toBeNull();
    expect(html).not.toMatch(/[\u2013\u2014]/);
    for (const anchor of doc.querySelectorAll("a[href^='/docs']")) {
      const url = new URL(anchor.getAttribute("href")!, "https://example.test");
      const slug = url.pathname.replace(/^\/docs\/?/, "").replace(/\.html$/, "") || "index";
      expect(slug in guides, url.pathname).toBe(true);
    }
  });

  // #422: the reform timeline has its own indexable guide; the landing section summarizes it and
  // links there. Neither promises the calculation of any tax.
  it("leva o resumo da Reforma Tributária ao guia próprio, sem prometer cálculo", () => {
    const section = parse(landing()).querySelector("#reforma");
    expect(section?.querySelector("a[href='/docs/reforma-tributaria']")).not.toBeNull();
    const guide = guides["reforma-tributaria"];
    expect(guide).toMatch(/^title: .*cronograma.*IBS e CBS/im);
    expect(guide).toMatch(/não calcula IBS, CBS, ICMS, ISS/);
    // What is left of ICMS and ISS, one row per year of the transition (ADCT art. 128).
    for (const [year, left] of [
      ["2029", "90%"],
      ["2030", "80%"],
      ["2031", "70%"],
      ["2032", "60%"],
    ])
      expect(guide).toMatch(new RegExp(`^\\| ${year} +\\| ${left} +\\|`, "m"));
    for (const text of [guide, section?.textContent ?? ""])
      expect(text).not.toMatch(/\b(calculamos|calcula automaticamente|cálculo automático)\b/i);
  });

  // #4: on a 390px phone, axe found four scroll regions out of the keyboard's reach
  // (scrollable-region-focusable). The four stations scroll sideways where the browser lacks
  // scroll-driven animations, so the track is a named tab stop; the proof lines wrap instead.
  it("deixa o teclado rolar a landing no telefone", () => {
    const track = parse(landing()).querySelector(".pipeline-track");
    expect(track?.getAttribute("tabindex")).toBe("0");
    expect(track?.getAttribute("aria-labelledby")).toBe("pipeline-title");
    const css = readFileSync("apps/console/src/site/landing/below.css", "utf8");
    const proof = /\.stack-card code \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(proof).not.toMatch(/overflow(?:-x)?:\s*(?:auto|scroll)/);
    expect(proof).not.toMatch(/white-space:\s*nowrap/);
  });

  // #705: under 960px the header links hide; a details menu carries the same ones, Docs
  // included, and opens without JavaScript. #757: the pricing section is one of them.
  it("leva aos links do cabeçalho por um menu que abre sem JavaScript no telefone", () => {
    const doc = parse(landing());
    const header = doc.querySelector("header")!;
    const links = (selector: string) =>
      Array.from(header.querySelectorAll(`${selector} a`)).map((a) => [
        a.textContent?.trim(),
        a.getAttribute("href"),
      ]);
    expect(links(".top-nav")).toContainEqual(["Docs", "/docs/"]);
    expect(links(".top-nav")).toContainEqual(["Planos", "#planos"]);
    expect(doc.querySelector("main section#planos")).not.toBeNull();
    expect(links("details.top-menu > nav.top-menu-panel")).toEqual(links(".top-nav"));
    expect(header.querySelector("details.top-menu > summary")?.getAttribute("aria-label")).toBe(
      "Menu",
    );
  });

  // #452: the phone layout lost "Entrar". Header, footer and the docs side menu
  // each keep a way to the login; m0.mjs checks the header in a 390px browser.
  it("leva ao login pelo cabeçalho e pelo rodapé da landing e pelo menu dos guias", () => {
    const doc = parse(landing());
    for (const area of ["header", "footer"]) {
      const login = Array.from(doc.querySelectorAll(`${area} a[href='/login']`));
      expect(
        login.map((a) => a.textContent?.trim()),
        area,
      ).toEqual(["Entrar"]);
    }
    expect(doc.querySelector(`header a[href='${taskEntryHref("importar")}']`)?.textContent).toBe(
      "Criar conta",
    );
    const links = baseOptions().links ?? [];
    const login = (on: string) =>
      links.some((link) => "url" in link && link.url === "/login" && link.on === on);
    expect(login("nav")).toBe(true);
    expect(login("menu")).toBe(true);
  });

  // #510, #33: every call to the sandbox enters by the signup and returns, through the login
  // redirect, to the console home with its task: "Importar XML" for the demo and the panel,
  // "Integrar meu sistema" for the API. No bare /signup is left.
  it("leva cada chamada ao sandbox ao cadastro com a tarefa correspondente", () => {
    const entry = taskEntryHref("importar");
    const api = taskEntryHref("integrar");
    const plan = destinationEntryHref("plano");
    expect(entry).toBe("/signup?redirect=%2Fconsole%3Ftarefa%3Dimportar");
    for (const [href, target] of [
      [entry, "/console?tarefa=importar"],
      [api, "/console?tarefa=integrar"],
      [plan, "/console?destino=plano"],
    ] as const) {
      const redirect = new URL(href, "https://example.test").searchParams.get("redirect");
      expect(safeRedirect(redirect)).toBe(target);
    }
    const doc = parse(landing());
    const signup = Array.from(doc.querySelectorAll("a[href^='/signup']"));
    expect(signup.map((a) => [a.textContent?.trim(), a.getAttribute("href")])).toEqual([
      ["Criar conta", entry],
      ["Experimentar com dados fictícios", entry],
      ["Experimentar com dados fictícios", entry],
      ["Começar pelo painel", entry],
      ["Começar pela API", api],
      // #758: the pricing call ends the signup in Uso e plano, not in the Início.
      ["Criar conta e escolher o plano", plan],
      ["Experimentar com dados fictícios", entry],
    ]);
  });

  // #33: the opening says the result before the contract, and the demo call says what it leads
  // to: fictitious data, no certificate, the example XML. Each capability carries its status
  // (available, simulated, planned) next to it, and what is not the first task comes after the
  // ways in, reachable from the coverage section and the footer.
  it("abre pelo resultado e pela demonstração, com o estado ao lado de cada capacidade", () => {
    const doc = parse(landing());
    const hero = doc.querySelector(".hero-copy")?.textContent ?? "";
    expect(hero).not.toMatch(/contrato|API|SDK|endpoint|JSON|idempot/i);
    const note = doc.getElementById(
      doc.querySelector(".hero .btn-primary")?.getAttribute("aria-describedby") ?? "",
    );
    expect(note?.textContent).toMatch(/Sem certificado/);
    const demo = doc.getElementById("demonstracao")?.textContent ?? "";
    expect(demo).toMatch(/fictíci/);
    expect(demo).toMatch(/nenhum certificado/i);
    expect(demo).toContain("Importar o XML de exemplo");
    expect(
      doc.querySelector("#demonstracao a[href='/examples/nfe-demonstracao.xml']"),
    ).not.toBeNull();
    for (const cell of doc.querySelectorAll(".bento-cell"))
      expect(
        cell.querySelector(".status"),
        cell.querySelector("h3")?.textContent ?? "",
      ).not.toBeNull();
    expect(doc.querySelector(".doc-nfse .status")?.textContent).toBe("Disponível");
    // NFC-e 65 (#540) and CT-e 57/67 (#560) are imported; only the MDF-e is still planned (#702).
    for (const cell of [".doc-nfce", ".doc-cte"]) {
      expect(doc.querySelector(`${cell} .status`)?.textContent, cell).toBe("Disponível");
      expect(doc.querySelector(`${cell} .bento-code`)?.textContent, cell).toMatch(/importação/);
    }
    expect(doc.querySelector(".doc-mdfe .status")?.textContent).toBe("Previsto");
    const needs = Array.from(
      doc.querySelectorAll(".needs-list div"),
      (row) => row.textContent ?? "",
    );
    // The issuance is real since 08/12/2026 (#6), per company, with the sandbox beside it.
    expect(needs.find((row) => /Emitir NFS-e/.test(row))).toMatch(
      /Disponível por empresa.*ativação da emissão real.*simulador/s,
    );
    // Capture in production also needs the Freecorps offer and a plan (PUBLIC.md, access
    // conditions), and every tag names its status in words, not only by its dot.
    const capture = needs.find((row) => /Capturar/.test(row));
    expect(capture).toMatch(/só como resumo/);
    // Since 09/12/2026 the organization picks its plan in the console (BILLING.md, #702).
    expect(capture).toMatch(/plano ativo.*Uso e plano/s);
    // Both per-company paths lead to their guides (#702).
    for (const [path, guide] of [
      ["Capturar", "/docs/captura-nfe"],
      ["Emitir NFS-e", "/docs/emitir-nfse"],
    ] as const) {
      const row = Array.from(doc.querySelectorAll(".needs-list div")).find((div) =>
        div.querySelector("dt")?.textContent?.includes(path),
      );
      expect(row?.querySelector(`dd a[href='${guide}']`), path).not.toBeNull();
    }
    for (const tag of doc.querySelectorAll(".status"))
      expect(tag.textContent).toMatch(/Disponível|Simulada|Previsto|Só consulta/);
    // The group of what is not the first task nests its headings under its own h2.
    const later = doc.getElementById("em-construcao");
    expect(later?.querySelector("h2")?.textContent).toMatch(/Em construção/);
    expect(later?.querySelectorAll("h2")).toHaveLength(1);
    expect(doc.getElementById("reforma")?.getAttribute("aria-labelledby")).toBe("reform-title");
    const order = Array.from(doc.querySelectorAll("main section[id], main > div[id]"), (s) => s.id);
    expect(order.slice(0, 2)).toEqual(["demonstracao", "produto"]);
    expect(order.indexOf("cobertura")).toBeLessThan(order.indexOf("caminhos"));
    for (const later of ["stripe", "reforma", "infra"])
      expect(order.indexOf(later)).toBeGreaterThan(order.indexOf("caminhos"));
    for (const area of [".needs", "footer"])
      expect(doc.querySelector(`${area} a[href='#em-construcao']`), area).not.toBeNull();
    // Captured NF-e may be a summary: no promise of the full XML, unlimited history or real issuance.
    const text = doc.body.textContent ?? "";
    expect(text).not.toMatch(
      /XML completo de (toda|cada) nota|(?<!promessa de )histórico ilimitado/i,
    );
  });

  // Since 03/11/2026 plans are sold by card only (docs/plataforma/BILLING.md).
  // The catalog and the annual term are on in production since 09/12/2026 (BILLING.md, #702):
  // the section leads to the console instead of saying the contracting has not opened.
  it("leva à contratação dos planos pelo painel", () => {
    const pricing = parse(landing()).getElementById("planos");
    const text = pricing?.textContent ?? "";
    expect(text).not.toMatch(/ainda não abriu|catálogo (está )?desligado/i);
    expect(text).toMatch(/Escolha o plano ao criar a conta/);
    expect(pricing?.querySelector("a.btn[href^='/signup']")?.textContent).toMatch(
      /escolher o plano/,
    );
    // Imports run in the sandbox; the Essencial's Production cap is on new notes (#708). The
    // Sandbox plan is the free test, not a column.
    const entry = pricing?.querySelector(".price-essencial")?.textContent ?? "";
    expect(entry).toContain("Importações por mês no sandbox100");
    expect(entry).toMatch(/Essencial\s*R\$ 50\s*por mês/);
    // Its annual, 12 months for the price of 10, is the catalog's (#720).
    expect(entry).toMatch(/ou R\$ 500 por ano/);
    expect(pricing?.querySelector(".price-gratuito")).toBeNull();
    expect(pricing?.textContent).toMatch(/plano Sandbox, o ambiente de teste, não tem custo/);
    expect(pricing?.querySelector(".price-terms")?.textContent).toMatch(
      /No Essencial, a importação e a captura da empresa em produção contam 100 notas novas por mês e, no limite, pausam/,
    );
  });

  // The landing's signature example has the shape the platform signs (#702): milliseconds, the
  // secret version and the HMAC. Only the MAC fails, because the example is not a real delivery.
  it("mostra a assinatura de webhook no formato que o validador aceita", async () => {
    const doc = parse(landing());
    const shown = Array.from(
      doc.querySelectorAll("code, .replay-hook .sub"),
      (el) => el.textContent?.match(/x-fnfe-signature: (t=\S+)/)?.[1],
    ).filter(Boolean);
    expect(shown).toEqual([signatureExample, signatureExample]);
    const timestamp = Number(/^t=(\d+);/.exec(signatureExample)![1]);
    const verification = await verifyWebhook({
      body: new TextEncoder().encode("{}"),
      headers: {
        "x-fnfe-event-id": "evt_exemplo",
        "x-fnfe-delivery-id": "dlv_exemplo",
        "x-fnfe-resource-version": "1",
        "x-fnfe-webhook-version": "1",
        "x-fnfe-signature": signatureExample,
      },
      secrets: [{ version: 1, secret: "segredo-ficticio" }],
      now: timestamp,
    });
    expect(verification).toEqual({ ok: false, code: "SIGNATURE_INVALID" });
  });

  it("anuncia na landing só o cartão como forma de pagamento", () => {
    const terms = parse(landing()).querySelector(".price-terms")?.textContent ?? "";
    expect(terms).toContain("Cartão pelo Stripe");
    expect(terms).not.toMatch(/\bPix\b/);
  });

  // "Sem multa" is true for not renewing, but rescinding an annual plan refunds the paid amount
  // minus the used months at the full monthly price (termos de uso, seção 5A), so the landing
  // says that beside it (#4).
  it("ao lado do cancelamento sem multa, diz como a rescisão do anual devolve", () => {
    const terms = parse(landing()).querySelector(".price-terms")?.textContent ?? "";
    expect(terms).toContain("Cancelamento sem multa");
    expect(terms).toMatch(/Rescindir o anual devolve o pago menos os meses usados, a preço mensal/);
  });

  // The landing announces only accepted coverage (docs/plataforma/PUBLIC.md, decision
  // of 18/10/2026). Text, figure labels and code samples all count as claims.
  it("anuncia na landing só a cobertura aceita", () => {
    const doc = parse(landing());
    const read = (root: ParentNode) =>
      [
        root.textContent ?? "",
        ...Array.from(root.querySelectorAll("[aria-label]"), (el) => el.getAttribute("aria-label")),
      ].join("\n");
    // Models outside the offer may only show up in their own bento cell, marked as planned, or in
    // a sentence that says they are planned. NFC-e and CT-e are imported since #540 and #560.
    const planned = /\bMDF-e\b/;
    for (const cell of doc.querySelectorAll(".bento-cell")) {
      if (!planned.test(cell.querySelector("h3")?.textContent ?? "")) continue;
      expect(read(cell), cell.querySelector("h3")?.textContent ?? "").toMatch(/previsto/i);
      cell.remove();
    }
    const text = read(doc.body);
    for (const sentence of text.split(/(?<=\.)\s+/).filter((s) => planned.test(s)))
      expect(sentence).toMatch(/previsto/i);
    for (const claim of [
      /\d\.\d{3} (prefeituras|municípios|jeitos)/i,
      /\b5\.?570\b/,
      /\b27 (SEFAZ|UFs?|unidades federativas)\b/i,
      /todas? as SEFAZ|todos os estados/i,
      /modelos de documento/i,
      /todo modelo fiscal/i,
      /nota autorizada|NFS-e autorizada|a nota já saiu/i,
      /pronto para a reforma/i,
      /"production"|X-Environment: production/,
      /createIssuance|\/v1\/issuances/,
      /emita a primeira nota/i,
      /produção (liberada|quando)/i,
      /ver no GitHub|o código é seu/i,
      /backup|a cada 12 horas|\bSLA\b/i,
      /sandbox em minutos|sem janela de falha/i,
      /que a SEFAZ autorizou|a qualquer momento/i,
    ])
      expect(text).not.toMatch(claim);
    // Capture (#427, wording approved by the maintainer on 26/10/2026): real, company by company,
    // turned on by the company in the console and without manifestation; never offered as
    // generally available. Every sentence that mentions it names the company, and production
    // appears only for the capture or the issuance (#6). Figure captions (the intake's "CAPTURA" slot) are drawings.
    const prose = doc.body.cloneNode(true) as HTMLElement;
    for (const svg of prose.querySelectorAll("svg")) svg.remove();
    const sentences = Array.from(prose.querySelectorAll("p, li, dt, dd, h1, h2, h3, figcaption"))
      .filter((el) => el.tagName !== "LI" || !el.querySelector("p, h3"))
      .flatMap((el) => (el.textContent ?? "").split(/(?<=[.:])\s+/));
    const capture = sentences.filter((sentence) => /captur/i.test(sentence));
    expect(capture.length).toBeGreaterThan(0);
    for (const sentence of capture) expect(sentence).toMatch(/empresa/);
    for (const sentence of sentences.filter((s) => /produção/i.test(s)))
      expect(sentence).toMatch(
        /(captur|emiss|NFS-e).*(empresa|teste)|(empresa|teste).*(captur|emiss|NFS-e)/is,
      );
    expect(text).toMatch(/sem manifestação/);
    expect(text).toMatch(/empresa piloto, em 22\/10\/2026/);
    const cloud = Array.from(
      doc.querySelectorAll("#infra .infra-compare article:first-child li"),
      (li) => li.textContent,
    );
    expect(cloud).toContain("Captura de NF-e em produção para a empresa que a ativa");
    expect(cloud).toContain("Emissão de NFS-e em produção para a empresa que a ativa");
    // The issuance is real since 08/12/2026 (#6), per company, with the sandbox beside it.
    const stats = Array.from(doc.querySelectorAll("#cobertura .stats div"), (row) =>
      Array.from(row.children, (cell) => cell.textContent),
    );
    // Two production NFS-e so far, both tests: 08/12 by the console and 09/12 by the API (ACCEPTANCE.md).
    expect(stats).toContainEqual(["NFS-e de teste em produção, canceladas", "2"]);
    expect(stats).toContainEqual(["modelos importados", "4"]);
    expect(text).toMatch(/autorizada e cancelada pela Sefin Nacional em 08\/12\/2026/);
    for (const claim of [
      /(disponível|aberta|liberada) para (todas as empresas|qualquer empresa|todos)/i,
      /disponibilidade geral|já disponível|lançamento|lançad[ao]/i,
      /manifestação automática|manifesta por você|manifestamos/i,
      /captura (de|das?) (NFS-e|NFC-e|CT-e)/i,
      ...issuanceClaims,
    ])
      expect(text).not.toMatch(claim);
    // The SDK is on npm since 01/11/2026 (#83), and the repository is public since 03/11/2026
    // (#267): the landing links it without the private label and never calls it private.
    expect(text).toMatch(/SDK TypeScript, publicado no npm/);
    expect(text).not.toMatch(/tarball privado/);
    expect(text).not.toMatch(repositoryPrivate);
    const repositoryLinks = Array.from(doc.querySelectorAll("a[href^='https://github.com/']"));
    expect(repositoryLinks.length).toBeGreaterThan(0);
    for (const link of repositoryLinks) expect(link.textContent).not.toMatch(/privad/i);
  });

  // The repository is public since 03/11/2026 (PUBLIC.md, #267): the guides link it and show the
  // clone as a working command, with no Callout or phrase saying it is private, and the guides' top
  // bar labels it "GitHub". The packages went to npm on 01/11/2026 (#83): no guide says they are
  // not there. `@freecorps/contracts` stays private on npm; that is a package, not the repository.
  it("apresenta nos guias o repositório público, sem condição de acesso", () => {
    for (const [name, source] of Object.entries(guides)) {
      expect(source, `${name}.mdx diz que um pacote publicado não está no npm`).not.toMatch(
        /ainda não (?:está |estão )?(?:publicad[oa]s? )?no npm/,
      );
      expect(source, `${name}.mdx diz que o repositório é privado`).not.toMatch(repositoryPrivate);
      expect(source, `${name}.mdx condiciona o repositório num Callout`).not.toMatch(
        /<Callout[^>]*title="[^"]*privad/i,
      );
    }
    // The clone and the repository link stay in the installation guide, now unconditioned.
    expect(guides.instalacao).toContain(
      "git clone https://github.com/freecorps/freecorpsNFE.git fiscal",
    );
    expect(guides.instalacao).toContain("](https://github.com/freecorps/freecorpsNFE)");
    expect(guides.licencas).toContain(
      "](https://github.com/freecorps/freecorpsNFE/blob/main/LICENSE)",
    );
    const github = (baseOptions().links ?? []).filter(
      (link) => "url" in link && link.url?.startsWith("https://github.com/"),
    );
    expect(github).toHaveLength(1);
    for (const link of github) {
      expect(link.type ?? "main").toBe("main");
      expect("text" in link && link.text).toBe("GitHub");
    }
    expect(baseOptions().githubUrl).toBeUndefined();
  });

  // The SDK is `@freecorps/freecorpsnfe-sdk` on npm since 03/11/2026 (#73); `@freecorps/sdk` is
  // deprecated there. Whatever tells someone how to install or import it uses the current name;
  // the old one may still appear as history ("antes `@freecorps/sdk`").
  it("ensina a instalar e importar o SDK pelo nome publicado", () => {
    const sources = {
      ...guides,
      "README.md": readFileSync("README.md", "utf8"),
      "packages/sdk/README.md": readFileSync("packages/sdk/README.md", "utf8"),
      "docs/v1.0/SDK.md": readFileSync("docs/v1.0/SDK.md", "utf8"),
      landing: landing(),
    };
    for (const [name, source] of Object.entries(sources))
      expect(source, `${name} instala ou importa o SDK pelo nome antigo`).not.toMatch(
        /(?:npm (?:install|i)|bun add|pnpm add|yarn add|from (?:["']|&quot;|&#x27;))\s*@freecorps\/sdk\b/,
      );
    expect(sources["README.md"]).toContain("npm install @freecorps/freecorpsnfe-sdk");
  });

  // #4: the per-resource methods (#149) came with an SDK version npm does not have yet. The
  // landing panel and the downloadable examples are copied as is, so they use `call`; a guide
  // that shows the methods names the version they need. The check lapses once published.json records that version.
  it("não ensina pelo npm métodos de uma versão do SDK ainda não publicada", () => {
    const local = JSON.parse(readFileSync("packages/sdk/package.json", "utf8")).version as string;
    const published = JSON.parse(readFileSync("packages/sdk/published.json", "utf8")).published
      .version as string;
    if (local === published) return;
    const resourceMethod = /\b(?:client|fiscal)\.[a-z]+\.[a-zA-Z]+\(/;
    expect(landing()).not.toMatch(resourceMethod);
    // The downloadable examples run as is after `npm install`: no method of the newer version.
    // scripts/contracts/examples-published-sdk.test.ts compiles them against the published types.
    for (const example of ["examples/quickstart.ts", "examples/nfse-issuance.ts"])
      expect(readFileSync(example, "utf8"), example).not.toMatch(resourceMethod);
    const sources = {
      ...guides,
      "README.md": readFileSync("README.md", "utf8"),
      "docs/v1.0/SDK.md": readFileSync("docs/v1.0/SDK.md", "utf8"),
    };
    for (const [name, source] of Object.entries(sources))
      if (resourceMethod.test(source))
        expect(source, `${name} usa métodos da ${local} sem dizer a versão`).toContain(
          `${local}, ainda`,
        );
  });

  // #519: the general help channel and the access conditions have one owner page, reached from
  // the docs entry, the landing footer and the error guidance. It repeats only recorded decisions
  // (PUBLIC.md, "Ajuda e condições de acesso"): no price, response time or permanent free use, and
  // privacy and security keep their own addresses.
  it("publica ajuda e condições de acesso só com o que foi decidido", () => {
    const help = guides.ajuda!;
    for (const address of ["suporte", "privacidade", "seguranca"])
      expect(help).toContain(`(mailto:${address}@nfe.freecorps.com.br)`);
    expect(help).toMatch(/`code`[^\n]*`requestId`/);
    // The warning names each item the message must not carry.
    const warning = /<Callout[^>]*title="Não envie dados sensíveis">([\s\S]*?)<\/Callout>/.exec(
      help,
    );
    expect(warning).not.toBeNull();
    for (const item of ["XML", "certificado A1", "senha", "chave de API", "dados fiscais"])
      expect(warning![1], item).toContain(item);
    // The terms of use and the privacy policy are published (#428): the page links the public
    // texts and no longer calls them drafts.
    expect(help).toContain("[termos de uso](/termos)");
    expect(help).toContain("[política de privacidade](/privacidade)");
    expect(help).not.toMatch(/rascunhos, sem vigência/);
    // First response: no deadline (maintainer's decision of 27/10/2026, suporte-email.md).
    expect(help).toContain("Respondemos assim que possível, sem prazo garantido.");
    // The catalog is on in production since 09/12/2026 (BILLING.md, #35): the organization
    // activates its plan in the console, and the plan errors elsewhere link to the help section
    // that says how (#704). The prices stay on the landing, the page that owns them.
    expect(help).toContain("](/#planos)");
    expect(help).toMatch(/ativa o plano em <Ui>Uso e plano<\/Ui>/);
    expect(guides["captura-nfe"]).toMatch(/\[ativa o plano\]\(\/docs\/ajuda#planos\)/);
    expect(guides.contrato).toMatch(/\[ativar um plano maior\]\(\/docs\/ajuda#planos\)/);
    for (const [name, source] of Object.entries(guides))
      expect(source, name).not.toMatch(
        /catálogo (de planos )?está desligado|atribuído pela Freecorps|solicitar o plano à Freecorps/,
      );
    for (const claim of [
      /R\$\s?\d/,
      /\d+\s*(dias? úteis|horas? úteis|dias? corridos)/i,
      /gratuito permanente|grátis para sempre|sem custo para sempre/i,
      /responde(mos)? em até/i,
    ])
      expect(help).not.toMatch(claim);
    // The limits live in the contract; the help page links there instead of copying them.
    expect(help).not.toMatch(/\d+ por minuto/);
    expect(help).toContain("](/docs/contrato#limites)");
    const meta = JSON.parse(readFileSync(join(content, "meta.json"), "utf8")).pages as string[];
    expect(meta.indexOf("ajuda")).toBeGreaterThan(meta.indexOf("---Começar---"));
    expect(meta.indexOf("ajuda")).toBeLessThan(meta.indexOf("---Guias---"));
    expect(guides.index).toContain("](/docs/ajuda)");
    expect(parse(landing()).querySelector("footer a[href='/docs/ajuda']")?.textContent).toBe(
      "Ajuda e condições de acesso",
    );
    for (const guide of ["contrato", "primeira-chamada", "importar-pelo-painel"])
      expect(guides[guide], guide).toContain("](/docs/ajuda#pedir-ajuda)");
    // The Personalizado card names the same channel and opens it in one click (#760).
    expect(
      parse(landing()).querySelector(".price-custom a[href='mailto:suporte@nfe.freecorps.com.br']")
        ?.textContent,
    ).toBe("suporte@nfe.freecorps.com.br");
    // Only the help page names the support address; the other guides link to it.
    for (const [name, source] of Object.entries(guides))
      if (name !== "ajuda") expect(source, name).not.toContain("suporte@");
  });

  // One explanation per term people search before looking for a tool (#424): each page has its own
  // title and description, sits in its own navigation group, uses the synthetic example note and
  // leads to a page of the product.
  it("explica os termos pesquisados com exemplo fictício e caminho para o produto", () => {
    const terms = ["chave-de-acesso", "danfe", "xml-nfe-modelo-55", "nfe-e-nfse"];
    const meta = JSON.parse(readFileSync(join(content, "meta.json"), "utf8")).pages as string[];
    const group = meta.indexOf("---Termos fiscais---");
    expect(group).toBeGreaterThan(-1);
    const demo = readFileSync("apps/console/public/examples/nfe-demonstracao.xml", "utf8");
    const demoKey = /<infNFe Id="NFe([0-9A-Z]{44})"/.exec(demo)![1]!;
    expect(validateAccessKey(demoKey).ok).toBe(true);
    const product = /\]\(\/docs\/(importar-pelo-painel|consultar-danfe|captura-nfe|emitir-nfse)\b/;
    for (const term of terms) {
      expect(term in guides, term).toBe(true);
      const source = guides[term]!;
      expect(meta.indexOf(term), term).toBeGreaterThan(group);
      expect(source, term).toMatch(/^title: .{10,70}$/m);
      expect(source, term).toMatch(/^description: .{80,}$/m);
      expect(source, term).toContain(`href="${taskEntryHref("importar")}"`);
      expect(source, term).toMatch(product);
      // Every access key a term page shows is the example note's, with a valid check digit.
      for (const [key] of source.matchAll(/(?:[0-9A-Z]{4} ){10}[0-9A-Z]{4}|[0-9A-Z]{44}/g))
        expect(key.replaceAll(" ", ""), term).toBe(demoKey);
      for (const other of terms)
        if (other !== term) expect(source, `${term} → ${other}`).toContain(`](/docs/${other})`);
    }
    // The example is shown in groups of four, as on the DANFE.
    expect(guides["chave-de-acesso"]).toContain(demoKey.match(/.{4}/g)!.join(" "));
    // Search results show title and description: no two guides share either.
    for (const field of ["title", "description"]) {
      const values = Object.values(guides).map(
        (source) => new RegExp(`^${field}: (.+)$`, "m").exec(source)?.[1],
      );
      expect(new Set(values).size, field).toBe(values.length);
    }
    expect(guides["consultar-danfe"]).toContain("](/docs/chave-de-acesso)");
  });

  // remark-llms copies MDX text as is, so a formatter's {" "} would leak into the .md and llms files.
  it("escreve os guias sem espaços JSX que vazam para o Markdown", () => {
    for (const [name, source] of Object.entries(guides))
      expect(source, name).not.toContain('{" "}');
  });

  // The guides follow the same capture wording as the landing (PUBLIC.md, #427), and the capture
  // guide covers the codes a production capture shows.
  it("descreve nos guias a captura fiscal real, por empresa e sem disponibilidade geral", () => {
    for (const [name, source] of Object.entries(guides)) {
      for (const claim of [
        /ainda não capturou|transporte fiscal desligado|captura de um documento real ainda/i,
        /^\|\s*Captura[^\n]*\|\s*Em construção\s*\|$/im,
        /(disponível|aberta|liberada) para (todas as empresas|qualquer empresa|todos)/i,
        /disponibilidade geral|já disponível/i,
        /manifesta (por você|automaticamente)|registra a Ciência da Operação por/i,
        ...issuanceClaims,
      ])
        expect(source, name).not.toMatch(claim);
    }
    const guide = guides["captura-nfe"]!;
    expect(guide).toMatch(/empresa piloto, em\s+22\/10\/2026/);
    // Accepting a gap's loss is the owner's, with a reason, for console and integration captures
    // alike (#442, owner's decision of 26/10/2026); it is no longer "in decision".
    expect(guide).not.toMatch(/em decisão/i);
    expect(guide).toMatch(/só o Proprietário/);
    expect(guide).toMatch(/motivo/);
    for (const code of [
      "SOURCE_COOLDOWN",
      "CAPTURE_FISCAL_DENIED",
      "CAPTURE_RELEASE_WITHDRAWN",
      "CAPTURE_FISCAL_HALTED",
      "RECONCILIATION_UNAVAILABLE",
      "QUOTA_EXCEEDED",
    ])
      expect(guide, code).toContain(`\`${code}\``);
    expect(guides.index).toMatch(/\[captura de NF-e\]\(\/docs\/captura-nfe\)/);
  });

  it("serve a home com a própria folha de estilo, montada das seções e figuras", () => {
    const shell = readFileSync("apps/console/index.html", "utf8");
    const page = publicSitePlugin("").transformIndexHtml(shell, home);
    expect(page).toContain('href="/landing.css"');
    // The landing does not load the panel's theme script (#574).
    expect(page).not.toContain("theme.js");
    // The build links the copy named by its content, under the immutable /assets/.
    const plugin = publicSitePlugin("");
    plugin.configResolved({ command: "build" });
    const built = plugin.transformIndexHtml(shell, home);
    const [critical, below] = landingStylesheets();
    expect(critical!.fileName).toMatch(/^assets\/landing-[\w-]{8}\.css$/);
    expect(below!.fileName).toMatch(/^assets\/landing-below-[\w-]{8}\.css$/);
    for (const { fileName, source } of [critical!, below!]) {
      expect(built).toContain(`href="/${fileName}"`);
      expect(source).not.toMatch(/url\(\/(fonts|landing)\//);
    }
    expect(built).not.toMatch(/"\/landing(?:-below)?\.css"/);
    expect(critical!.source).toMatch(/url\(\/assets\/geist-latin-400-normal-[\w-]{8}\.woff2\)/);
    expect(critical!.source).toMatch(/url\(\/assets\/hero-field-[\w-]{8}\.png\)/);
    // The head's preloads ask for the same hashed copies the stylesheet cites, not the fixed
    // addresses, or the browser would download each file twice (#575).
    const preloads = Array.from(parse(built).head.querySelectorAll('link[rel="preload"]'), (link) =>
      link.getAttribute("href"),
    );
    expect(preloads).toHaveLength(3);
    for (const href of preloads) expect(critical!.source).toContain(`url(${href})`);
    expect(() => plugin.transformIndexHtml(shell.replace("/landing.css", "/x.css"), home)).toThrow(
      /sem a folha/,
    );
    // A preload whose attributes the swap does not recognize stops the build.
    const reordered = shell.replace(
      '<link rel="preload" href="/landing/hero-field.png" as="image"',
      '<link as="image" href="/landing/hero-field.png" rel="preload"',
    );
    expect(reordered).not.toBe(shell);
    expect(() => plugin.transformIndexHtml(reordered, home)).toThrow(/Preload sem a cópia/);
    expect(page).toContain("data-landing");
    const blocking = landingSheets["landing.css"]();
    const later = landingSheets["landing-below.css"]();
    expect(blocking).toContain(".landing {");
    expect(blocking).toContain("/* figures/plant.css */");
    expect(later).toContain("/* sections/coverage.css */");
    expect(later).toContain("/* figures/intake.css */");
    expect(later).not.toContain("/* figures/plant.css */");
    for (const css of [blocking, later]) expect(css).not.toMatch(/@import/);
  });

  // #575: the head waits only for what the hero paints with (its stylesheet, the poster and
  // the two Geist weights); the rest of the styles arrive after the hero, without blocking it.
  it("bloqueia a primeira pintura só com o estilo do cabeçalho e do hero", () => {
    const shell = readFileSync("apps/console/index.html", "utf8");
    const doc = parse(publicSitePlugin("").transformIndexHtml(shell, home));
    expect(
      Array.from(doc.head.querySelectorAll('link[rel="stylesheet"]'), (l) =>
        l.getAttribute("href"),
      ),
    ).toEqual(["/landing.css"]);
    const preloads = Array.from(doc.head.querySelectorAll('link[rel="preload"]'), (link) => ({
      href: link.getAttribute("href"),
      as: link.getAttribute("as"),
      cors: link.hasAttribute("crossorigin"),
    }));
    expect(preloads).toEqual([
      { href: "/landing/hero-field.png", as: "image", cors: false },
      { href: "/fonts/geist-latin-400-normal.woff2", as: "font", cors: true },
      { href: "/fonts/geist-latin-600-normal.woff2", as: "font", cors: true },
    ]);
    const critical = landingSheets["landing.css"]();
    for (const { href } of preloads) expect(critical).toContain(`url(${href})`);
    const below = doc.body.querySelector('link[rel="stylesheet"][href="/landing-below.css"]');
    expect(below?.previousElementSibling?.classList.contains("hero")).toBe(true);
    expect(doc.body.querySelectorAll('link[rel="stylesheet"]')).toHaveLength(1);
    // No rule of the later stylesheet, inside a media query or not, reaches the header or the
    // hero: one that did would restyle them after the first paint. Each selector runs on the
    // rendered page, its pseudo-elements and state pseudo-classes taken off; .js stands for
    // the class client.ts adds, and is-live the class it puts on a figure on screen. An
    // invalid selector throws, so no rule is skipped in silence.
    doc.querySelector("[data-landing]")?.classList.add("js");
    for (const svg of doc.querySelectorAll("svg.iso, svg.map")) svg.classList.add("is-live");
    const above = new Set(doc.querySelectorAll("header.top, header.top *, .hero, .hero *"));
    expect(above.size).toBeGreaterThan(100);
    const selectors = (
      landingSheets["landing-below.css"]()
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "")
        .replace(/@(?:property|font-face)[^{]*\{[^{}]*\}/g, "")
        // Media and support conditions open a block of rules; only their selectors count.
        .replace(/@(?:media|supports)[^{]*\{/g, "{")
        .match(/[^{};]+(?=\{)/g) ?? []
    )
      .flatMap((list) => list.split(/,(?![^(]*\))/))
      .map((selector) =>
        selector
          .replace(/::?(?:before|after|placeholder|marker|selection)\b/g, "")
          .replace(/:(?:hover|focus-visible|focus-within|focus|active|visited)\b/g, "")
          .trim(),
      )
      .filter(Boolean);
    expect(selectors.length).toBeGreaterThan(500);
    const reaching = selectors.filter((selector) =>
      Array.from(doc.querySelectorAll(selector)).some((el) => above.has(el)),
    );
    expect(reaching).toEqual([]);
  });

  // #575: the hero figure ran 22 endless animations over blurred SVG, on phones too.
  it("roda a figura do hero por ciclos contados e para, sem animar com movimento reduzido", () => {
    const css = readFileSync("apps/console/src/site/landing/figures/plant.css", "utf8");
    expect(css).not.toMatch(/\binfinite\b/);
    const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference)"));
    const animations = motion.match(/animation: plant-[\w-]+ [^;]+;/g) ?? [];
    expect(animations).toHaveLength(22);
    for (const animation of animations)
      expect(animation).toMatch(/ var\(--plant-(?:cycles|flows)\) forwards;$/);
    // Outside the no-preference blocks no rule animates the figure.
    const still = css.split(/@media \(prefers-reduced-motion: no-preference\)[^{]*\{/)[0];
    expect(still).not.toMatch(/animation:/);
    expect(css).toMatch(
      /\(max-width: 640px\),\s*\(prefers-reduced-motion: no-preference\) and \(pointer: coarse\) \{\s*\.fig-plant \{\s*--plant-cycles: 1;\s*--plant-flows: 8;/,
    );
  });

  // #695: cor, traço e visibilidade animados repintavam as figuras a cada quadro.
  it("anima as figuras do pipeline e da grade só com transform e opacidade", () => {
    const figures = [
      "intake",
      "validator",
      "transmitter",
      "delivery",
      "crate",
      "register",
      "desk",
      "truck",
      "manifest",
      "city-hall",
    ];
    for (const figure of figures) {
      const css = readFileSync(`apps/console/src/site/landing/figures/${figure}.css`, "utf8");
      const keyframes = [...css.matchAll(/@keyframes ([\w-]+) \{([\s\S]*?)\n\}/g)];
      expect(keyframes.length, figure).toBeGreaterThan(0);
      for (const [, name, body] of keyframes) {
        const properties = new Set([...body!.matchAll(/^\s+([\w-]+):/gm)].map((m) => m[1]));
        properties.delete("animation-timing-function");
        for (const property of properties)
          expect(["transform", "opacity"], `${name}: ${property}`).toContain(property);
      }
      // Sem preferência declarada por movimento, nenhuma regra anima a figura.
      const still = css.split(/@media \(prefers-reduced-motion: no-preference\)[^{]*\{/)[0];
      expect(still, figure).not.toMatch(/animation(?:-name)?:/);
    }
  });

  it("afina o traço da faixa acesa do transmissor pela escala da corrida", () => {
    const doc = parse(landing());
    const leg = doc.querySelector("#transmitter-lane-0")?.parentElement;
    const scale = leg?.getAttribute("transform")?.match(/scale\(([\d.]+)\)/)?.[1];
    const css = readFileSync("apps/console/src/site/landing/figures/transmitter.css", "utf8");
    const divisor = css.match(/\.lane-dash \{[^}]*calc\(var\(--hair\) \* 1\.4 \/ ([\d.]+)\)/)?.[1];
    expect(scale).toBeTruthy();
    expect(divisor).toBeTruthy();
    expect(Number(scale)).toBeCloseTo(Number(divisor), 3);
  });

  it("anda o pipeline fixado só com propriedades que o compositor anima", () => {
    const css = readFileSync("apps/console/src/site/landing/below.css", "utf8");
    // A custom property animated by scroll restyles every element that reads it each frame.
    expect(css).not.toMatch(/@property/);
    const start = css.indexOf("@supports (animation-timeline: view())", css.indexOf(".pipeline {"));
    const pinned = css.slice(start, css.indexOf("/* Documents bento"));
    const names = new Set(
      [...pinned.matchAll(/animation(?:-name)?: ([\w-]+)/g)]
        .map((match) => match[1]!)
        .filter((name) => name !== "none"),
    );
    // The last four are the unpinned version for phones: the swiped track and the terms.
    expect([...names].sort()).toEqual(
      [
        "gather",
        "light-up",
        "station-swipe",
        "station-swipe-figure",
        "pipe-in",
        "pipe-out",
        "rail-fill",
        "station-arrive",
        "station-develop",
        "station-glow",
        "station-leave",
        "station-visit",
        "walk",
      ].sort(),
    );
    for (const name of names) {
      const body = css.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`))?.[1];
      expect(body, name).toBeTruthy();
      const properties = new Set([...body!.matchAll(/^\s+([\w-]+):/gm)].map((match) => match[1]));
      properties.delete("animation-timing-function");
      for (const property of properties)
        expect(["transform", "opacity", "scale", "filter"], `${name}: ${property}`).toContain(
          property,
        );
    }
    // Only motion-tolerant readers on wide screens get the pinned walk.
    expect(pinned).toMatch(
      /^@supports \(animation-timeline: view\(\)\) \{\s*@media \(prefers-reduced-motion: no-preference\) and \(min-width: 821px\)/,
    );
  });

  it("só o trilho lê --reached", () => {
    // client.ts sets --reached on the rail alone: set on the section, the inherited property
    // restyled every part of every figure at each station change (#751). A reader outside the
    // rail would silently get the default.
    const css = readFileSync("apps/console/src/site/landing/below.css", "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const readers = [...css.matchAll(/([^{}]+)\{[^}]*var\(--reached/g)].map((m) => m[1]!.trim());
    expect(readers.length).toBeGreaterThan(0);
    for (const selector of readers) expect(selector).toMatch(/^\.pipeline-rail\b/);
  });

  it("mantém no trilho o nome de cada estação e acende a estação pela rolagem lateral no celular", () => {
    const doc = parse(landing());
    const stations = Array.from(doc.querySelectorAll(".station .station-name"), (name) =>
      name.textContent!.replace(/^\d+/, "").trim(),
    );
    expect(stations).toHaveLength(4);
    // O celular esconde o nome à vista; ele continua no botão para o leitor de tela.
    expect(
      Array.from(doc.querySelectorAll(".pipeline-rail button"), (button) => ({
        station: button.getAttribute("data-station"),
        name: button.querySelector(".rail-name")?.textContent,
      })),
    ).toEqual(stations.map((name, i) => ({ station: String(i), name })));
    const css = readFileSync("apps/console/src/site/landing/below.css", "utf8");
    const phones = css.slice(css.indexOf("@media (max-width: 820px) {\n  /* The rail closes"));
    const hidden = phones.match(/\.rail-name \{([^}]*)\}/)?.[1];
    expect(hidden).toMatch(/clip-path: inset\(50%\)/);
    expect(hidden).not.toMatch(/display: none|visibility: hidden/);
    expect(phones).toMatch(/\.pipeline-rail button \{[^}]*width: 44px;\s*height: 44px;/);
    // Sem fixar a seção, a estação acende pela entrada e saída no próprio carrossel.
    expect(phones).toMatch(
      /@supports \(animation-timeline: view\(\)\) \{\s*@media \(prefers-reduced-motion: no-preference\) and \(max-width: 820px\)/,
    );
    expect(phones).toMatch(
      /\.station \{\s*animation: station-swipe linear both;\s*animation-timeline: view\(inline\);/,
    );
    for (const name of ["station-swipe", "station-swipe-figure"]) {
      const body = css.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`))?.[1];
      expect(body, name).toMatch(/entry 0% \{[\s\S]*entry 100%,\s*exit 0% \{[\s\S]*exit 100% \{/);
    }
  });

  it("deriva todas as operações e escopos do contrato versionado", () => {
    const rows = Array.from(
      contract(Operations).querySelectorAll('[aria-label="Operações REST"] tbody tr'),
      (row) => row.textContent,
    );
    const operations = Object.entries(api.paths).flatMap(([path, methods]) =>
      Object.entries(methods as Record<string, { operationId: string; "x-scope": string }>).map(
        ([method, op]) => ({ path, method, op }),
      ),
    );
    expect(rows).toHaveLength(operations.length);
    for (const { path, method, op } of operations)
      expect(
        rows.some(
          (row) =>
            row?.includes(`${method.toUpperCase()} ${path}`) &&
            row.includes(op.operationId) &&
            row.includes(String(op["x-scope"])),
        ),
      ).toBe(true);
  });

  it("lista códigos de erro, status, ambientes e eventos do contrato", () => {
    const codes: string[] = api.components.schemas.Error.properties.error.properties.code.enum;
    const rows = Array.from(
      contract(ErrorCodes).querySelectorAll('[aria-label="Códigos de erro"] tbody tr'),
      (row) => Array.from(row.querySelectorAll("td"), (cell) => cell.textContent ?? ""),
    );
    expect(rows.map(([code]) => code)).toEqual(codes);
    for (const [code, status, retryable, meaning] of rows) {
      expect(status, code).toBe(String(publicErrorStatus[code as keyof typeof publicErrorStatus]));
      // The "Repetível" column is what the API answers in `retryable` (lib/publicErrors.ts).
      expect(retryable, code).toBe(
        (retryablePublicErrors as readonly string[]).includes(code!) ? "sim" : "não",
      );
      expect(meaning?.length, code).toBeGreaterThan(10);
    }
    const reasons = Array.from(
      contract(ErrorReasons).querySelectorAll('[aria-label="Causas de erro"] tbody tr'),
      (row) => Array.from(row.querySelectorAll("td"), (cell) => cell.textContent ?? ""),
    );
    expect(reasons.map(([reason]) => reason)).toEqual(
      api.components.schemas.Error.properties.error.properties.reason.enum,
    );
    for (const [reason, meaning] of reasons) expect(meaning?.length, reason).toBeGreaterThan(10);
    const data = contractData();
    expect(data.environments).toEqual(expect.arrayContaining(["sandbox", "production"]));
    expect(data.events).toEqual([...webhookEvents]);
    // The contract and webhook pages render these lists through their MDX components.
    for (const component of [
      "<Environments />",
      "<ErrorCodes />",
      "<ErrorReasons />",
      "<Operations />",
    ])
      expect(guides.contrato).toContain(component);
    expect(guides.webhooks).toContain("<WebhookEvents />");
  });

  it("cita nos guias apenas operações do contrato e declara as páginas que o leem", () => {
    const ids = new Set(
      Object.values(api.paths).flatMap((methods) =>
        Object.values(methods as Record<string, { operationId: string }>).map(
          (op) => op.operationId,
        ),
      ),
    );
    const components =
      /<(Op|Environments|WebhookEvents|PageRange|Tolerance|ContractVersion|ErrorCodes|ErrorReasons|Operations)\b/;
    for (const [name, source] of Object.entries(guides)) {
      for (const [, id] of source.matchAll(/<Op id="([^"]+)"/g))
        expect(ids.has(id!), `${name}: ${id}`).toBe(true);
      if (components.test(source)) expect(source, name).toMatch(/^contract: true$/m);
    }
  });

  it("escreve os guias sem travessões e com links internos existentes", () => {
    for (const [name, source] of Object.entries(guides)) {
      expect(source, name).not.toMatch(/[\u2013\u2014]/);
      for (const [, path, hash] of source.matchAll(
        /\]\(\/docs\/?([a-z0-9/-]*)(?:#([a-z0-9-]+))?\)/g,
      )) {
        if (path!.startsWith("api/")) {
          expect(apiPages.has(path!.slice(4)), `${name}: /docs/${path}`).toBe(true);
          continue;
        }
        const target = path || "index";
        expect(target in guides, `${name}: /docs/${path}`).toBe(true);
        if (hash) expect(guides[target], `${name}: #${hash}`).toContain(`[#${hash}]`);
      }
    }
    // Navigation titles, interface strings and the generated API descriptions.
    for (const file of [
      "apps/docs/content/docs/meta.json",
      "apps/docs/app/lib/translations.ts",
      "apps/docs/app/lib/layout.tsx",
      "apps/docs/app/lib/openapi.ts",
      "apps/docs/app/lib/openapi.server.ts",
      "apps/docs/app/lib/contract.server.ts",
      "docs/v1.0/openapi.json",
    ])
      expect(readFileSync(file, "utf8"), file).not.toMatch(/[\u2013\u2014]/);
  });

  it("mantém a CSP sem estilo ou script inline liberados", () => {
    const headers = readFileSync("apps/console/public/_headers", "utf8");
    const policy = /Content-Security-Policy: (.+)/.exec(headers)![1]!;
    // 'wasm-unsafe-eval' lets the console compile its own WebAssembly (the DANFE barcode
    // reader, #296), still only from 'self'; it allows neither eval() nor new Function().
    expect(policy).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(policy).toMatch(/style-src 'self'( 'sha256-[A-Za-z0-9+/=]+')*;/);
    expect(policy).not.toContain("unsafe-inline");
    expect(policy.replaceAll("'wasm-unsafe-eval'", "")).not.toContain("unsafe-eval");
  });

  it("a landing e o painel levam à tela inicial o símbolo e o nome do produto (#633)", () => {
    const pngSize = (path: string) => {
      const png = readFileSync(`apps/console/public${path}`);
      expect(png.subarray(1, 4).toString("latin1"), path).toBe("PNG");
      return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
    };
    // O Safari preencheria o nome com o <title>; o meta fixa o mesmo short_name do manifest.
    const pages = [
      "apps/console/index.html",
      "apps/console/console.html",
      "apps/docs/app/root.tsx",
    ];
    for (const page of pages) {
      const html = readFileSync(page, "utf8");
      expect(html, page).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
      expect(html, page).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
      expect(html, page).toContain(
        '<meta name="apple-mobile-web-app-title" content="Freecorps" />',
      );
    }
    expect(pngSize("/apple-touch-icon.png")).toBe("180x180");
    const manifest = JSON.parse(
      readFileSync("apps/console/public/manifest.webmanifest", "utf8"),
    ) as { name: string; start_url: string; icons: { src: string; sizes: string }[] };
    expect(manifest.name).toBe("Freecorps Fiscal");
    expect(manifest.start_url).toBe("/app");
    for (const icon of manifest.icons) expect(pngSize(icon.src), icon.src).toBe(icon.sizes);
    // Sem manifest-src, o default-src 'none' da CSP recusa o manifest.
    const headers = readFileSync("apps/console/public/_headers", "utf8");
    expect(/Content-Security-Policy: (.+)/.exec(headers)![1]).toContain("manifest-src 'self';");
  });

  it("copia a documentação compilada e prepara indexação só no opt-in", () => {
    const docs = docsFixture();
    try {
      const emitted: { fileName: string; source: string | Uint8Array }[] = [];
      const emit = (plugin: ReturnType<typeof publicSitePlugin>) => {
        emitted.length = 0;
        plugin.generateBundle.call({
          emitFile: (file: (typeof emitted)[number]) => emitted.push(file),
        });
        return new Map(emitted.map((file) => [file.fileName, String(file.source)]));
      };
      const candidate = emit(publicSitePlugin("", docs));
      expect([...candidate.keys()]).toEqual(
        expect.arrayContaining([
          "docs/index.html",
          "docs/contrato.html",
          "docs/assets/app.js",
          "docs.data",
          ...landingStylesheets().map(({ fileName }) => fileName),
          // Every font, cited or not by the landing (the guides and the panel cite them too),
          // and the hero's poster, under their hashed names (#574).
          ...readdirSync("apps/console/public/fonts")
            .filter((file) => file.endsWith(".woff2"))
            .map((file) =>
              hashedFileName(file, readFileSync(join("apps/console/public/fonts", file))),
            ),
          hashedFileName(
            "hero-field.png",
            readFileSync("apps/console/public/landing/hero-field.png"),
          ),
        ]),
      );
      expect(candidate.has("landing.css")).toBe(false);
      expect(candidate.has("landing-below.css")).toBe(false);
      expect(candidate.has("docs/removida.html")).toBe(false);
      expect(candidate.has("files.json")).toBe(false);
      // One robots meta per guide, written by the build: apps/docs renders none, or React would
      // add its own beside the published one on hydration (#420).
      const robots = (html: string | undefined) =>
        Array.from(parse(html!).querySelectorAll('meta[name="robots"]'), (meta) =>
          meta.getAttribute("content"),
        );
      for (const page of ["docs/index.html", "docs/contrato.html", "docs/404.html"])
        expect(robots(candidate.get(page)), page).toEqual(["noindex, nofollow, noarchive"]);
      expect(candidate.has("sitemap.xml")).toBe(false);

      const published = emit(publicSitePlugin("https://fiscal.example", docs));
      expect(published.get("docs/contrato.html")).toContain(
        '<link rel="canonical" href="https://fiscal.example/docs/contrato">',
      );
      expect(published.get("docs/index.html")).toContain('href="https://fiscal.example/docs/"');
      const guide = parse(published.get("docs/contrato.html")!);
      const og = (name: string) =>
        guide.querySelector(`meta[property="og:${name}"]`)?.getAttribute("content");
      expect(og("url")).toBe("https://fiscal.example/docs/contrato");
      expect(og("title")).toBe("Contrato");
      expect(og("description")).toBe('Guia Contrato & "exemplo"');
      expect(og("image")).toBe("https://fiscal.example/landing/share-preview.png");
      expect(candidate.get("docs/contrato.html")).not.toContain("og:");
      expect(published.get("docs/404.html")).not.toContain("og:");
      // schema.org for each guide (#707): the article with its date, and the trail to the home.
      const data = (html: string | undefined) =>
        Array.from(parse(html!).querySelectorAll('script[type="application/ld+json"]'), (block) =>
          JSON.parse(block.textContent!),
        );
      expect(data(candidate.get("docs/contrato.html"))).toEqual([]);
      expect(data(published.get("docs/404.html"))).toEqual([]);
      const [contract] = data(published.get("docs/contrato.html"));
      const [article, trail] = contract["@graph"];
      expect(article).toMatchObject({
        "@type": "TechArticle",
        headline: "Contrato",
        description: 'Guia Contrato & "exemplo"',
        url: "https://fiscal.example/docs/contrato",
        dateModified: "2026-12-11",
        inLanguage: "pt-BR",
      });
      expect(trail.itemListElement.map((item: { item: string }) => item.item)).toEqual([
        "https://fiscal.example/docs/",
        "https://fiscal.example/docs/contrato",
      ]);
      const [home] = data(published.get("docs/index.html"));
      expect(home["@graph"][0].dateModified).toBeUndefined();
      expect(home["@graph"][1].itemListElement).toHaveLength(1);
      // JSON inside HTML: the guide's "&" reaches the block escaped.
      const block = parse(published.get("docs/contrato.html")!).querySelector(
        'script[type="application/ld+json"]',
      )!.textContent!;
      expect(block).not.toMatch(/[<>&]/);
      // The landing's stylesheet, fonts and poster, and nothing else of /assets/.
      expect(published.get("robots.txt")).toContain(
        "Allow: /assets/landing-\nAllow: /assets/geist-\nAllow: /assets/hero-field-\n",
      );
      expect(published.get("robots.txt")).not.toMatch(/Allow: \/assets\/\n|landing\.css/);
      const sitemap = published.get("sitemap.xml")!;
      // The day the guide shows becomes its <lastmod>; a page without a date goes without one.
      expect(sitemap).toContain(
        "<url><loc>https://fiscal.example/docs/contrato</loc><lastmod>2026-12-11</lastmod></url>",
      );
      expect(sitemap).toContain("<url><loc>https://fiscal.example/docs/</loc></url>");
      // The legal texts in effect enter the search; the versions stay out, crawlable so that
      // their noindex is read (#711).
      expect(sitemap).toContain("<loc>https://fiscal.example/termos</loc>");
      expect(sitemap).toContain("<loc>https://fiscal.example/privacidade</loc>");
      expect(sitemap).not.toMatch(/\/termos\/|\/privacidade\//);
      expect(published.get("robots.txt")).toContain(
        "Allow: /termos$\nAllow: /privacidade$\nAllow: /termos/uso/\nAllow: /privacidade/\n",
      );
      expect(published.get("robots.txt")).not.toContain("captura-fiscal");
      expect(sitemap).not.toMatch(/login|console|prototipo|signup|assets/);
      const headers = published.get("_headers")!;
      expect(headers).toContain("/*\n  X-Robots-Tag: noindex");
      // The root goes by its absolute address: an exact "/" rule left the published root with noindex.
      expect(headers).toContain("\nhttps://fiscal.example/\n  ! X-Robots-Tag\n");
      expect(headers).not.toContain("\n/\n");
      expect(headers).toContain("\n/docs/*\n  ! X-Robots-Tag\n");
      for (const path of ["/termos", "/privacidade"])
        expect(headers).toContain(`\nhttps://fiscal.example${path}\n  ! X-Robots-Tag\n`);
      expect(headers).not.toMatch(/\n\/termos|\n\/privacidade|\/termos\/uso/);
      expect(headers).not.toContain("/docs/contrato");
      expect(headers).not.toContain("/console\n  !");
      // The not-found page answers missing addresses: never indexable.
      for (const page of ["docs/index.html", "docs/contrato.html"])
        expect(robots(published.get(page)), page).toEqual(["index, follow"]);
      expect(robots(published.get("docs/404.html"))).toEqual(["noindex, nofollow, noarchive"]);
      expect(published.get("docs/404.html")).not.toContain("canonical");
      expect(sitemap).not.toContain("/docs/404");
      expect(headers).toContain("\n/docs/404\n  X-Robots-Tag: noindex, nofollow, noarchive\n");
    } finally {
      rmSync(docs, { recursive: true, force: true });
    }
  });

  it("dá às fontes um endereço só, derivado dos bytes, e recusa guia que cita outro", () => {
    // One declaration for the landing, the guides and the panel (#574).
    const fonts = readFileSync("apps/console/src/ui/fonts.css", "utf8");
    expect(landingStyles().startsWith(fonts)).toBe(true);
    expect(readFileSync("apps/docs/app/app.css", "utf8")).toContain(
      '@import "../../console/src/ui/fonts.css";',
    );
    expect(readFileSync("apps/console/src/main.tsx", "utf8")).toContain('import "./ui/fonts.css";');
    for (const file of ["apps/console/src/site/landing/landing.css", "apps/docs/app/app.css"])
      expect(readFileSync(file, "utf8"), file).not.toContain("@font-face");
    // The same bytes give the same address in either build; other bytes, another one.
    expect(hashedFileName("a.woff2", "x")).toBe(hashedFileName("a.woff2", "x"));
    expect(hashedFileName("a.woff2", "y")).not.toBe(hashedFileName("a.woff2", "x"));
    const css = withHashedUrls(fonts);
    expect(css).not.toContain("url(/fonts/");
    expect(withHashedUrls('a{background:url("/landing/hero-field.png")}')).toMatch(
      /url\("\/assets\/hero-field-[\w-]{8}\.png"\)/,
    );
    const docs = docsFixture();
    try {
      const files = JSON.parse(readFileSync(join(docs, "files.json"), "utf8")) as string[];
      writeFileSync(join(docs, "files.json"), JSON.stringify([...files, "docs/assets/app.css"]));
      const run = () => publicSitePlugin("", docs).generateBundle.call({ emitFile: () => {} });
      writeFileSync(join(docs, "docs/assets/app.css"), css);
      expect(run).not.toThrow();
      // A stale docs build, or a font removed from public/fonts/: the build stops.
      writeFileSync(
        join(docs, "docs/assets/app.css"),
        `${css}@font-face{src:url(/assets/geist-latin-900-normal-AAAAAAAA.woff2)}`,
      );
      expect(run).toThrow(/geist-latin-900-normal-AAAAAAAA/);
      // A docs build without the swap still cites the fixed address: the font would be
      // downloaded twice on the site.
      writeFileSync(join(docs, "docs/assets/app.css"), fonts);
      expect(run).toThrow(/cita \/fonts\/ ou \/landing\//);
      // The panel's stylesheet citing a public file the build does not copy (#574).
      writeFileSync(join(docs, "docs/assets/app.css"), css);
      const panel = {
        "assets/main-AbCd1234.css": {
          type: "asset",
          source: withHashedUrls("a{background:url(/landing/share-preview.png)}"),
        },
      };
      expect(() =>
        publicSitePlugin("", docs).generateBundle.call({ emitFile: () => {} }, {}, panel),
      ).toThrow(/main-AbCd1234\.css cita arquivos que o build não emite: \/assets\/share-preview-/);
      // Dev serves the docs build, so it answers the hashed copies too.
      let use: ((req: unknown, res: unknown, next: () => void) => void) | undefined;
      publicSitePlugin("", docs).configureServer({
        middlewares: { use: (handler: typeof use) => (use = handler) },
      } as unknown as Parameters<ReturnType<typeof publicSitePlugin>["configureServer"]>[0]);
      const font = /\/assets\/geist-latin-400-normal-[\w-]{8}\.woff2/.exec(css)![0];
      const sent: { type?: string; body?: unknown } = {};
      use!(
        { url: font, method: "GET", headers: {} },
        {
          setHeader: (name: string, value: string) => {
            if (name === "Content-Type") sent.type = value;
          },
          end: (body: unknown) => (sent.body = body),
        },
        () => {
          throw new Error("não serviu a cópia");
        },
      );
      expect(sent.type).toBe("font/woff2");
      expect(
        Buffer.compare(
          sent.body as Buffer,
          readFileSync("apps/console/public/fonts/geist-latin-400-normal.woff2"),
        ),
      ).toBe(0);
    } finally {
      rmSync(docs, { recursive: true, force: true });
    }
  });

  it("libera a indexação dos guias com regras fixas, dentro do limite do Cloudflare", () => {
    const base = readFileSync("apps/console/public/_headers", "utf8");
    const paths = (headers: string) =>
      headers.split("\n").filter((line) => line.startsWith("/") || line.startsWith("https://"));
    const origin = "https://fiscal.example";
    const rules = (headers: string) => paths(headers).length;
    const build = (guides: number) => [
      "docs/index.html",
      "docs/404.html",
      "docs/search.json",
      "docs/llms.txt",
      "docs/assets/app-12345678.js",
      ...Array.from({ length: guides }, (_, i) => [
        `docs/guia-${i}.html`,
        `docs/guia-${i}.data`,
        `docs/guia-${i}.md`,
        `docs/api/op-${i}.html`,
        `docs/api/op-${i}.data`,
      ]).flat(),
    ];
    const few = indexableHeaders(base, build(2), origin);
    const many = indexableHeaders(base, build(500), origin);
    expect(rules(many)).toBe(rules(few));
    expect(rules(many)).toBeLessThanOrEqual(100);
    // With a repeated path the asset layer applied neither rule in `wrangler dev`.
    expect(new Set(paths(many)).size).toBe(rules(many));
    // The header each address ends up with, read as the asset layer does (checked
    // against `wrangler dev` on the real build): rules in file order, one splat
    // each, `! Name` drops what earlier rules added, a repeated name joins.
    const robots = (headers: string, path: string) => {
      let value: string | undefined;
      for (const block of headers.split(/\n(?=\S)/)) {
        const [rule = "", ...lines] = block.split("\n");
        const pattern = rule.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        const subject = rule.startsWith("https://") ? origin + path : path;
        if (!new RegExp(`^${pattern.join(".*")}$`).test(subject)) continue;
        for (const line of lines.map((text) => text.trim()))
          if (line === "! X-Robots-Tag") value = undefined;
          else if (line.startsWith("X-Robots-Tag: "))
            value = [value, line.slice(14)].filter(Boolean).join(", ");
      }
      return value;
    };
    const noindex = "noindex, nofollow, noarchive";
    for (const path of ["/", "/docs/", "/docs/guia-7", "/docs/api/op-499"])
      expect(robots(many, path), path).toBeUndefined();
    for (const path of [
      "/docs/404",
      "/docs/guia-7.data",
      "/docs/guia-7.md",
      "/docs/api/op-3.data",
      "/docs/search.json",
      "/docs/llms.txt",
      "/docs/assets/app-12345678.js",
      "/docs.data",
      "/assets/landing-AbCd1234.css",
      "/console",
    ])
      expect(robots(many, path), path).toBe(noindex);
    // A file with no extension under /docs would fall under `/docs/*` with no rule to hide it.
    expect(() => indexableHeaders(base, [...build(1), "docs/LICENSE"], origin)).toThrow(
      /sem extensão/,
    );
    // A guide whose address a hiding rule matches would quietly keep noindex.
    expect(() => indexableHeaders(base, [...build(1), "docs/sdk/node.js.html"], origin)).toThrow(
      /docs\/sdk\/node\.js/,
    );
    expect(() => indexableHeaders("/*\n  Cache-Control: no-store\n", build(1), origin)).toThrow(
      /sem X-Robots-Tag/,
    );
  });

  it("serve no desenvolvimento a página de não encontrado pela regra do Worker", () => {
    const docs = docsFixture();
    try {
      let middleware: (req: unknown, res: unknown, next: () => void) => void = () => {};
      publicSitePlugin("", docs).configureServer({
        middlewares: { use: (handler: typeof middleware) => (middleware = handler) },
      } as unknown as Parameters<ReturnType<typeof publicSitePlugin>["configureServer"]>[0]);
      const get = (url: string, accept = "text/html") => {
        const res = {
          statusCode: 200,
          type: "",
          body: "",
          setHeader(name: string, value: string) {
            if (name === "Content-Type") this.type = value;
          },
          end(body?: string | Buffer) {
            this.body = body ? String(body) : "";
          },
        };
        middleware({ url, headers: { accept } }, res, () => {});
        return res;
      };
      for (const path of ["/docs/inexistente", "/docs/velha.html"]) {
        const res = get(path);
        expect(res.statusCode, path).toBe(404);
        expect(res.body, path).toContain("Página não encontrada");
      }
      const nonPages: [path: string, accept: string][] = [
        ["/docs/inexistente.data", "*/*"],
        ["/docs/inexistente", "application/json"],
      ];
      for (const [path, accept] of nonPages) {
        const res = get(path, accept);
        expect(res.statusCode, path).toBe(404);
        expect(res.type, path).toContain("text/plain");
      }
    } finally {
      rmSync(docs, { recursive: true, force: true });
    }
  });

  it("recusa guia que traz a própria meta robots, que a hidratação duplicaria", () => {
    const docs = docsFixture();
    try {
      writeFileSync(
        join(docs, "docs/contrato.html"),
        '<!doctype html><html><head><meta content="noindex" name="robots"/><title>Contrato</title><meta name="description" content="Guia"/></head><body></body></html>',
      );
      for (const origin of ["", "https://fiscal.example"])
        expect(
          () => publicSitePlugin(origin, docs).generateBundle.call({ emitFile: () => {} }),
          origin,
        ).toThrow(/meta robots própria/);
    } finally {
      rmSync(docs, { recursive: true, force: true });
    }
  });

  it("recusa na lista da documentação caminhos fora da pasta", () => {
    for (const entry of ["../segredo.txt", "docs/../../x", "/etc/passwd", "C:/x", "docs\\x", ""]) {
      const docs = docsFixture();
      try {
        writeFileSync(join(docs, "files.json"), JSON.stringify(["docs/index.html", entry]));
        expect(
          () => publicSitePlugin("", docs).generateBundle.call({ emitFile: () => {} }),
          entry,
        ).toThrow(/Lista de arquivos inválida/);
      } finally {
        rmSync(docs, { recursive: true, force: true });
      }
    }
  });

  it("lê título e descrição em qualquer ordem de atributos e escapa o & solto", () => {
    const shell = (head: string) =>
      `<!doctype html><html><head>${head}</head><body><div id="public-site"><!-- public-site --></div></body></html>`;
    const page = parse(
      publicSitePlugin("https://fiscal.example").transformIndexHtml(
        shell(
          `<meta content='NF-e & NFS-e, "rápido"' name='description'><title>Notas &amp; XML</title>`,
        ),
        home,
      ),
    );
    const og = (name: string) =>
      page.querySelector(`meta[property="og:${name}"]`)?.getAttribute("content");
    expect(og("title")).toBe("Notas & XML");
    expect(og("description")).toBe('NF-e & NFS-e, "rápido"');
    // JSON inside HTML: nothing in the block reads as markup.
    const block = page.querySelector('script[type="application/ld+json"]')!.textContent!;
    expect(block).not.toMatch(/[<>&]/);
    expect(JSON.parse(block)["@graph"]).toHaveLength(3);
    expect(() =>
      publicSitePlugin("").transformIndexHtml(
        "<html><title>Sem fim</title><body><!-- public-site --></body></html>",
        home,
      ),
    ).toThrow(/sem <\/head>/);
  });

  it("recusa, com ou sem origem, guia publicado sem descrição", () => {
    const docs = docsFixture();
    try {
      writeFileSync(
        join(docs, "docs/contrato.html"),
        "<!doctype html><html><head><title>Contrato</title></head><body><svg><title>Mapa</title></svg></body></html>",
      );
      for (const origin of ["", "https://fiscal.example"]) {
        const plugin = publicSitePlugin(origin, docs);
        expect(() => plugin.generateBundle.call({ emitFile: () => undefined })).toThrow(
          /sem título ou descrição: \/docs\/contrato/,
        );
      }
    } finally {
      rmSync(docs, { recursive: true, force: true });
    }
  });

  it("interrompe o build do console sem a documentação compilada", () => {
    const docs = mkdtempSync(join(tmpdir(), "docs-"));
    try {
      const plugin = publicSitePlugin("", docs);
      plugin.configResolved({ command: "build" });
      expect(() => plugin.buildStart()).toThrow(/Documentação não compilada.*docs:build/);
      plugin.configResolved({ command: "serve" });
      expect(() => plugin.buildStart()).not.toThrow();
    } finally {
      rmSync(docs, { recursive: true, force: true });
    }
  });

  it("recusa origens de publicação com credenciais, caminho, HTTP ou fragmento", () => {
    for (const value of [
      "http://example.test",
      "https://a:b@example.test",
      "https://example.test/path",
      "https://example.test#x",
      "https://example.test/",
    ])
      expect(() => publication(value)).toThrow();
  });
});

// #158: /developer/ is rendered from its sources by the console build; nothing
// under apps/console/public/developer/ is versioned.
describe("arquivos de /developer/", () => {
  const emitted = () => {
    const files: { fileName: string; source: string }[] = [];
    developerPlugin().generateBundle.call({ emitFile: (file) => files.push(file) });
    return new Map(files.map((file) => [file.fileName, file.source]));
  };

  it("gera no build os seis arquivos com os bytes das fontes", () => {
    const files = emitted();
    expect([...files.keys()].sort()).toEqual(
      [
        "SDK.md",
        "nfse-issuance.ts",
        "openapi.json",
        "quickstart-curl.mjs",
        "quickstart.ts",
        "sdk-webhook-receiver.mjs",
      ].map((name) => `developer/${name}`),
    );
    for (const [name, source] of Object.entries(developerSources))
      if (name !== "SDK.md")
        expect(files.get(`developer/${name}`), name).toBe(readFileSync(source, "utf8"));
    // The guide keeps its text; only the links into the repository's docs, which the site does
    // not serve, become labels.
    const guide = readFileSync("docs/v1.0/SDK.md", "utf8");
    const copy = files.get("developer/SDK.md")!;
    expect(guide).toMatch(/\]\(\.\.\//);
    expect(copy).not.toMatch(/\]\(\.\.\//);
    expect(copy).toContain("[OpenAPI](openapi.json)");
    expect(copy).toContain("descritos em DOCUMENTS.md.");
    const lines = guide.split("\n");
    expect(copy.split("\n")).toHaveLength(lines.length);
    for (const line of lines.filter((line) => !line.includes("](../")))
      expect(copy).toContain(line);
  });

  it("serve os exemplos .ts como texto, não como vídeo", () => {
    // The asset layer types `.ts` as video/mp2t; a `_headers` rule replaces it (checked in
    // `wrangler dev`). One splat per rule, matching any run of characters, as the layer reads it.
    const headers = readFileSync("apps/console/public/_headers", "utf8");
    const contentType = (path: string) => {
      let value: string | undefined;
      for (const block of headers.split(/\n(?=\S)/)) {
        const [rule = "", ...lines] = block.split("\n");
        const pattern = rule.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        if (!rule.startsWith("/") || !new RegExp(`^${pattern.join(".*")}$`).test(path)) continue;
        for (const line of lines.map((text) => text.trim()))
          if (line.startsWith("Content-Type: ")) value = line.slice(14);
      }
      return value;
    };
    const typescript = Object.keys(developerSources).filter((name) => name.endsWith(".ts"));
    expect(typescript.length).toBeGreaterThan(0);
    for (const name of typescript)
      expect(contentType(`/developer/${name}`), name).toBe("text/plain; charset=utf-8");
    for (const path of ["/developer/openapi.json", "/developer/SDK.md", "/docs/index.ts"])
      expect(contentType(path), path).toBeUndefined();
  });

  it("cobre todo endereço de /developer/ que o console e os guias citam", () => {
    const sources = [
      ...readdirSync(content).map((file) => join(content, file)),
      "apps/docs/app/lib/markdown.server.ts",
      ...readdirSync("apps/console/src", { recursive: true, encoding: "utf8" })
        .filter((file) => /\.tsx?$/.test(file))
        .map((file) => join("apps/console/src", file)),
      "packages/sdk/README.md",
    ];
    const cited = new Set(
      sources.flatMap((file) =>
        [
          ...readFileSync(file, "utf8").matchAll(/\/developer\/([\w.-]+\.(?:json|md|ts|mjs))\b/g),
        ].map((m) => m[1]),
      ),
    );
    expect(cited.size).toBeGreaterThan(0);
    for (const name of cited) expect(Object.keys(developerSources), name).toContain(name);
  });

  it("recusa o build com uma cópia esquecida em public/developer/", () => {
    const leftover = mkdtempSync(join(tmpdir(), "developer-"));
    try {
      expect(() => developerPlugin(undefined, leftover).buildStart()).toThrow(
        /não é mais versionado/,
      );
      rmSync(leftover, { recursive: true });
      expect(() => developerPlugin(undefined, leftover).buildStart()).not.toThrow();
    } finally {
      rmSync(leftover, { recursive: true, force: true });
    }
  });

  it("serve no desenvolvimento só os arquivos gerados", () => {
    let middleware: (req: unknown, res: unknown, next: () => void) => void = () => {};
    developerPlugin().configureServer({
      middlewares: { use: (handler: typeof middleware) => (middleware = handler) },
    } as unknown as Parameters<ReturnType<typeof developerPlugin>["configureServer"]>[0]);
    const get = (url: string, method = "GET") => {
      const res = {
        type: "",
        body: undefined as string | undefined,
        passed: false,
        setHeader(name: string, value: string) {
          if (name === "Content-Type") this.type = value;
        },
        end(body?: string) {
          this.body = body;
        },
      };
      middleware({ url, method }, res, () => (res.passed = true));
      return res;
    };
    const files = emitted();
    const curl = get("/developer/quickstart-curl.mjs?download");
    expect(curl.type).toBe("text/javascript; charset=utf-8");
    expect(curl.body).toBe(files.get("developer/quickstart-curl.mjs"));
    expect(get("/developer/openapi.json").type).toBe("application/json");
    const head = get("/developer/SDK.md", "HEAD");
    expect([head.type, head.body, head.passed]).toEqual([
      "text/markdown; charset=utf-8",
      undefined,
      false,
    ]);
    expect(get("/developer/openapi.json", "POST").passed).toBe(true);
    for (const path of [
      "/developer/",
      "/developer/keys",
      "/developer/..%2Fpackage.json",
      "/developer/toString",
      "/app/org/developer/SDK.md",
    ]) {
      const res = get(path);
      expect(res.passed, path).toBe(true);
      expect(res.body, path).toBeUndefined();
    }
  });
});

// The viewer of /docs/visualizar-xml-nfe (#423) reads the visitor's XML in the browser. It shows the
// fields the platform's parser hands to the console, with the console's formatters, and the
// visitor's file never leaves the page.
describe("visualizador de XML de NF-e", () => {
  const { DOMParser: JsdomParser } = new JSDOM("<!doctype html>").window as unknown as {
    DOMParser: typeof DOMParser;
  };
  const parseXml = (xml: string) => new JsdomParser().parseFromString(xml, "application/xml");
  const view = (bytes: Uint8Array) => readNfe(decodeNfeXml(bytes), parseXml);
  const fixtures = "tests/fixtures/nfe/4.00";
  const demoPath = "apps/console/public/examples/nfe-demonstracao.xml";
  const invoices = [
    demoPath,
    ...readdirSync(fixtures)
      .filter((file) => /^invoice-.*\.xml$/.test(file))
      .map((file) => join(fixtures, file)),
  ];
  const problem = (bytes: Uint8Array) => {
    try {
      view(bytes);
    } catch (error) {
      if (error instanceof ViewerError) return error.problem;
      throw error;
    }
    return null;
  };
  const bytesOf = (text: string) => new TextEncoder().encode(text);

  it("mostra os mesmos campos que o parser da plataforma entrega ao console", () => {
    expect(invoices.length).toBeGreaterThan(5);
    // No fixture declares vNFTot (NT 2025.002); the example with it covers that total.
    const withTaxes = join(tmpdir(), `nfe-vnftot-${process.pid}.xml`);
    writeFileSync(
      withTaxes,
      readFileSync(demoPath, "utf8").replace("</ICMSTot>", "</ICMSTot><vNFTot>30.12</vNFTot>"),
    );
    for (const path of [...invoices, withTaxes]) {
      const bytes = new Uint8Array(readFileSync(path));
      const parsed = normalizeNfe(parseNfeModel(bytes)).document;
      if (parsed.kind !== "invoice") throw new Error(`${path} não é uma NF-e completa`);
      const viewed = view(bytes);
      const declared = (field: { declared: string } | null) => field?.declared ?? null;
      expect(viewed.key, path).toBe(parsed.key);
      expect(viewed.environment, path).toBe(parsed.environment);
      expect([viewed.number, viewed.series, viewed.issuedAt, viewed.operation], path).toEqual([
        parsed.number,
        parsed.series,
        parsed.issuedAt,
        parsed.operation,
      ]);
      for (const [mine, theirs] of [
        [viewed.issuer, parsed.issuer],
        [viewed.recipient, parsed.recipient],
      ] as const)
        expect(mine && [mine.kind, mine.document, mine.name, mine.stateRegistration], path).toEqual(
          theirs && [theirs.kind, theirs.document, theirs.name, theirs.stateRegistration],
        );
      expect(viewed.items, path).toEqual(
        parsed.products.map((item) => ({
          item: item.item,
          code: item.code,
          description: item.description,
          ncm: item.ncm,
          cfop: item.cfop,
          unit: item.unit,
          quantity: item.quantity.declared,
          unitPrice: item.unitPrice.declared,
          total: item.total.declared,
        })),
      );
      expect(viewed.total, path).toBe(parsed.total.declared);
      const totals = Object.fromEntries(
        parsed.totals
          .filter((field) => field.path.startsWith("ICMSTot."))
          .map((field) => [field.path.slice("ICMSTot.".length), declared(field.value as never)]),
      );
      // Every ICMSTot field the parser reads is shown, with the same declared text.
      expect(Object.fromEntries(viewed.totals.map(({ tag, value }) => [tag, value])), path).toEqual(
        totals,
      );
      const taxTotal = parsed.totals.find((field) => field.path === "vNFTot");
      expect(viewed.totalWithTaxes, path).toBe(taxTotal ? declared(taxTotal.value as never) : null);
    }
    rmSync(withTaxes);
  });

  it("escreve itens e totais com os formatos do console", () => {
    const nfe = view(new Uint8Array(readFileSync(demoPath)));
    const page = parse(renderToStaticMarkup(createElement(NfeView, { name: "exemplo.xml", nfe })));
    const text = page.body.textContent ?? "";
    // documents.tsx: total in BRL, unit price with every declared place, quantity as declared.
    expect(text).toContain("1. PRODUTO SINTETICO");
    expect(text).toContain(formatBRL("24.69"));
    expect(formatBRL("24.69")).toMatch(/^R\$\s24,69$/);
    expect(text).toContain(formatBRLExact("12.3456789012"));
    expect(formatBRLExact("12.3456789012")).toMatch(/^R\$\s12,3456789012$/);
    expect(text).toContain("2,0000 UN");
    expect(text).toContain(groupKey(nfe.key));
    expect(text).toContain("12/09/2026");
    expect(text).toContain("sem validade fiscal");
    expect(page.querySelector(`a[href="${taskEntryHref("importar")}"]`)).not.toBeNull();
  });

  it("recusa o que não é uma NF-e modelo 55 sem repetir o conteúdo do arquivo", () => {
    const fixture = (name: string) => new Uint8Array(readFileSync(join(fixtures, name)));
    const demo = readFileSync(demoPath, "utf8");
    expect(problem(fixture("summary-authorized.xml"))).toBe("summary");
    expect(problem(fixture("event-110111.xml"))).toBe("event");
    expect(problem(fixture("doctype.xml"))).toBe("unsafe");
    expect(problem(fixture("malformed.xml"))).toBe("malformed");
    expect(problem(fixture("invalid-utf8.xml"))).toBe("encoding");
    expect(problem(bytesOf(demo.replace("<mod>55</mod>", "<mod>65</mod>")))).toBe("model");
    expect(problem(bytesOf(demo.replace("<qCom>2.0000</qCom>", "<qCom>2,5</qCom>")))).toBe("field");
    expect(problem(bytesOf(`<?xml version="1.0" encoding="ISO-8859-1"?>${demo}`))).toBe("encoding");
    expect(problem(new Uint8Array(VIEWER_MAX_BYTES + 1))).toBe("too-large");
    // The parser's checks: calendar date, repeated item, check digit, one of CNPJ and CPF.
    expect(problem(fixture("invalid-calendar.xml"))).toBe("field");
    const item = /<det nItem="1">.*?<\/det>/s.exec(demo)![0];
    expect(problem(bytesOf(demo.replace(item, item + item)))).toBe("field");
    expect(problem(bytesOf(demo.replaceAll("123456788", "123456787")))).toBe("field");
    expect(
      problem(bytesOf(demo.replace("<CNPJ>12ABC34501DE35</CNPJ>", "<CPF>52998224725</CPF>"))),
    ).toBeNull();
    expect(
      problem(
        bytesOf(
          demo.replace(
            "<CNPJ>12ABC34501DE35</CNPJ>",
            "<CNPJ>12ABC34501DE35</CNPJ><CPF>52998224725</CPF>",
          ),
        ),
      ),
    ).toBe("field");
    // A protocol of another key keeps the note readable but never shows its status.
    expect(view(fixture("protocol-mismatch.xml")).protocol).toEqual({ matches: false });
    expect(view(fixture("invoice-authorized.xml")).protocol).toMatchObject({
      matches: true,
      status: "100",
    });
    expect(problem(bytesOf("<nota>texto</nota>"))).toBe("not-nfe");
    for (const name of ["summary", "event", "unsafe", "malformed", "field"] as const) {
      const message = problemMessage(new ViewerError(name, "qCom"));
      expect(message).not.toMatch(/PRODUTO|SINTETICO|<\w/);
    }
  });

  it("não envia, grava nem registra o arquivo do visitante", () => {
    const sources = [
      "apps/docs/app/lib/nfe-viewer.ts",
      "apps/docs/app/components/xml-viewer.tsx",
    ].map((path) => readFileSync(path, "utf8"));
    for (const source of sources) {
      expect(source).not.toMatch(
        /XMLHttpRequest|sendBeacon|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|caches\.|postMessage|console\.\w+\(|<form\b|action=/,
      );
      // The only request is the public example, a GET of a file of the site itself.
      expect([...source.matchAll(/\bfetch\(([^)]*)\)/g)].map((match) => match[1])).toEqual(
        source.includes("fetch(") ? ["exampleXml"] : [],
      );
    }
    expect(exampleXml).toBe("/examples/nfe-demonstracao.xml");
    const page = guides["visualizar-xml-nfe"]!;
    expect(page).toContain("<XmlViewer />");
    expect(page).toMatch(/lido só neste navegador: nada é enviado, gravado ou registrado/);
    expect(page).toContain(`href="${taskEntryHref("importar")}"`);
    const meta = JSON.parse(readFileSync(join(content, "meta.json"), "utf8")).pages as string[];
    expect(meta.indexOf("visualizar-xml-nfe")).toBeGreaterThan(meta.indexOf("---Guias---"));
    expect(meta.indexOf("visualizar-xml-nfe")).toBeLessThan(meta.indexOf("---Referência---"));
  });
});

describe("busca da documentação", () => {
  // The reference as the docs index it (app/routes/search.ts): one page per operation of the
  // versioned contract, titled in Portuguese, searched with the engine the browser runs.
  const operations = apiOperations(api as Spec);
  const pages = operations.map((op) => {
    const url = `/docs/api/${apiSlug(op.operationId)}`;
    const index = {
      id: url,
      url,
      // The page title is the operation's summary in the contract (openapi.server.ts).
      title: (api.paths as Record<string, Record<string, { summary: string }>>)[op.path]![
        op.method
      ]!.summary,
      structuredData: { headings: [], contents: [] },
    };
    return { op, index };
  });
  const engine = (indexed: boolean) =>
    initAdvancedSearch({
      indexes: pages.map(({ op, index }) => (indexed ? withOperation(index, op) : index)),
    });
  const firstPage = async (search: ReturnType<typeof engine>, term: string) =>
    (await search.search(term)).find((hit) => hit.type === "page")?.url;

  it("leva o identificador de cada operação à página dela", async () => {
    const search = engine(true);
    expect(await firstPage(search, "listDocuments")).toBe("/docs/api/listdocuments");
    expect(await firstPage(search, "createIssuance")).toBe("/docs/api/createissuance");
    for (const { op, index } of pages)
      expect(await firstPage(search, op.operationId), op.operationId).toBe(index.url);
  });

  it("acha a operação pela rota, e sem o identificador só pelo título", async () => {
    const route = operations.find((op) => op.operationId === "createIssuance")!;
    expect(await firstPage(engine(true), `${route.method.toUpperCase()} ${route.path}`)).toBe(
      "/docs/api/createissuance",
    );
    // The index before #707: the Portuguese title reached the page, the identifier did not.
    expect(await firstPage(engine(false), "listDocuments")).toBeUndefined();
    expect(await firstPage(engine(false), "Listar documentos")).toBe("/docs/api/listdocuments");
  });

  it("deixa o índice de um guia como estava", () => {
    const guide = {
      id: "/docs/conceitos",
      url: "/docs/conceitos",
      title: "Conceitos",
      structuredData: { headings: [], contents: [{ heading: undefined, content: "Texto" }] },
    };
    expect(withOperation(guide, undefined)).toBe(guide);
  });
});

describe("estrutura dos guias", () => {
  // What each guide is outside its code blocks, where `#` starts a comment, not a heading.
  const prose = (source: string) => source.replace(/^```[\s\S]*?^```/gm, "");

  it("descreve cada guia em até 160 caracteres, o que a busca mostra inteiro", () => {
    for (const [name, source] of Object.entries(guides)) {
      const description = /^description: (.+)$/m.exec(source)?.[1] ?? "";
      expect(description.length, name).toBeGreaterThan(0);
      expect(description.length, name).toBeLessThanOrEqual(160);
    }
  });

  it("desce os títulos um nível por vez, a partir do título da página", () => {
    for (const [name, source] of Object.entries(guides)) {
      let level = 1;
      for (const [, marks] of prose(source).matchAll(/^(#{1,6}) /gm)) {
        expect(
          marks!.length,
          `${name}: h${level} seguido de h${marks!.length}`,
        ).toBeLessThanOrEqual(level + 1);
        level = marks!.length;
      }
    }
  });

  it("não repete o id do conteúdo, alvo do link de pular, nem deixa cabeçalho de tabela vazio", () => {
    for (const [name, source] of Object.entries(guides)) {
      expect(prose(source), name).not.toMatch(/\[#conteudo\]/);
      for (const [row] of prose(source).matchAll(/^\|.*\|\n\|\s*:?-{3,}/gm))
        for (const cell of row.split("\n")[0]!.split("|").slice(1, -1))
          expect(cell.trim(), `${name}: ${row.split("\n")[0]}`).not.toBe("");
    }
  });
});
