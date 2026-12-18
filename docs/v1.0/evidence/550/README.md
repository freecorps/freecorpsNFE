# Recuperação de NF-e pela chave no Ambiente Nacional (#550)

Prova parcial de 18/12/2026, em Produção, no deployment hospedado
(`APP_ENV=installation`), pela empresa da própria Freecorps, com a captura
fiscal liberada, ativa e com A1 válido. O mantenedor autorizou as duas
consultas. A empresa não tinha nenhuma NF-e destinada a ela, então a chave
pedida foi fictícia, montada com os dados de exemplo do repositório e o dígito
verificador certo, sem vínculo com a empresa: a consulta prova a ida e a volta
real e o desfecho de uma chave que a fonte recusa, não o de uma nota que
volta.

## O que foi exercitado

Painel › Empresa › Captura › "Recuperar NF-e pela chave", em Produção, por uma
pessoa com papel Proprietário. Chave com sufixo `…6784`, modelo 55, UF 35,
emitida em 12/2026.

1. **Primeira consulta**, às 15h23 (operação `…mad60`). O Ambiente Nacional
   respondeu `cStat 217`, com `tpAmb`, `verAplic`, `cStat`, `xMotivo` e
   `dhResp`, sem `ultNSU` nem `maxNSU`. O leitor recusou a resposta pelo XSD,
   que exige os dois campos, e a operação terminou em
   `SOURCE_RESPONSE_INVALID`. A resposta ficou guardada, com o hash conferido
   pelo `captureKeyWorker:diagnose` da #929, que deu a causa.
2. **Correção** na #931: uma recusa sem os dois campos segue pelo `cStat`.
3. **Segunda consulta**, depois do deploy da #931 (`91548e9`, operação
   `…ma8tb`). Desfecho `unavailable`, `status: "217"`, nenhum envelope. A tela
   diz "A Receita recusou a consulta (código 217)".

Nas duas consultas, a captura continuou ativa, com o NSU persistido, o último
NSU e o maior NSU da fonte inalterados. Nenhum documento entrou em Documentos ›
Produção, e nenhuma manifestação foi enviada.

## O que ficou sem prova

- Os desfechos `document` (138 com `procNFe`) e `summary` (138 com `resNFe`)
  numa resposta real. Eles pedem uma NF-e destinada à empresa e emitida há
  menos de 90 dias (#932).
- O original cifrado das respostas. O bucket de evidências ainda não existe
  ([evidência restrita](../../EVIDENCE-STORAGE.md#evidência-restrita)): as
  respostas brutas ficam no storage do deployment, ligadas às operações acima.
