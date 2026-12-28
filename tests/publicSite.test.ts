import { describe, expect, it, vi } from "vite-plus/test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { landing } from "../apps/console/src/site/render.tsx";
import {
  destinationEntryHref,
  planEntryHref,
  taskEntryHref,
} from "../apps/console/src/console-task.ts";
import { safeRedirect } from "../apps/console/src/session/session-handoff.ts";
import { developerPlugin, developerSources } from "../apps/console/developer-plugin.ts";
import {
  indexableHeaders,
  landingSheets,
  landingStylesheets,
  legalPageFile,
  publicSitePlugin,
  publication,
} from "../apps/console/site-plugin.ts";
import { hashedFileName } from "../apps/console/site-assets.ts";
import { apiOperations, apiSlug, type Spec } from "../apps/docs/app/lib/openapi.ts";
import { initAdvancedSearch, withOperation } from "../apps/docs/app/lib/search-index.ts";
import { verifyWebhook } from "../packages/contracts/src/webhooks.ts";
import { formatBytes, formatInteger } from "../apps/console/src/lib/format.ts";
import { signatureExample } from "../apps/console/src/site/landing/build.tsx";
import { normalizeNfe, parseNfeModel } from "../packages/fiscal-nfe/src/index.ts";
import { exampleXml, NfeView } from "../apps/docs/app/components/xml-viewer.tsx";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { baseOptions } from "../apps/docs/app/lib/layout.tsx";
import { formatBRL, formatBRLExact, groupKey } from "../apps/console/src/lib/format.ts";
import {
  decodeNfeXml,
  problemMessage,
  readNfe,
  VIEWER_MAX_BYTES,
  ViewerError,
} from "../apps/docs/app/lib/nfe-viewer.ts";
import { PLATFORM_PLANS } from "../platform/convex/lib/planCatalog.ts";
import {
  ANNUAL_PRICE_LOOKUP_KEYS,
  PRICE_LOOKUP_KEYS,
} from "../platform/convex/lib/billingStripe.ts";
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
// authority. Neither the landing nor the guides say the platform issues NFC-e or CT-e,
// open the issuance to everyone, issue through the cities' own systems, or keep the old
// sandbox-only wording. The NF-e exists only in the sandbox: the landing does not mention it, and
// a guide says so in the same line (#1366).
const nfeIssuanceClaims = [/emit(e|imos|ir)( a)? NF-e\b/i, /emissão (de |da )?NF-e\b/i];
const issuanceClaims = [
  /emit(e|imos|ir)( a)? (NFC-e|CT-e)\b/i,
  /emissão (de )?(NFC-e|CT-e)\b/i,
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

/** RFC 9309, for one group: the longest matching rule wins, and Allow wins a tie. */
const robotsAllows = (robots: string, path: string) => {
  const [best] = [...robots.matchAll(/^(Allow|Disallow): (\S+)$/gm)]
    .map(([, kind, rule]) => ({ allow: kind === "Allow", rule: rule! }))
    .filter(({ rule }) => {
      const pattern = rule
        .replace(/[.+?^{}()|[\]\\]/g, "\\$&")
        .replaceAll("*", ".*")
        .replace(/\$(?!$)/g, "\\$");
      return new RegExp(`^${pattern}`).test(path);
    })
    .sort((a, b) => b.rule.length - a.rule.length || Number(b.allow) - Number(a.allow));
  return best?.allow ?? true;
};

describe("distribuição pública estática", () => {
  const landingHtml = landing();
  const landingDoc = parse(landingHtml);
  it("leva cada chamada ao cadastro com a tarefa ou o plano correspondente", () => {
    const entry = taskEntryHref("importar");
    const api = taskEntryHref("integrar");
    const plan = destinationEntryHref("plano");
    expect(entry).toBe("/signup?redirect=%2Fconsole%3Ftarefa%3Dimportar");
    for (const [href, target] of [
      [entry, "/console?tarefa=importar"],
      [api, "/console?tarefa=integrar"],
      [plan, "/console?destino=plano"],
      [planEntryHref("grande"), "/console?plano=grande&ciclo=mensal"],
    ] as const) {
      const redirect = new URL(href, "https://example.test").searchParams.get("redirect");
      expect(safeRedirect(redirect)).toBe(target);
    }
    const doc = parse(landing());
    const signup = Array.from(doc.querySelectorAll("a[href^='/signup']"));
    expect(signup.map((a) => [a.textContent?.trim(), a.getAttribute("href")])).toEqual([
      ["Criar conta", api],
      ["Testar no sandbox", api],
      ["Testar no sandbox", api],
      ["Contratar Essencial", planEntryHref("essencial")],
      ["Contratar Intermediário", planEntryHref("intermediario")],
      ["Contratar Grande", planEntryHref("grande")],
      ["Testar no sandbox", api],
    ]);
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
  it("anuncia na landing só o cartão como forma de pagamento", () => {
    const terms = parse(landing()).querySelector(".price-terms")?.textContent ?? "";
    expect(terms).toContain("Cartão pelo Stripe");
    expect(terms).not.toMatch(/\bPix\b/);
  });
  // #1290: one e-mail channel, with no promised time, for every organization.
  it("não anuncia nível de suporte por plano na landing, e o guia diz que o canal é um só", () => {
    const plans = [...parse(landing()).querySelectorAll(".price-plan")];
    expect(plans).toHaveLength(3);
    for (const plan of plans) expect(plan.textContent).not.toMatch(/suporte|e-mail|priorit/i);
    expect(guides.ajuda).toContain(
      "O canal é o mesmo para todas as organizações, em qualquer plano. Respondemos assim que possível, sem prazo garantido.",
    );
  });

  // Each limit that can stop a paying company is in the table, with the catalog's number in the
  // panel's unit: none is found out only after the purchase. The plans repeat only the main ones.
  it("mostra os limites que o servidor aplica, os principais no plano e todos na tabela", () => {
    const page = parse(landing());
    const { essential, intermediate, large } = PLATFORM_PLANS;
    const plans = [
      ["essencial", essential],
      ["intermediario", intermediate],
      ["grande", large],
    ] as const;
    const text = (el: Element | null) => el?.textContent ?? "";
    const table = page.querySelector(".price-all table")!;
    expect(page.querySelector("details.price-all")!.hasAttribute("open")).toBe(false);
    expect([...table.querySelectorAll("thead th")].map(text)).toEqual(
      plans.map(([, plan]) => plan.name),
    );
    for (const [index, [id, plan]] of plans.entries()) {
      const capture =
        "notes" in plan.limits
          ? `${formatInteger(plan.limits.notes)} notas novas`
          : `${formatInteger(plan.limits.captures)} consultas`;
      const all = Object.fromEntries(
        [...table.querySelectorAll("tbody tr:has(td)")].map((row) => [
          text(row.querySelector("th")),
          text(row.querySelectorAll("td")[index]!),
        ]),
      );
      expect(all).toEqual({
        "Captura das empresas": capture,
        "Volume recebido": formatBytes(plan.limits.bytes),
        "Avisos por webhook": formatInteger(plan.limits.deliveries),
        "Leituras pela API": formatInteger(plan.capacity.restReads),
        Downloads: formatBytes(plan.capacity.downloadsBytes),
        "Exportações em lote": formatInteger(plan.capacity.exportsCount),
        "Volume exportado": formatBytes(plan.capacity.exportsBytes),
        "Consultas de CNPJ": formatInteger(plan.limits.registry),
        "Arquivos armazenados": formatBytes(plan.capacity.filesBytes),
        "Dados dos documentos armazenados": formatBytes(plan.capacity.databaseBytes),
        Empresas: formatInteger(plan.capacity.companies),
        Projetos: formatInteger(plan.capacity.projects),
        Membros: formatInteger(plan.capacity.members),
        "Operações simultâneas": formatInteger(plan.concurrency),
      });
      const main = [...page.querySelectorAll(`.price-${id} .price-specs > div`)].map((row) => [
        text(row.querySelector("dt")),
        text(row.querySelector("dd")),
      ]);
      expect(main).toEqual([
        ["Empresas", all.Empresas],
        ["Captura das empresas por mês", capture],
        ["Leituras pela API por mês", all["Leituras pela API"]],
        ["Arquivos armazenados", all["Arquivos armazenados"]],
      ]);
    }
  });

  // #1304: the offers for search engines and the table for people never tell different prices.
  describe("ofertas dos planos no schema.org da landing", () => {
    type Offer = {
      "@type": string;
      name: string;
      url: string;
      price: string;
      priceCurrency: string;
      priceSpecification: {
        "@type": string;
        price: string;
        priceCurrency: string;
        referenceQuantity: { "@type": string; value: number; unitCode: string };
      };
    };
    const brl = (price: string) => {
      const [whole, cents] = price.split(".");
      const grouped = whole!.replace(/\B(?=(\d{3})+$)/g, ".");
      return `R$ ${grouped}${cents === "00" ? "" : `,${cents}`}`;
    };
    const published = async () => {
      const { publicSitePlugin: plugin } = await import("../apps/console/site-plugin.ts");
      const page = parse(
        plugin("https://fiscal.example").transformIndexHtml(
          readFileSync("apps/console/index.html", "utf8"),
          home,
        ),
      );
      const graph = JSON.parse(
        page.querySelector('script[type="application/ld+json"]')!.textContent!,
      )["@graph"] as { "@type": string; offers?: Offer[] }[];
      const offers = graph.find((node) => node["@type"] === "SoftwareApplication")!.offers!;
      const table = [...page.querySelectorAll(".price-plan")].flatMap((plan) => {
        const text = (selector: string) => plan.querySelector(selector)!.textContent!;
        return [
          `${text("h3")} (mensal): ${text(".price-value")} ${text(".price-cadence")}`,
          `${text("h3")} (anual): ${text(".price-annual").replace(/^ou /, "")}`,
        ];
      });
      const period: Record<string, string> = { MON: "por mês", ANN: "por ano" };
      const announced = offers.map((offer) => {
        const { referenceQuantity, ...specification } = offer.priceSpecification;
        expect(offer["@type"]).toBe("Offer");
        expect(offer.url).toBe("https://fiscal.example/#planos");
        expect(page.querySelector("#planos .price-plan")).not.toBeNull();
        expect(specification).toEqual({
          "@type": "UnitPriceSpecification",
          price: offer.price,
          priceCurrency: "BRL",
        });
        expect(referenceQuantity["@type"]).toBe("QuantitativeValue");
        expect(offer.priceCurrency).toBe("BRL");
        expect(offer.price).toMatch(/^\d+\.\d{2}$/);
        expect(referenceQuantity.value).toBe(1);
        return `${offer.name}: ${brl(offer.price)} ${period[referenceQuantity.unitCode]}`;
      });
      return { announced, table };
    };

    it("anuncia os planos e ciclos da tabela, com o mesmo preço, e só os que o Checkout vende", async () => {
      const { announced, table } = await published();
      expect(announced).toEqual(table);
      const sold = [
        [PRICE_LOOKUP_KEYS, "mensal"],
        [ANNUAL_PRICE_LOOKUP_KEYS, "anual"],
      ] as const;
      expect(new Set(announced.map((offer) => offer.split(":")[0]))).toEqual(
        new Set(
          sold.flatMap(([keys, cycle]) =>
            (Object.keys(keys) as (keyof typeof keys)[]).map(
              (tier) => `${PLATFORM_PLANS[tier].name} (${cycle})`,
            ),
          ),
        ),
      );
    });

    it("acompanha a tabela quando o catálogo muda", async () => {
      vi.resetModules();
      vi.doMock("../platform/convex/lib/planCatalog", async (importOriginal) => {
        const original =
          await importOriginal<typeof import("../platform/convex/lib/planCatalog")>();
        const { essential, intermediate, large } = original.PLATFORM_PLANS;
        return {
          ...original,
          PLATFORM_PLANS: {
            ...original.PLATFORM_PLANS,
            essential: { ...essential, name: "Novo", monthlyCents: 5, annualCents: 123456789 },
            intermediate: { ...intermediate, monthlyCents: 20001, annualCents: 200010 },
            large: { ...large, monthlyCents: 30000, annualCents: 300090 },
          },
        };
      });
      try {
        const { announced, table } = await published();
        expect(announced).toEqual(table);
        expect(announced).toEqual([
          "Novo (mensal): R$ 0,05 por mês",
          "Novo (anual): R$ 1.234.567,89 por ano",
          "Intermediário (mensal): R$ 200,01 por mês",
          "Intermediário (anual): R$ 2.000,10 por ano",
          "Grande (mensal): R$ 300 por mês",
          "Grande (anual): R$ 3.000,90 por ano",
        ]);
      } finally {
        vi.doUnmock("../platform/convex/lib/planCatalog");
        vi.resetModules();
      }
    });
  });

  it("os guias só citam a emissão de NF-e como ensaio do sandbox", () => {
    const cited = Object.entries(guides).flatMap(([name, source]) =>
      source
        .split("\n")
        .filter((line) => nfeIssuanceClaims.some((claim) => claim.test(line)))
        .map((line) => ({ name, line })),
    );
    expect(cited).not.toEqual([]);
    expect(cited.filter(({ line }) => !/sandbox|sem validade fiscal/i.test(line))).toEqual([]);
    // The guide opens with it, before anything else.
    expect(guides["emitir-nfe"]).toMatch(
      /^---\n[^]*?\n---\n\n<Callout type="warn" title="Sem validade fiscal">/,
    );
  });

  it("descreve nos guias a captura real de NF-e, por empresa e sem disponibilidade geral", () => {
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
    // A stylesheet under a name robots.txt does not let crawlers fetch would leave them the raw
    // text (#1265): the build stops.
    const renamed = mkdtempSync(join(tmpdir(), "console-"));
    try {
      for (const html of [
        shell.replace("main-AbCd1234.css", "panel-AbCd1234.css"),
        shell.replace('rel="preload" as="style"', 'as="style" rel="preload"'),
      ]) {
        writeFileSync(join(renamed, "console.html"), html);
        expect(() => publicSitePlugin("").writeBundle({ dir: renamed })).toThrow(/robots\.txt/);
      }
    } finally {
      rmSync(renamed, { recursive: true, force: true });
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

  // The landing's signature example has the shape the platform signs (#702): milliseconds, the
  // secret version and the HMAC. Only the MAC fails, because the example is not a real delivery.
  it("mostra a assinatura de webhook no formato que o validador aceita", async () => {
    const doc = landingDoc;
    const shown = Array.from(
      doc.querySelectorAll("code, .replay-hook .sub"),
      (el) => el.textContent?.match(/x-fnfe-signature: (t=\S+)/)?.[1],
    ).filter(Boolean);
    expect(shown).toEqual([signatureExample]);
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

  // The landing announces only accepted coverage (docs/plataforma/PUBLIC.md, decision
  // of 18/10/2026). Text, figure labels and code samples all count as claims.
  it("anuncia na landing só a cobertura aceita", () => {
    const doc = parse(landingHtml);
    const read = (root: ParentNode) =>
      [
        root.textContent ?? "",
        ...Array.from(root.querySelectorAll("[aria-label]"), (el) => el.getAttribute("aria-label")),
      ].join("\n");
    const text = read(doc.body);
    // The code issues only in the sandbox, whose client the first sample builds.
    expect(text).toMatch(/environment: "sandbox"/);
    // Importing XML is a sandbox feature in the hosted profile: no sentence offers it without saying so.
    for (const sentence of text
      .split(/(?<=[.?])\s+/)
      .filter((s) => /import(ar|e|ação) (os |de )?XML/i.test(s)))
      expect(
        `${sentence} ${text.slice(text.indexOf(sentence), text.indexOf(sentence) + 120)}`,
      ).toMatch(/sandbox/i);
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
    // The issuance is real since 08/12/2026 (#6), per company. Both notes so far were tests, on
    // 08/12 by the console and 09/12 by the API, for a taker abroad (ACCEPTANCE.md).
    expect(text).toMatch(
      /Ainda não emitimos em produção uma NFS-e de teste para tomador no Brasil/,
    );
    expect(text).toMatch(
      /autorizadas e depois canceladas na Sefin Nacional: uma em 08\/12\/2026, pelo painel/,
    );
    // Dates of the IBS/CBS group (ibsCbs.ts), after which the server refuses an export.
    expect(text).toMatch(/Simples emite serviço prestado até 31\/12\/2026/);
    expect(text).toMatch(/1\.03, 1\.05, 1\.09 e 16\.01, qualquer regime emite até 28\/02\/2027/);
    for (const claim of [
      /(disponível|aberta|liberada) para (todas as empresas|qualquer empresa|todos)/i,
      /disponibilidade geral|já disponível|lançamento|lançad[ao]/i,
      /manifestação automática|manifesta por você|manifestamos/i,
      /captura (de|das?) (NFS-e|NFC-e|CT-e)/i,
      ...nfeIssuanceClaims,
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

  // The SDK is `@freecorps/freecorpsnfe-sdk` on npm since 03/11/2026 (#73); `@freecorps/sdk` is
  // deprecated there. Whatever tells someone how to install or import it uses the current name;
  // the old one may still appear as history ("antes `@freecorps/sdk`").
  it("carrega o CSS crítico no cabeçalho e o restante depois do hero", () => {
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
  });

  it("declara a landing só escura ao navegador, na cor de fundo dela (#1265)", () => {
    const shell = readFileSync("apps/console/index.html", "utf8");
    const doc = parse(publicSitePlugin("").transformIndexHtml(shell, home));
    const metas = (name: string) =>
      Array.from(doc.querySelectorAll(`meta[name="${name}"]`), (meta) => [
        meta.getAttribute("content"),
        meta.getAttribute("media"),
      ]);
    expect(metas("color-scheme")).toEqual([["dark", null]]);
    expect(metas("theme-color")).toEqual([["#09100d", null]]);
    expect(landingSheets["landing.css"]()).toContain("--night: #09100d;");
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
      // The panel's stylesheet, which the legal texts are painted with, and not its scripts nor
      // any other file or address of the panel (#1265).
      const crawls = (path: string) => robotsAllows(published.get("robots.txt")!, path);
      for (const path of ["/", "/termos", "/privacidade", "/assets/main-AbCd1234.css"])
        expect(crawls(path), path).toBe(true);
      for (const path of [
        "/assets/main-AbCd1234.js",
        "/assets/main-AbCd1234.css.map",
        "/assets/console-AbCd1234.css",
        "/assets/console-AbCd1234.js",
        "/assets/documents-AbCd1234.css",
        "/assets/",
        "/console",
        "/login",
        "/app/acme",
        "/termos/captura-fiscal",
      ])
        expect(crawls(path), path).toBe(false);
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

  it("recusa o que não é uma NF-e modelo 55 sem repetir o conteúdo do arquivo", () => {
    const fixture = (name: string) => new Uint8Array(readFileSync(join(fixtures, name)));
    const demo = readFileSync(demoPath, "utf8");
    expect(problem(fixture("summary-authorized.xml"))).toBe("summary");
    expect(problem(fixture("event-110111.xml"))).toBe("event");
    expect(problem(fixture("doctype.xml"))).toBe("unsafe");
    const cited = "<!DOCTYPE html>";
    expect(
      problem(
        bytesOf(
          demo
            .replace("<infNFe ", `<!-- ${cited} --><infNFe `)
            .replace(/<natOp>[^<]*/, `<natOp><![CDATA[${cited}]]>`),
        ),
      ),
    ).toBeNull();
    expect(problem(bytesOf(`<!-- ${cited}${demo}`))).toBe("malformed");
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
    const abroad = (id: string) =>
      bytesOf(demo.replace("</emit>", `</emit><dest><idEstrangeiro>${id}</idEstrangeiro></dest>`));
    const page = renderToStaticMarkup(
      createElement(NfeView, { name: "exemplo.xml", nfe: view(abroad("12345678901")) }),
    );
    expect(parse(page).body.textContent).toContain("Id. estrangeiro12345678901");
    expect(view(abroad("")).recipient).toMatchObject({ kind: "idEstrangeiro", document: "" });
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

  it("acha a operação pela rota, e sem o identificador só pelo título", async () => {
    const route = operations.find((op) => op.operationId === "createIssuance")!;
    expect(await firstPage(engine(true), `${route.method.toUpperCase()} ${route.path}`)).toBe(
      "/docs/api/createissuance",
    );
    // The index before #707: the Portuguese title reached the page, the identifier did not.
    expect(await firstPage(engine(false), "listDocuments")).toBeUndefined();
    expect(await firstPage(engine(false), "Listar documentos")).toBe("/docs/api/listdocuments");
  });
});
