import { describe, expect, it } from "vite-plus/test";
import { QUERY_RENDER_CHARS, selection } from "./documentRender";
import { selectedPlan, type ContentNeed, type ContentPlan } from "./documentContentPlan";

const history = (needs: ContentNeed[]): ContentPlan => ({
  renderer: "history",
  data: needs.map((_, index) => ({
    id: `v${index}`,
    processorVersion: "p",
    completedAt: 1,
    code: "C",
  })),
  needs,
});
const inline = (key: string, result: string): ContentNeed => ({
  key,
  want: { result: true },
  inline: { result },
});

describe("selection (#640)", () => {
  it("renderiza na query o conteúdo inline e a página sem conteúdo", () => {
    const selected = selection(history([inline("v0", '{"x":1}')]));
    expect(selectedPlan(selected)).toBeNull();
    expect(JSON.parse(selected)).toEqual([
      { id: "v0", processorVersion: "p", completedAt: 1, code: "C", result: '{"x":1}' },
    ]);
    expect(JSON.parse(selection(history([])))).toEqual([]);
  });

  it("devolve o plano quando uma necessidade está no blob, mesmo com as outras inline", () => {
    const plan = history([
      inline("v0", '{"x":1}'),
      {
        key: "v1",
        want: { result: true },
        blob: { storageId: "s1", contentSha256: "a", contentSize: 1, format: "gzip-json/1" },
      } as ContentNeed,
    ]);
    expect(selectedPlan(selection(plan))).toEqual(plan);
  });

  it("deixa para a action Node o conteúdo inline acima do teto da query", () => {
    const half = "x".repeat(QUERY_RENDER_CHARS / 2);
    const plan = history([inline("v0", half), inline("v1", `${half}x`)]);
    expect(selectedPlan(selection(plan))).toEqual(plan);
    expect(selectedPlan(selection(history([inline("v0", half), inline("v1", half)])))).toBeNull();
  });
});
