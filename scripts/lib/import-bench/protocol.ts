/**
 * Protocolo da medição da importação de NF-e (#924), fixado antes de qualquer candidata. As
 * etapas #925 a #927 são julgadas por estes números: mudá-los depois de medir uma candidata
 * invalida a comparação.
 */
export const LOADS = [
  /** Uma nota comum: o que uma integração espera ao enviar um arquivo. */
  { id: "1x20", files: 1, items: 20, rounds: 40 },
  /** O lote cheio: a carga principal. */
  { id: "20x20", files: 20, items: 20, rounds: 10 },
  /**
   * Uma nota grande, onde o XML mais pesa. São 300 itens, e não os 990 do leiaute: quando o
   * protocolo foi fixado, uma nota de 500 passava do limite de leitura do Convex em
   * `importProcessing.verifiedContent` (#940). Mudar a carga invalidaria as bases já medidas.
   */
  { id: "1x300", files: 1, items: 300, rounds: 10 },
] as const;
export type LoadId = (typeof LOADS)[number]["id"];
/** Cada rodada importa as notas numa organização nova e depois repete os mesmos bytes. */
export const VARIANTS = ["unique", "duplicate"] as const;
export type Variant = (typeof VARIANTS)[number];

/** Rodadas de cada carga descartadas depois de subir o backend, e reinícios para a partida fria. */
export const WARMUP_ROUNDS = 2;
export const COLD_STARTS = 5;
/** `processNfe` isolado, por itens da nota: voltas de aquecimento e amostras. */
export const STAGES = [
  { items: 1, warmup: 100, samples: 300 },
  { items: 20, warmup: 100, samples: 300 },
  { items: 100, warmup: 40, samples: 200 },
  { items: 300, warmup: 20, samples: 100 },
  { items: 990, warmup: 10, samples: 100 },
] as const;
export const COLD_PROCESSES = 10;

/**
 * Escolhidos por um piloto da mesma revisão medida duas vezes: o p50 do lote variou até 4% e o de
 * `availableMs` até 2%; o p95, até 9% na carga de 20 arquivos e até 30% nas de um arquivo, que por
 * isso não decidem por p95; a memória, até 4%.
 */
export const CRITERIA = {
  /** Redução mínima do p50 de `batchMs` (pedido do lote até a conclusão), nas notas inéditas. */
  minGainPct: 10,
  /** Aumento máximo do p50 de `availableMs` (confirmação até a nota publicada), em toda carga. */
  maxP50IncreasePct: 5,
  /** Aumento máximo do p95 de `availableMs`, só em `P95_LOAD`. */
  maxP95IncreasePct: 15,
  /** Aumento máximo do pico de memória do backend, do executor Node e do processo isolado. */
  maxMemoryIncreasePct: 10,
} as const;
/** A carga com amostra para julgar p95: 200 arquivos por execução. */
export const P95_LOAD: LoadId = "20x20";
