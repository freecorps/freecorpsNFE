# Sefin restrita no leiaute 1.02

Janelas de produção restrita de 28/12/2026 em UTC (noite de 27/12 em Brasília)
no perfil hospedado `prod:elated-possum-295`, pelo roteiro da fase 3 de
[emissao-nfse.md](../../../../operacao/emissao-nfse.md#fase-3-produção-restrita),
para provar a DPS e o pedido de cancelamento no pacote de XSD de 08/12/2026
([#1568](https://github.com/freecorps/freecorpsNFE/pull/1568)). Nenhum dado de
produção fiscal foi tocado: só a produção restrita (`tpAmb` 2) e o ambiente
sandbox da plataforma.

| Campo    | Valor                                                             |
| -------- | ----------------------------------------------------------------- |
| Operador | Agente de código, com a autorização do mantenedor na sessão       |
| Empresa  | Freecorps, A1 versão 1 do cofre, ativo                            |
| Pedido   | REST hospedada, com uma chave de API sandbox criada para a janela |
| SHA      | `89c01f3` no `/health`                                            |

## Janelas

| Janela | Aberta    | Fechada   | Resultado                                                               |
| ------ | --------- | --------- | ----------------------------------------------------------------------- |
| 1      | 00:34:36Z | 00:34:53Z | Probe 404 na Sefin; o script do operador parou antes de pedir a emissão |
| 2      | 00:34:59Z | 00:35:32Z | Probe 404; exportação autorizada e cancelada                            |

## Emissão e cancelamento

Exportação do Simples de Campinas pela regra C6, competência 2026-12, USD
`1.00`, "TESTE DE INTEGRAÇÃO - SEM VALOR FISCAL", tomador fictício nos EUA,
sem NIF (`nifAbsence` 2).

| Etapa        | Resultado                                                    |
| ------------ | ------------------------------------------------------------ |
| Aceite       | `sefin-nacional`, `producao-restrita`, série 2 nº 100005     |
| Envio        | `authorized` em 10 s, NFS-e nº 4, sem rejeição               |
| PTAX         | 5,677900 do boletim de 24/12/2026, `brlAmount` 5,68          |
| Cancelamento | Motivo `9`, `registered` em 5 s, sequência 1, sem rejeição   |
| Estado final | `cancelled`                                                  |
| Versões      | `NFSe`, `DPS`, `evento` e `pedRegEvento` com `versao="1.02"` |
| Chave        | Com letras no código (`DDS9` nas posições 46 a 49)           |
| Documento    | `documents/1` publicado, `full-xml`, `cancelled`             |

A nota lida é a primeira do fisco com letras no código da chave: o leitor
anterior à [#1567](https://github.com/freecorps/freecorpsNFE/pull/1567) a
recusaria.

| Artefato         | Tamanho | sha256                                                             |
| ---------------- | ------: | ------------------------------------------------------------------ |
| `dps`            |    5476 | `a303346a62faae872bae1994f5bc4fb599c821de3ec887513f3c6c39825254f0` |
| `nfse`           |   10174 | `ba5ce6c217e1dfd2e4d2f566f4dcae767c0e70fd4170c05619de285e8088bec9` |
| `danfse`         |   14056 | `f174fb530540623a4f6fc89c9384be7b19d8a51dd05c2defaf76d7d009ccb5e9` |
| `cancel-request` |    4382 | `fe15ccb65fc6799f6236297f54b43917d0269f08e16634813e7e51a92fb88bac` |
| `cancel-event`   |    8470 | `a733f5c07b427dbd3c6a5b65bc2f05e95f98c1800d2f49be4a8603bb3bac1868` |

## Adesão

| Fonte                    | `aderenteAmbienteNacional` | `aderenteEmissorNacional` |
| ------------------------ | -------------------------: | ------------------------: |
| ADN de produção restrita |                          1 |                         1 |
| ADN de produção          |                          1 |                         0 |

Não estão aqui: ids do deployment, a chave de acesso, o XML, o PDF, a chave de
API e o keyring. Uma nova janela continua a série 2 a partir de 100006.
