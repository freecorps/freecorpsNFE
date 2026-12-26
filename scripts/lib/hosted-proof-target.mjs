import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isSharedTarget } from "./fiscal-proof-plan.mjs";

/**
 * Alvo de uma prova hospedada: um deployment `dev` isolado, com a referência da prova.
 * Produção, validação persistente e desenvolvimento compartilhado são recusados pelo nome.
 * @returns {{ name: string, type: string, reference: string }}
 */
export function readProofTarget(file, reference) {
  const target = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(target.type, "dev", "A prova exige um deployment dev isolado");
  assert.equal(target.reference, reference, "O alvo não tem a referência desta prova");
  assert.match(target.name, /^[a-z]+-[a-z]+-\d+$/, "Nome de deployment inválido");
  assert.ok(!isSharedTarget(target.name), "O alvo é um deployment compartilhado; nada foi escrito");
  return target;
}

/**
 * Última conferência antes de trocar variáveis ou publicar. 404 é o deployment novo, ainda sem
 * código; o que já responde precisa ser um alvo de prova em sandbox, com o fisco desligado.
 */
export async function assertProofTargetWritable(target) {
  const response = await fetch(`https://${target.name}.convex.site/health`, {
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return;
  assert.equal(
    response.status,
    200,
    `/health do alvo respondeu ${response.status}; nada foi escrito. Corrija as variáveis dele ou crie outro alvo`,
  );
  const health = await response.json();
  assert.equal(health.appEnv, "validation", "O alvo não é de prova; nada foi escrito");
  assert.equal(health.productEnv, "sandbox", "O alvo não é sandbox; nada foi escrito");
  assert.equal(health.fiscalEnv, "disabled", "O alvo está com o fisco ligado; nada foi escrito");
}
