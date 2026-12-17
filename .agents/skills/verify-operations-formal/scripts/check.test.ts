import { describe, expect, it } from "vite-plus/test";
import { classify, configNames, expectations, selectConfigs } from "./check.mjs";

const clean = [
  "Model checking completed. No error has been found.",
  "Progress(27): 7.626.897 states generated, 2.036.679 distinct states found",
  "1095665 states generated, 283010 distinct states found, 0 states left on queue.",
].join("\n");
const violation = (name: string) =>
  [
    `Error: Invariant ${name} is violated.`,
    "Error: The behavior up to this point is:",
    "55679 states generated, 22586 distinct states found, 9437 states left on queue.",
  ].join("\n");

describe("check.mjs do modelo de operações", () => {
  it("aceita exploração completa sem erro só quando o esperado é nenhum erro", () => {
    expect(classify({ output: clean, exit: 0 }, null)).toEqual({
      ok: true,
      outcome: "no-error",
      states: 283010,
    });
    expect(classify({ output: clean, exit: 0 }, "AtMostOneEffect").ok).toBe(false);
  });

  it("aceita a quebra só pela violação da regra nomeada", () => {
    expect(classify({ output: violation("AtMostOneEffect"), exit: 12 }, "AtMostOneEffect")).toEqual(
      { ok: true, outcome: "violated:AtMostOneEffect", states: 22586 },
    );
    expect(classify({ output: violation("TypeOK"), exit: 12 }, "AtMostOneEffect").ok).toBe(false);
    expect(classify({ output: violation("AtMostOneEffect"), exit: 12 }, null).ok).toBe(false);
  });

  it("erro de sintaxe, deadlock ou interrupção não contam como aprovação nem como contraexemplo", () => {
    const parse = classify({ output: "***Parse Error***", exit: 150 }, null);
    expect(parse).toMatchObject({ ok: false, outcome: "failed:exit-150" });
    const deadlock = classify({ output: "Error: Deadlock reached.", exit: 11 }, "AtMostOneEffect");
    expect(deadlock).toMatchObject({ ok: false, outcome: "deadlock" });
    expect(classify({ output: "", exit: null }, null).ok).toBe(false);
    // A mensagem de violação sem o código 12 (processo morto, saída truncada) não basta.
    const killed = classify({ output: violation("AtMostOneEffect"), exit: null }, "AtMostOneEffect");
    expect(killed.ok).toBe(false);
  });

  it("recusa seleção vazia ou desconhecida em vez de aprovar sem rodar", () => {
    expect(() => selectConfigs([])).toThrow("--only sem configuração");
    expect(() => selectConfigs(["main", "nada"])).toThrow("configuração desconhecida: nada");
    expect(selectConfigs(["main"])).toEqual(["main"]);
    expect(selectConfigs(null)).toEqual(Object.keys(expectations));
  });

  it("cada configuração do modelo tem desfecho esperado, e cada esperado tem configuração", () => {
    expect(configNames()).toEqual(Object.keys(expectations).sort());
  });
});
