import { statSync } from "node:fs";
import type { TestSequencer, TestSpecification, Vitest } from "vite-plus/test/node";

/**
 * O sequenciador padrão do Vitest ordena os arquivos por nome de projeto antes
 * da duração. Com seis projetos, o teste mais lento do último em ordem
 * alfabética (`tooling`) começava depois de quase todos e alongava a suíte.
 * Aqui a fila é uma só: primeiro o que falhou, depois o que ainda não tem
 * duração registrada (os maiores arquivos antes) e então os mais longos.
 * Ordem não muda resultado: cada arquivo roda isolado ou, nas áreas `shared`,
 * recebe o worker limpo (tests/setup/file-isolation.ts).
 */
export class DurationSequencer implements TestSequencer {
  private readonly ctx: Vitest;
  private readonly sizes = new Map<string, number>();
  constructor(ctx: Vitest) {
    this.ctx = ctx;
  }

  private sizeOf(moduleId: string) {
    let size = this.sizes.get(moduleId);
    if (size === undefined) {
      try {
        size = statSync(moduleId).size;
      } catch {
        size = 0;
      }
      this.sizes.set(moduleId, size);
    }
    return size;
  }

  shard(): never {
    throw new Error("A suíte não usa --shard; DurationSequencer não divide arquivos.");
  }

  sort(files: TestSpecification[]) {
    const { cache } = this.ctx;
    return [...files].sort((a, b) => {
      const order = a.project.config.sequence.groupOrder - b.project.config.sequence.groupOrder;
      if (order !== 0) return order;
      const resultA = cache.getTestSpecificationResult(a);
      const resultB = cache.getTestSpecificationResult(b);
      if (!resultA || !resultB) {
        if (resultA || resultB) return resultA ? 1 : -1;
        return this.sizeOf(b.moduleId) - this.sizeOf(a.moduleId);
      }
      if (resultA.failed !== resultB.failed) return resultA.failed ? -1 : 1;
      return resultB.duration - resultA.duration;
    });
  }
}
