import { readFileSync } from "node:fs";
import { createMarkdownRenderer } from "fumadocs-core/content/md";
import { remarkGfm } from "fumadocs-core/mdx-plugins/remark-gfm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { contractProblem, markdownProblem } from "../lib/description-markdown.ts";
import { DescriptionMarkdown } from "./description-markdown.tsx";

// The pipeline fumadocs-openapi renders descriptions with (remark, GFM, rehype).
const { MarkdownServer } = createMarkdownRenderer({ remarkPlugins: [remarkGfm] });
const remark = async (md: string) => renderToStaticMarkup(await MarkdownServer({ children: md }));
const ours = (md: string) => renderToStaticMarkup(createElement(DescriptionMarkdown, { md }));

const spec: unknown = JSON.parse(
  readFileSync(new URL("../../../../docs/v1.0/openapi.json", import.meta.url), "utf8"),
);
function descriptions(value: unknown, found = new Set<string>()) {
  if (Array.isArray(value)) for (const item of value) descriptions(item, found);
  else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value))
      if (key === "description" && typeof item === "string") found.add(item);
      else descriptions(item, found);
  return found;
}

describe("DescriptionMarkdown", () => {
  it("gera o mesmo HTML do remark em toda descrição do contrato, com o escopo da página", async () => {
    const all = [...descriptions(spec)];
    expect(all.length).toBeGreaterThan(100);
    for (const md of [...all, `${all[0]}\n\nEscopo da chave: \`documents:read\`.`]) {
      expect(markdownProblem(md), md).toBeNull();
      expect(ours(md), md).toBe(await remark(md));
    }
  });

  it("aceita o que o GFM lê como texto: # no meio da linha, _ dentro da palavra, @ sem e-mail", async () => {
    for (const md of [
      "Desde #540, o modelo 65.",
      "Código DANFE_UNAVAILABLE quando falta o XML.",
      "Campo gPgto/@nPag do XML.",
      "Use ` x ` e `a` b.",
    ]) {
      expect(markdownProblem(md), md).toBeNull();
      expect(ours(md), md).toBe(await remark(md));
    }
  });

  it("recusa o que o remark transformaria e este renderizador mostraria cru", async () => {
    for (const md of [
      "Veja [o guia](/docs/webhooks).",
      "Um **aviso**.",
      "Um _destaque_.",
      "- item\n- outro",
      "# Título",
      "Escreva para suporte@example.com.",
      "Em https://example.com.",
      "Sinal &amp; entidade.",
      "Crase dupla ``a`b`` no meio.",
    ]) {
      expect(markdownProblem(md), md).not.toBeNull();
      expect(ours(md), md).not.toBe(await remark(md));
    }
  });

  it("o build recusa contrato com callback, duas formas de autenticação ou descrição rica", () => {
    expect(contractProblem(spec as Parameters<typeof contractProblem>[0])).toBeNull();
    const op = (extra: object) => ({
      paths: { "/v1/x": { post: { description: "Cria.", ...extra } } },
    });
    const bearer = [{ bearerAuth: [] }];
    expect(contractProblem(op({ security: bearer }))).toBeNull();
    expect(contractProblem(op({ callbacks: { aviso: {} } }))).toBe(
      "Callbacks sem interface na referência da API: post /v1/x",
    );
    expect(contractProblem(op({ security: [...bearer, { apiKey: [] }] }))).toBe(
      "Mais de uma forma de autenticação na referência da API: post /v1/x",
    );
    // A global alternative counts when the operation does not override it.
    expect(contractProblem({ ...op({}), security: [...bearer, { apiKey: [] }] })).toMatch(
      /^Mais de uma forma de autenticação/,
    );
    expect(contractProblem(op({ description: "Um **aviso**." }))).toMatch(
      /^Descrição de docs\/v1\.0\/openapi\.json com Markdown além de parágrafo e código \(marcação em linha\)/,
    );
  });
});
