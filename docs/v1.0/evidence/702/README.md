# Landing com o que vale na produção (#702)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/702).
> `media.sha256` confere qualquer cópia.

Capturas de 11/12/2026 da landing servida por `vp dev` no worktree local
("depois") e do site publicado em `https://nfe.freecorps.com.br/`, na `main`
`70e3ad63` ("antes"), em 1440×900 e 375×900, com `prefers-reduced-motion`
ligado, pelo roteiro `shots.mjs` (Playwright, Chromium):

```sh
node docs/v1.0/evidence/702/shots.mjs http://localhost:<porta>/ depois <pasta>
node docs/v1.0/evidence/702/shots.mjs https://nfe.freecorps.com.br/ antes <pasta>
```

O roteiro tira o cabeçalho fixo do fluxo (`position: absolute`, com a CSP
ignorada só na captura) para ele não cobrir o topo de cada seção.

## Resultado

- Rolagem horizontal da página (`scrollWidth - clientWidth`): 0 px em 1440 e
  em 375, antes e depois.
- Documentos: NF-e, NFC-e e CT-e marcados "Disponível", com "importação" no
  código; só o MDF-e "Previsto". Título "Quatro modelos importados, um
  emitido."
- Cobertura: "4 modelos importados", "1 modelo emitido", "2 NFS-e de
  produção, de teste e canceladas"; os caminhos de captura e emissão levam a
  `/docs/captura-nfe` e `/docs/emitir-nfse`.
- Planos: a frase "a contratação ainda não abriu" deu lugar à contratação
  pelo painel, em Uso e plano, com o botão "Criar conta e escolher o plano"
  na largura do texto em 1440 e em 375; a linha "Importações por mês no
  sandbox" e, no Gratuito, a cota de 100 notas novas da captura em produção.
- Assinatura do webhook: `t=<ms>;k=1,v1=<64 hex>`; em 375, a linha do
  replay corta com reticências, como as demais.

## Arquivos

| Captura                      | Mostra                                          |
| ---------------------------- | ----------------------------------------------- |
| `depois-1440-documentos.png` | Os seis modelos e o estado de cada um           |
| `depois-1440-caminhos.png`   | "O que cada caminho pede", com os links de guia |
| `depois-1440-planos.png`     | Planos com a chamada para a contratação         |
| `depois-375-cobertura.png`   | Cobertura, contadores e caminhos no telefone    |
| `depois-375-planos.png`      | Planos no telefone                              |

O conjunto completo (antes e depois de oito seções nas duas larguras) ficou
fora do Git pelo orçamento de
[EVIDENCE-STORAGE.md](../../EVIDENCE-STORAGE.md#orçamento-no-git);
`media.sha256` traz o hash das capturas versionadas.
