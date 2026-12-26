---
name: ketchup
description: "Só por invocação do dev: retomar uma thread antiga, encerrando o trabalho que não faz mais sentido ou modernizando-o e resumindo onde parou."
disable-model-invocation: true
---

# Ketchup

Traga o dev de volta a uma thread antiga com o mínimo de carga, ou limpe-a se
o trabalho não é mais necessário.

Pedir `ketchup` autoriza fechar as PRs e issues abertas por esta thread,
comentar no PR de um colega na passagem, rebase com `--force-with-lease`,
limpar os recursos iniciados pela tarefa e encerrar a thread no caso DROP.
Nunca mergeia nem fecha PR de colega. Todo comentário no GitHub usa
[leaving-pr-comments](../leaving-pr-comments/SKILL.md).

## 1. O trabalho ainda é necessário?

Busque a `origin` e confira no GitHub ao vivo e na `main` atual:

- a nossa PR já foi mergeada ou fechada?
- o problema ainda existe na `main` (não foi corrigido, removido ou
  tornado obsoleto por arquitetura nova)?
- um colega já está mais adiante (correção mergeada ou PR aberta mais
  avançada)?
- ainda vale a atenção do dev?

Escolha **DROP** só com evidência clara. Na dúvida, **CONTINUE**.

## 2A. DROP: feche, avise, limpe, encerre

1. **Feche** as PRs abertas desta thread e as issues obsoletas que ela abriu,
   com uma linha de motivo. Se fecha em favor de uma PR aberta de colega,
   deixe a issue compartilhada aberta para a PR dele fechar.
2. **Avise:** nesse caso, comente na PR do colega que a nossa (com link) foi
   fechada em favor da dele e peça que ele avise o dev se a dele não for
   mergeada.
3. **Limpe** só pelo identificador registrado (id da tarefa, PID conferido
   pela linha de comando, nome do worktree): servidores, watchers, túneis,
   deployments Convex locais. Nunca por porta, nome de processo ou padrão.
   No worktree da thread, rode `bun run worktree:finish --no-sweep` se a
   branch foi mergeada. Se a PR foi fechada sem merge, o `finish` recusa: use
   `bun run worktree settle`, que para os processos e libera a porta do
   frontend sem apagar a branch nem o banco. Deixe dados compartilhados e alterações do dev
   intactos e anote-os. No T3, chame `unwatch_pull_request` se houver watch.
4. **Encerre:** se cada fechamento e comentário deu certo, chame
   `t3_thread_organize` com `settle` como última ferramenta no T3 e deixe um
   recibo curto. Se algo falhou, relate o bloqueio e deixe a thread aberta.

## 2B. CONTINUE: modernize e explique

1. **Modernize** com [modernize](../modernize/SKILL.md). Sem PR ainda, faça
   rebase de uma branch local limpa sobre a `main` e deixe alterações não
   commitadas intactas. Se o objetivo vale mas a implementação não cabe mais,
   pare antes do push e anote a menor reescrita.
2. **Explique** com a thread aberta, em português simples, para o dev ler em 15
   segundos (sem log de commits nem narração do diff):
   - **O que é:** uma frase sobre o problema e por que ainda importa.
   - **Onde está:** link da PR ou issue, o que já existe, estado do rebase e
     de CI e revisão ao vivo.
   - **O que falta:** de 1 a 3 itens reais.
   - **Próximo passo:** uma ação ou decisão, com a recomendação primeiro.
