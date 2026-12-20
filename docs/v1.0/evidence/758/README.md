# Criar conta e escolher o plano termina em Uso e plano (#758)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/758).
> `media.sha256` confere qualquer cópia.

Rodada de 12/12/2026 no worktree local, com Convex local (`bun run dev`) e
Chromium headless do Playwright, pelo roteiro
`node --experimental-strip-types apps/console/e2e/task-entry.mjs`
([navegador.md](../../../desenvolvimento/navegador.md#jornada-da-tarefa-pelo-cadastro)).
Contas e organizações sintéticas, criadas pelo próprio roteiro.

## O que foi exercitado

Numa sessão nova, a landing em `/#planos`, o clique em "Criar conta e escolher
o plano", o cadastro, a verificação pelo código do e-mail local e a criação da
primeira organização. Endereços observados, em ordem:

1. `/signup?redirect=%2Fconsole%3Fdestino%3Dplano`
2. `/app?destino=plano`
3. `/app/<endereço>/usage`, com o título "Plano e cobrança" visível

A mesma rodada repetiu a jornada da tarefa (#510): "Experimentar com dados
fictícios" continua em `/app/<endereço>?tarefa=importar`, com "Importar XML"
escolhida, e "Criar conta" com a sessão aberta vai direto ao mesmo Início.

## Resultado

![Uso e plano depois do cadastro, 1280 × 800](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/758/depois-1280x800-uso-e-plano.png)

No ambiente local o catálogo de planos fica desligado, por isso a tela diz que
a contratação está indisponível; na produção, a mesma seção lista os planos à
venda (BILLING.md). Hash da captura em [media.sha256](media.sha256).
