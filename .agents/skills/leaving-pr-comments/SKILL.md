---
name: leaving-pr-comments
description: "Formatar todo comentário que o agente deixa no GitHub em nome do dev. Use sempre que for comentar em PR ou issue, responder a revisor ou bot, ou explicar por que um achado foi recusado."
---

# Comentários no GitHub

Todo comentário escrito pelo agente em nome do dev começa com esta nota:

```md
> [!NOTE]
> 🤖 **<modelo> respondendo em nome de <usuário>**

O comentário começa aqui.
```

`<modelo>` é o nome legível do modelo que escreveu, como o harness informa
(mesmo que seja mais novo que o seu corte de treino; sem modelo exposto, só o
harness). `<usuário>` é o login do GitHub do dev (`gh api user --jq .login`).
A atribuição fica dentro da nota e a resposta fora dela, sem linha
horizontal, título, assinatura ou segunda atribuição.

Vale para comentário de PR ou issue, comentário inline, resposta a bot ou
revisor e a explicação antes de resolver ou recusar um achado. Não vale para
descrição de PR, mensagem de commit ou texto que o dev pediu para publicar
literalmente.

## O texto

Em pt-BR, direto:

- comece pela conclusão;
- cite o código, o comportamento, o check ou o repro que sustenta;
- sem enchimento, agradecimento protocolar ou narração de estado;
- separe o fato verificado da sua opinião.

## Publicar

1. Escreva num arquivo UTF-8 e passe por
   `node scripts/public-copy/scan-public-text.mjs <arquivo>`; releia procurando
   nomes de cliente e de pessoa, que o script não pega.
2. Publique por arquivo: `gh pr comment <n> --body-file <arquivo>`, ou
   `gh api .../pulls/<n>/comments/<id>/replies -X POST --input <arquivo.json>`
   para responder numa thread.
3. Confira que o GitHub devolveu a URL do comentário. Resolva a thread só
   depois de a resposta estar publicada.
