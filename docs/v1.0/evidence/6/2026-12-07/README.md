# Sefin restrita no leiaute de 24/11/2026

Janelas de produção restrita de 07/12/2026 no perfil hospedado
`prod:elated-possum-295` (`PRODUCT_ENV=sandbox`, `FISCAL_ENV=disabled`,
`FNFE_ISSUANCE_FISCAL` ausente), pelo roteiro da fase 3 de
[emissao-nfse.md](../../../../operacao/emissao-nfse.md#fase-3-produção-restrita),
para a [#6](https://github.com/freecorps/freecorpsNFE/issues/6): provar a
DPS da produção restrita no pacote de XSD de 24/11/2026 (#296). Nenhum dado
de produção fiscal foi tocado: só a produção restrita (`tpAmb` 2) e o
ambiente sandbox da plataforma.

| Campo    | Valor                                                             |
| -------- | ----------------------------------------------------------------- |
| Operador | Agente de código, com a autorização do mantenedor na sessão       |
| Empresa  | Freecorps, A1 versão 1 do cofre, ativo e válido até 25/09/2027    |
| Pedido   | REST hospedada, com uma chave de API sandbox criada para a janela |
| SHA      | `27d57c9` (#304) no `/health`, nas janelas 3 a 5                  |

## Janelas

| Janela | Aberta    | Fechada   | Resultado                                                                                 |
| ------ | --------- | --------- | ----------------------------------------------------------------------------------------- |
| 1      | 11:51:49Z | 11:52:13Z | Probe: Sefin restrita respondeu 400 à consulta da DPS impossível; fechada sem emitir      |
| 2      | 12:05:15Z | 12:05:35Z | Com a #303, o 400 trouxe E2400 ("O ID da DPS deve conter 42 números"); fechada sem emitir |
| 3      | 12:25:42Z | 12:25:56Z | Com a #304, probe 404 na Sefin; o pedido parou no Cloudflare (1010) e nada foi reservado  |
| 4      | 12:26:25Z | 12:26:44Z | Probe 404; exportação aceita e autorizada                                                 |
| 5      | 12:27:22Z | 12:27:35Z | Cancelamento registrado                                                                   |

A causa do 400: a Sefin restrita passou a recusar o Id da DPS com o prefixo
"DPS" na consulta `GET /dps/{id}`; em 16/11/2026 o mesmo pedido respondia 404. A #304 passou a consultar a Sefin pelos 42 dígitos.

Entre as janelas 4 e 5, o script do operador leu errado a consulta da
emissão (faltava `companyId` na query) e fechou a janela antes do
cancelamento. A emissão já estava autorizada. O cancelamento foi feito na
janela 5, reaberta para isso, como pede o roteiro.

## Emissão e cancelamento

Exportação do Simples de Campinas pela regra C6, competência 2026-12, USD
`1.00`, "TESTE DE INTEGRAÇÃO - SEM VALOR FISCAL", tomador fictício nos EUA,
sem NIF (`nifAbsence` 2).

| Etapa        | Resultado                                                   |
| ------------ | ----------------------------------------------------------- |
| Aceite       | `sefin-nacional`, `producao-restrita`, série 2 nº 100003    |
| Envio        | `authorized`, uma submissão, NFS-e nº 3, sem rejeição       |
| PTAX         | 5,693400 do boletim de 04/12/2026 (sexta), `brlAmount` 5,69 |
| Cancelamento | Motivo `9`, `registered` em 3 s, sequência 1, sem rejeição  |
| Estado final | `cancelled`                                                 |

| Artefato         | Tamanho | sha256                                                             |
| ---------------- | ------: | ------------------------------------------------------------------ |
| `dps`            |    5396 | `47c1597169e4aa9943a61811051dbde31db29c67c56023f29c52c4cd2040517a` |
| `nfse`           |   10094 | `fed9a69981abd2729b80ea3c0858e76be71da99dd2003d901c4e662ab523944f` |
| `danfse`         |   15292 | `e35af9f78b4e684d48d1480fcc31810f836c8112494d27a7326ca401c280f2fd` |
| `cancel-request` |    4382 | `815061e0e76bee6f2733be9da6da6587e4a6ef91ed8676f261dd0288cee83f76` |
| `cancel-event`   |    8470 | `2b2df36afcbe78d691d4015df588bc2d12ff6a11db10248fa4e7ac519a2f0891` |

## Adesão

| Fonte                    | `aderenteAmbienteNacional` | `aderenteEmissorNacional` |
| ------------------------ | -------------------------: | ------------------------: |
| ADN de produção restrita |                          1 |                         1 |
| ADN de produção          |                          1 |                         0 |

O ADN de produção continua com `aderenteEmissorNacional` 0 para Campinas.
A homologação da IMA respondeu 403 (`ADN_ACCESS_DENIED`) ao probe; desde
01/11/2026, o Simples de Campinas vai à Sefin, e a IMA não foi usada.

Não estão aqui: ids do deployment, a chave de acesso, o XML, o PDF, a chave
de deploy, a chave de API e o keyring. Uma nova janela continua a série 2 a
partir de 100004.
