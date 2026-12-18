# ADN de produção: distribuição de DF-e da Freecorps

Leituras de 18/12/2026 da fila de DF-e do ADN de produção
(`adn.nfse.gov.br`), para a
[#16](https://github.com/freecorps/freecorpsNFE/issues/16), pela operação
`distribution` do `nfse-fiscal.yml`
([Distribuição do ADN](../../../../plataforma/ISSUANCE.md#distribuição-do-adn)).
Só `GET`, com o A1 da própria Freecorps, autorizado pelo mantenedor na
sessão: nada foi emitido, cancelado nem confirmado no ADN. Este registro traz
só contagens e o que a API respondeu; chaves, CNPJs de terceiros, valores e
XML ficam fora, e a chave inteira de cada documento só no recibo selado do
run.

| Campo    | Valor                                                 |
| -------- | ----------------------------------------------------- |
| Operador | Agente de código, com a autorização do mantenedor     |
| Empresa  | Freecorps, emissão real liberada no site, A1 do cofre |
| Alvo     | `adn.nfse.gov.br/contribuintes`, produção (`tpAmb` 1) |
| Política | Probe de produção, histórico em `issuanceProbeEvents` |

## Rodadas

Cada rodada mudou uma coisa só, a partir do que a anterior respondeu.

| Run                                                                               | SHA no site | O que a consulta levava                          | Resposta da fila                                             |
| --------------------------------------------------------------------------------- | ----------- | ------------------------------------------------ | ------------------------------------------------------------ |
| [50312858764](https://github.com/freecorps/freecorpsNFE/actions/runs/50312858764) | `4335a86a`  | NSU 0; depois `tipoNSU=DISTRIBUICAO&lote=true`   | 400 com o envelope, nas duas                                 |
| [50315650941](https://github.com/freecorps/freecorpsNFE/actions/runs/50315650941) | `03b05eab`  | NSU 1; depois os mesmos parâmetros               | 400 `REJEICAO`, sem itens em `Erros` nem `Alertas`           |
| [50318356101](https://github.com/freecorps/freecorpsNFE/actions/runs/50318356101) | `422f8d30`  | Igual à anterior, lendo os parâmetros do OpenAPI | Igual; o OpenAPI lista `cnpjConsulta`, `cpfConsulta`, `lote` |
| [50320858129](https://github.com/freecorps/freecorpsNFE/actions/runs/50320858129) | `23550eb1`  | NSU 1 com `cnpjConsulta` do certificado          | 200 `DOCUMENTOS_LOCALIZADOS`, fila até o fim                 |

## O que a quarta rodada mostrou

- **Fila.** 62 registros, NSU 2 a 63, sem lacuna nem repetição: 50 na
  primeira página, 12 na segunda (pedida no NSU 51) e 404 com `E2220`
  `NENHUM_DOCUMENTO_LOCALIZADO` no NSU 63. Os registros começam em janeiro de
  2026, antes da primeira emissão pela plataforma.
- **Cursor.** A consulta é exclusiva: pedido o NSU 1, o primeiro registro é o
  2; pedido o 51, o 52. O NSU 1 fica para a leitura que começa em 0.
- **Repetição.** A releitura do NSU 1 devolveu os mesmos 50 NSU com os mesmos
  SHA-256 de XML: ler não consome a fila.
- **Conteúdo.** 59 NFS-e e 3 eventos `CANCELAMENTO`, todos com XML legível:

  | Grupo do CNPJ da Freecorps no XML | Saiu da plataforma | Quantidade |
  | --------------------------------- | ------------------ | ---------- |
  | `emit` e `prest` (emitente)       | Não                | 17         |
  | `emit` e `prest` (emitente)       | Sim                | 2          |
  | `toma` (tomadora)                 | Não                | 40         |
  | Evento, sem CNPJ lido             | Não se aplica      | 3          |

  As duas que saíram da plataforma são as notas de produção de 08/12 e
  09/12/2026, cada uma seguida, no NSU seguinte, de um evento de cancelamento. As 17 emitidas pela
  Freecorps sem casar com uma emissão do site saíram por outro emissor: são
  as NFS-e emitidas fora do Freecorps que a #16 pedia.

- **OpenAPI.** `/contribuintes/swagger/v1/swagger.json`, "API NFS-e - ADN
  Contribuinte" v1, três rotas. O SHA-256 mudou entre as leituras do mesmo
  dia (`32c9dc2b…`, `5d8a07ea…`, `22c33904…`).

## O que continua sem prova

- Limites de consumo: nenhuma rodada recebeu 429, e o transporte do probe
  não devolve `Retry-After`.
- Eventos de substituição e de ofício: a fila só trouxe cancelamentos.
- Notas de sistema municipal compartilhadas com o ADN: nenhuma foi
  identificada como tal.
- O NSU 1 e a comparação entre começar em 0 e em 1, que dependem da leitura
  com o começo em 0.
