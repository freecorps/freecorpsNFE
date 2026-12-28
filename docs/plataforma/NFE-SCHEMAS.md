# Esquemas XML da NF-e

Catálogo dos esquemas do Portal Nacional da NF-e que a plataforma usa, a
decisão sobre cada pacote publicado e o procedimento para perceber um pacote
novo. O pacote `@freecorps/fiscal-nfe` valida offline contra o catálogo em
memória gerado deste manifesto; nada é baixado em tempo de execução
([README do pacote](../../packages/fiscal-nfe/README.md#corpus-xsds-e-provas)).

| Arquivo                                                       | O que guarda                                                                   |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `packages/fiscal-nfe/schemas/manifest.json`                   | URL, SHA-256 do ZIP, caminho no ZIP, SHA-256 e encoding de cada XSD fixado     |
| `packages/fiscal-nfe/schemas/portal-survey.json`              | A lista oficial do portal no último levantamento, com a decisão de cada pacote |
| `scripts/fiscal/sync-nfe-schemas.py`                          | Única entrada de XSD: baixa os pacotes revisados e recusa hash diferente       |
| `scripts/fiscal/check-nfe-schemas.mjs` (`bun run xml:portal`) | Compara o portal com o levantamento e, com `--hashes`, os ZIPs fixados         |

## Levantamento de 26/12/2026

Fonte: [lista de esquemas XML](https://www.nfe.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=BMPFMBoln3w=),
só a seção "VERSÕES OFICIAIS (em uso)" (27 pacotes); as de testes e as
anteriores não entram. A data e a decisão de cada pacote ficam em
`portal-survey.json`.

### Pacotes fixados

| Pacote local               | Pacote do portal                                                                                   | Usado para                                           |
| -------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `nfe-4.00-010i`            | PL 010i v1.03, pasta `NFe/` e dois XSDs de `Evento/`, NT 2025.002 v1.60 e NT 2026.011 (21/12/2026) | `NFe` e `nfeProc` 4.00; detalhe do evento 112110     |
| `nfe-4.00-010g`            | PL 010g v1.03, dois XSDs da pasta `Evento/` (26/10/2026)                                           | Detalhe do evento 110300                             |
| `events-1.00-alphanumeric` | PL 010d_v1.03, pasta `Evento/`, CNPJ alfanumérico (10/07/2026)                                     | Envelope `evento`/`procEventoNFe` 1.00               |
| `rtc-events-1.40`          | Eventos da NT 2025.002 v1.40, RTC (27/07/2026)                                                     | Detalhe do 112110 do emitente e de 112120 a 112150   |
| `cancellation-1.01`        | Evento Cancelamento (21/12/2018)                                                                   | Detalhe do 110111                                    |
| `correction-1.01`          | Evento CC-e v1.01 (30/05/2014)                                                                     | Detalhe do 110110                                    |
| `manifestation-1.01`       | Evento Manifestação do Destinatário v1.01 (30/05/2014)                                             | Detalhe de 210200, 210210, 210220 e 210240           |
| `distribution-1.04`        | Distribuição de DF-e v1.04 (03/07/2026)                                                            | `distDFeInt`, `retDistDFeInt`, `resNFe`, `resEvento` |

Do PL 010d_v1.03 entra só a pasta `Evento/`; o resto do pacote é leiaute da
NF-e (que vem do PL 010i) e cadastro CCC. Em relação ao 010d_v1.01, só o
`tiposBasico_v1.03.xsd` mudou, em comentários e anotações: os eventos já
aceitos validam igual e mantêm o fingerprint da evidência fiscal.

Da pasta `Evento/` do PL 010g entram só `e110300_v1.00.xsd` e o
`tiposBasico_v1.03.xsd` que ele inclui, em `nfe-4.00-010g/`. O PL 010i não
traz mais o 110300, e por isso o 010g continua fixado só para ele. Esse
`tiposBasico` difere das outras cópias (acrescenta `TCnpjBase`, usado em
`CNPJBasePSP`); como cada detalhe de evento inclui o `tiposBasico` da própria
pasta, os eventos já aceitos continuam validados como antes. O envelope do
110300 é o de `events-1.00-alphanumeric`. O `e110001_v1.00.xsd` fica de fora,
porque o cancelamento de evento continua sem suporte (abaixo).

Do PL 010i entram a pasta `NFe/` e, da pasta `Evento/`, só o `e112110_v1.00.xsd`
e o `tiposBasico_v1.03.xsd` que ele inclui, gravados em `nfe-4.00-010i/`. Esse
`e112110` aceita `tpAutor` 2, o destinatário (NT 2026.011, #958; abaixo, em
[Autor dos eventos do emitente](#autor-dos-eventos-do-emitente)), e valida só o
112110 com `tpAutor` 2. O do emitente continua validado pelo `rtc-events-1.40`:
o XSD novo exige `detEvento/@versao`, que o anterior não exigia, e um evento já
aceito leria diferente ao ser reprocessado. O `e110001` da mesma pasta fica de
fora até a #955.

### O que o PL 010i v1.03 muda e o que ele não traz

Em `NFe/`, comparado byte a byte com o v1.02, o pacote só afrouxa dois pontos,
os dois da NT 2025.002 v1.60: `cIdentProd` pode se repetir até 500 vezes no
`identProd`, e o `vBCIBSCBS` do total passa a ser facultativo. Nenhuma nota
aceita pelo v1.02 é recusada. O `e112110` e o `tiposBasico_v1.03.xsd` têm os
mesmos bytes. O `e110001` do pacote, que continua de fora, lista o 110300 entre
os eventos canceláveis, como a regra P23-10 da NT 2026.011 desde a v1.01, de
24/12/2026: a leitura do cancelamento segue na #955.

**Nenhum pacote publicado até 26/12/2026 traz os campos das NT 2026.012 e
2026.013**, nem na lista oficial nem na de testes. O XSD oficial não se edita,
então a nota que os trouxer falha no XSD: o original fica guardado, assinatura e
identidade são conferidas, a situação é `unknown` e o DANFE sai com a marca
"SEM VALOR FISCAL" (prova: `packages/fiscal-nfe/danfe.test.ts` › "gIS e v*Final
só falham no XSD: assinatura, identidade e original intactos"). As datas são das
próprias NTs:

| Campos                                                                                             | NT             | Testes     | Produção   | Obrigatório             |
| -------------------------------------------------------------------------------------------------- | -------------- | ---------- | ---------- | ----------------------- |
| `gIS` e o que ele contém                                                                           | 2026.013 v1.00 | 25/01/2027 | 02/02/2027 | Conforme `cClassTribIS` |
| `vUnComFinal`, `vProdFinal`, `v*Liq` e `v*Final` de desconto e despesas, `v*LiqTot` e `v*FinalTot` | 2026.012 v1.00 | 25/01/2027 | 15/03/2027 | 05/04/2027              |

O pacote que os trouxer precisa estar fixado antes de 02/02/2027 para o `gIS` e
de 15/03/2027 para os valores finais (#1417). Ao fixá-lo, mude também
`DANFE_GENERATOR_VERSION`: sem isso, o PDF com a marca continua no cache.

### O que o PL 010i recusa e o PL 010g aceitava

A comparação dos XSDs de `NFe/`, sem comentários, mostra só acréscimos
opcionais, com duas exceções:

- **`gTransfCred` exige `competApur`.** Uma nota de transferência de crédito
  (CST 800) autorizada antes do 010i pode não ter o elemento. Importada agora,
  ela falha no XSD, com o original preservado e a situação `unknown`; se já
  tinha sido aceita, reprocessá-la marca `PROCESSING_DISAGREEMENT`. Aceitá-la
  pediria escolher o pacote pela data da nota, o mesmo custo dos leiautes
  anteriores (abaixo).
- **`gPgtoVinc` não admite `nPag` nem `idTransacao` repetidos.** O `xs:unique`
  do 010g não alcançava os elementos; o do 010i alcança. Uma nota assim,
  aceita pelo 010g, marca `PROCESSING_DISAGREEMENT` quando é reprocessada. Se o
  010f a tinha recusado antes, o conflito surge até sem reprocessar, na próxima
  vez em que a situação é recalculada (um evento novo, por exemplo).

`packages/fiscal-nfe/pl010i.test.ts` fixa as duas. Os campos novos ficam no XML
original, sem campo tipado no contrato: os de `imposto` e `total` aparecem em
`taxes` e `totals`, como qualquer campo desses grupos, e os demais em
`unsupportedFields`.

Uma nota recusada no XSD pelo 010g é lida de novo ao ser reprocessada, e a
interpretação nova substitui a anterior. A nota capturada em produção também,
mas só pelo painel: o reprocessamento de um original capturado
(`documents.reprocess_captured`, #962) vale como processamento da captura, não
como importação, que segue fechada em produção. Pela API o reprocessamento
continua pedindo `documents:import`, então uma chave de produção no site não o
alcança.

O ZIP dos eventos RTC publica `e112120_v1.00 .xsd`, com espaço antes da
extensão. O sincronizador grava o arquivo como `e112120_v1.00.xsd`, com os
bytes intactos, e o manifesto conserva o nome original em `archivePath`.

### Decisão por item da #389

| Item                                                           | Decisão | Motivo                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Eventos da Reforma Tributária (NT 2025.002 v1.40)              | Trazer  | Pacote no manifesto. Os cinco eventos do fornecedor que tratam da operação do comprador passam a ser aceitos; os demais tipos do pacote ficam adiados (tabela abaixo).                                                                                                                                                                                                |
| PL 010d_v1.03                                                  | Trazer  | Substitui o 010d_v1.01 como origem do envelope de eventos. Sem mudança de validação nos eventos aceitos (comparação acima).                                                                                                                                                                                                                                           |
| Averbação para exportação v1.01 (790700)                       | Adiar   | Evento da RFB sobre a exportação, de interesse do exportador. A captura recebe como destinatário, e o destinatário de uma exportação está fora do país.                                                                                                                                                                                                               |
| Conciliação Financeira (110750, 110751)                        | Adiar   | Sem evidência de que a distribuição a entregue ao destinatário (ver "Prioridade" abaixo).                                                                                                                                                                                                                                                                             |
| Insucesso na Entrega (110192, 110193)                          | Adiar   | Idem; evento logístico do emitente, sem efeito na situação da nota.                                                                                                                                                                                                                                                                                                   |
| Comprovante de Entrega (110130, 110131)                        | Adiar   | Idem; o par evento/cancelamento pede o vínculo entre eventos que a plataforma ainda não modela.                                                                                                                                                                                                                                                                       |
| Ator Interessado, transportador (110150)                       | Adiar   | Concede acesso ao XML a um transportador; não descreve a operação do destinatário.                                                                                                                                                                                                                                                                                    |
| EPEC (110140)                                                  | Adiar   | Contingência do emitente. A NF-e autorizada depois chega com o próprio protocolo, que é o que muda a situação aqui.                                                                                                                                                                                                                                                   |
| Suframa, vistoria e internalização (990900, 990910)            | Adiar   | Eventos do fisco para mercadoria destinada à Zona Franca; sem demanda das empresas cadastradas.                                                                                                                                                                                                                                                                       |
| Prorrogação de remessa para industrialização (111500 a 411503) | Adiar   | Pedido do emitente e resposta do fisco sobre suspensão do ICMS; não entra na captura de uma compradora.                                                                                                                                                                                                                                                               |
| Leiautes anteriores (PL 009x, versão 3.10)                     | Adiar   | A captura só alcança 90 dias, então recebe o leiaute vigente. Validar XML antigo exige escolher o pacote pela data de emissão e manter catálogos paralelos, o que muda o modelo de versões do processamento. A 4.00 continua validada contra o pacote fixado; 3.10 e anteriores seguem `XML_SCHEMA_UNSUPPORTED`. Volta à pauta com um pedido de importação de acervo. |
| Consulta GTIN, Consulta Situação                               | Excluir | São serviços de consulta, não documentos nem eventos recebidos.                                                                                                                                                                                                                                                                                                       |
| NFC-e (modelo 65), EPEC NFC-e e Cancelamento por Substituição  | Excluir | A plataforma 1.0 trata NF-e modelo 55.                                                                                                                                                                                                                                                                                                                                |

**Prioridade.** A escolha dos eventos aceitos vem do autor declarado em cada
XSD (`tpAutor`), não de uma contagem observada: o recibo da rodada real de
22/10/2026 não guardava o tipo do evento. Desde a #29 a captura grava o
`tpEvento` de cada envelope, inclusive dos não aceitos, e o recibo traz a
contagem por tipo, sem dado de contribuinte
([CAPTURE.md](CAPTURE.md#coordenação-e-recuperação)). A próxima rodada real
autorizada decide, por essa contagem, o próximo evento a aceitar.

### Outros pacotes da lista oficial

| Pacote do portal                                      | Decisão     | Motivo                                                                                                                                                                                                                                               |
| ----------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PL 010i v1.03 (21/12/2026)                            | Incorporado | Fixado pela #1417 no lugar do v1.02, que a #959 tinha fixado como `nfe-4.00-010i`, com a pasta `NFe/`; da pasta `Evento/`, a #958 trouxe o `e112110` e o `tiposBasico_v1.03.xsd` que ele inclui.                                                     |
| PL 010h v1.03 (13/11/2026)                            | Excluir     | Substituído pelo PL 010i antes de entrar. O `e110300` dele tem os mesmos bytes do fixado.                                                                                                                                                            |
| PL 010g v1.03, NT 2026.006 e NT 2026.008 (26/10/2026) | Incorporado | A pasta `NFe/`, fixada pela #395, deu lugar à do PL 010i na #959. Da pasta `Evento/`, ficam o `e110300` (Vinculação Pagamento) e o `tiposBasico_v1.03.xsd` que ele inclui (#405); o `e110001` (inclui 110300 entre os eventos cancelados) não entra. |
| PL 010f (31/08/2026)                                  | Excluir     | Substituído pelo PL 010g na #395; documentos já gravados conservam o catálogo antigo em `catalogSha256`.                                                                                                                                             |
| PL 010e_v1.02 (10/07/2026)                            | Excluir     | Leiaute da NF-e anterior ao PL 010f.                                                                                                                                                                                                                 |
| PL 010d_v1.01 (08/06/2026)                            | Excluir     | Substituído pelo 010d_v1.03 neste levantamento.                                                                                                                                                                                                      |
| Evento Canc v1.01 (30/05/2014)                        | Excluir     | Substituído pelo Evento Cancelamento de 21/12/2018, fixado.                                                                                                                                                                                          |
| Evento Genérico v1.01 (30/05/2014)                    | Excluir     | Envelope antigo, substituído pelo do 010d.                                                                                                                                                                                                           |

`portal-survey.json` registra a decisão de cada um dos 27 pacotes.

## Eventos aceitos

Um evento só é aceito com parser, normalização, efeito no documento, fixture
sintética e teste. Os outros tipos retornam `XML_EVENT_UNSUPPORTED` em
`evento`, `procEventoNFe` e `resEvento`; o original fica preservado, fora do
histórico de um documento.

| Tipo   | Evento                                                                                | Detalhe validado contra                         | Efeito na situação relatada   |
| ------ | ------------------------------------------------------------------------------------- | ----------------------------------------------- | ----------------------------- |
| 110111 | Cancelamento                                                                          | `cancellation-1.01`                             | Aceito (135/155): `cancelled` |
| 110110 | Carta de Correção                                                                     | `correction-1.01`                               | Nenhum; entra no histórico    |
| 210200 | Confirmação da Operação                                                               | `manifestation-1.01`                            | Nenhum; entra no histórico    |
| 210210 | Ciência da Operação                                                                   | `manifestation-1.01`                            | Nenhum; entra no histórico    |
| 210220 | Desconhecimento da Operação                                                           | `manifestation-1.01`                            | Nenhum; entra no histórico    |
| 210240 | Operação não Realizada                                                                | `manifestation-1.01`                            | Nenhum; entra no histórico    |
| 112110 | Informação de efetivo pagamento integral para liberar crédito presumido do adquirente | `rtc-events-1.40`; `tpAutor` 2: `nfe-4.00-010i` | Nenhum; entra no histórico    |
| 112120 | Importação em ALC/ZFM não convertida em isenção                                       | `rtc-events-1.40`                               | Nenhum; entra no histórico    |
| 112130 | Perecimento, perda, roubo ou furto durante o transporte contratado pelo fornecedor    | `rtc-events-1.40`                               | Nenhum; entra no histórico    |
| 112140 | Fornecimento não realizado com pagamento antecipado                                   | `rtc-events-1.40`                               | Nenhum; entra no histórico    |
| 112150 | Atualização da Data de Previsão de Entrega                                            | `rtc-events-1.40`                               | Nenhum; entra no histórico    |
| 110300 | Vinculação Pagamento                                                                  | `nfe-4.00-010g`                                 | Nenhum; entra no histórico    |

Os eventos RTC aceitos são os do fornecedor (`tpAutor` 1 no XSD) sobre a
operação do comprador; o 112110 também do destinatário (`tpAutor` 2). O documento os mostra como os outros eventos: tipo,
descrição oficial (`descEvento`), autor, sequência, instante, ambiente e
recibo, com o webhook `document.event_received`. Os campos próprios de cada
evento (itens, valores de IBS e CBS, quantidades, data prevista de entrega)
ficam no XML original e aparecem em `unsupportedFields`; não há campo tipado
para eles no contrato. O resumo `resEvento` desses tipos também é aceito.

### Vinculação Pagamento (110300)

O evento 110300, "Evento de Vinculação da Transação de Pagamento no DF-e" (NT
2026.006 v1.00, seção 4), é aceito desde o `nfe-parser/7`. Só o emitente da
NF-e o registra (`tpAutor` 1 no XSD), com o protocolo da NF-e e um grupo
`gPgto` que identifica a transação. A v1.02 da NT pôs o evento em produção em
14/12/2026, sem exigir o uso em 2026. A plataforma só lê
o evento; o que ela afirma e o que falta para transmitir estão na
[ADR 0019](../adr/0019-split-payment-so-leitura.md). O leiaute foi conferido na
v1.00 ([arquivo do portal](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=k7zG06n5M6I%3D),
SHA-256 `47a65abde315fed1e6a8c6085a67ca483935cb57877ae5715d365377a725e05d`).

"Só o emitente" vale em duas etapas: o XSD exige `tpAutor` 1, e a etapa de
identidade compara o CNPJ do autor com o emitente da chave de acesso (regra
abaixo, desde o `nfe-parser/8`).

Ele entra no histórico da NF-e pela chave de acesso, como os eventos RTC, e o
`resEvento` desse tipo também é aceito. Um detalhe fora do
`e110300_v1.00.xsd` recusa a etapa XSD, e a situação relatada o exclui como
falha técnica. Mesmo recusado no XSD, o evento completo entra no histórico e
dispara `document.event_received`, como qualquer evento (o `resEvento` não
dispara esse webhook). O webhook avisa que há uma evidência
nova, não que ela vale, e sai antes de a situação ser recalculada. Antes de
agir, consulte o documento quando `summary.projectionState` for `ready`, ou
depois do `document.updated` que a projeção envia ao concluir com a situação
alterada; enquanto a projeção está `pending`, a API devolve
`fiscalSituation: null`. Então procure o `sha256` da versão do evento em
`fiscalSituation.excluded`: um 110300 válido aparece com
`EVENT_DOES_NOT_CHANGE_FISCAL_STATUS`, e um recusado no XSD, com
`TECHNICAL_VALIDATION_FAILED`. Em nenhum caso o evento quer dizer pagamento
confirmado. Os campos do detalhe, inclusive o `nProt`, ficam no XML original e em `unsupportedFields`; o contrato não ganha
campo tipado para eles.

Ler um 110300 não confirma pagamento nem liquidação de tributo. O evento é a
declaração do emitente de que a NF-e se vincula a uma transação de pagamento;
a plataforma não confere a transação com a instituição, o recebedor ou o
valor, e o evento não muda a situação relatada. O mesmo vale para o grupo
`gPgtoVinc` da própria NF-e ([DOCUMENTS.md](DOCUMENTS.md#vinculação-com-a-transação-de-pagamento-nt-2026006)).

Limites do 110300:

- O cancelamento dele, pelo evento genérico 110001, continua
  `XML_EVENT_UNSUPPORTED`. Um 110300 cancelado continua no histórico como se
  valesse; o original do 110001 fica preservado, fora do documento. A NT
  2026.011 v1.01 confirmou esse cancelamento, que a v1.00 excluía, e a leitura
  ficou só à espera da implementação, na #955 ([ADR 0019](../adr/0019-split-payment-so-leitura.md#4-o-cancelamento-110001-espera-a-fonte-oficial)).
- Não há fonte oficial que diga se a distribuição (NFeDistribuicaoDFe) entrega
  o 110300 ao destinatário. A captura o aceita se ele chegar, mas a entrega não
  foi observada.
- A fixture é sintética, com CNPJs fictícios e o certificado do corpus.

### Autor dos eventos do emitente

Desde o `nfe-parser/8` (#532), a etapa de identidade confere o autor dos
eventos que só o emitente registra: cancelamento 110111, CC-e 110110, os
eventos RTC 112110 a 112150 e a Vinculação Pagamento 110300. O `CNPJ` (ou
`CPF`) de `infEvento` precisa ser o emitente da chave (`chNFe`, posições 7 a
20; um CPF ocupa as 11 últimas, depois de `000`). É a regra da SEFAZ, que
recusa outro autor com a rejeição 574 ("O autor do evento diverge do emissor
da NF-e"), comparando o documento inteiro, não a raiz do CNPJ. As
manifestações 210200 a 210240 são do destinatário, que a chave não traz, e
continuam sem essa comparação.

O 112110 com `tpAutor` 2 também fica sem ela (#958). A NT 2026.011 v1.00, seção
2.3, regras 2P21-30 e 2P21-40, faz do emitente o autor numa nota de saída
(`tpNF` 1) e do destinatário numa nota de entrada (`tpNF` 0); com `tpAutor` 1 o
autor continua precisando ser o emitente da chave. O autor de `tpAutor` 2 não é
comparado com a NF-e, nem quando ela está na plataforma: quem decide se ele é
a parte certa é a SEFAZ, ao registrar o evento, e a plataforma não tem como
refazer essa conferência para um evento cuja nota ainda não chegou. O
`resEvento` não traz `tpAutor`, então o resumo de um 112110 é aceito com
qualquer autor, sem supor qual dos dois o registrou. A NT põe a atualização em
produção em 05/04/2027, e a regra P01-01 só libera o uso em produção a partir
de 2028; em homologação não há essa restrição.

A conferência vale para `evento`, `procEventoNFe` registrado e `resEvento`. Um
`procEventoNFe` com retorno de rejeição não passa por ela: o fisco já recusou o
evento, e a situação o exclui como evento que não muda a nota.

O desfecho de uma divergência é recusa técnica, `NFE_EVENT_AUTHOR_NOT_ISSUER`
na etapa de identidade, mesmo com o XSD aceito: a versão fica com
`IDENTITY_INVALID`, fora do histórico da NF-e, o original fica preservado como
qualquer recusa e o evento não dispara `document.event_received`. Um
cancelamento assinado por outro CNPJ, ainda que com retorno 135, não cancela a
nota.

A etapa de identidade faz parte do fingerprint da evidência fiscal, então a
divergência o altera. Um evento já aceito por um parser anterior continua
como estava até ser reprocessado; reprocessá-lo grava a versão nova ao lado
da antiga, e a reconstrução da situação, que vê duas interpretações dos
mesmos bytes, marca `PROCESSING_DISAGREEMENT` em vez de manter o efeito do
evento. As fixtures (`event-*-other-author` e `event-*-recipient`) são
sintéticas, com CNPJs fictícios.

Um 112110 do destinatário importado antes da #958 ficou como recusa
(`IDENTITY_INVALID`, com o XSD também recusado), fora do histórico, e não volta
por "Reprocessar recusas técnicas", que só relê recusas do leitor: reenvie o
XML, que entra como importação nova. Pela captura ele não chega antes disso,
porque a captura real do site é de produção, onde o evento só vale a partir de 2028.

### NF-e emitida por PAA

Uma NF-e emitida por Provedor de Assinatura e Autorização (série 970–989,
`procEmi=4`) e o cancelamento ou a CC-e dela trazem o grupo `infPAA`, que o
XSD aceita. O `ds:Signature` é do certificado do PAA, não do emitente; a
importação confere essa assinatura como a de qualquer NF-e e não exige que o
certificado seja do emitente. A assinatura RSA do `infPAA` e o vínculo com o
PAA são conferidos pela SVRS e não pela importação: o grupo fica no XML
original e em `unsupportedFields`. A avaliação do PAA está na
[ADR 0017](../adr/0017-provedor-de-assinatura-e-autorizacao.md); a prova, em
`packages/fiscal-nfe/paa.test.ts`.

### Retorno com descrição longa

O `xEvento` do retorno e do `resEvento` tem até 60 caracteres, e as descrições
oficiais de 112110 e 112130 são mais longas. O que a SEFAZ envia nesse campo
não foi observado. O resumo mostra o texto recebido; as fixtures sintéticas
desses dois eventos omitem `xEvento` do retorno, que é opcional.

### Tipos do pacote RTC que continuam sem suporte

| Tipo                                           | Autor no XSD   | Motivo                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 110001 Cancelamento de Evento                  | Sem `tpAutor`  | Cancela outro evento. Sem o vínculo entre os dois no histórico, o evento cancelado continuaria parecendo vigente. O PL 010g de 26/10/2026 republicou este XSD, com o 110300; o PL 010i v1.02 tirou o 110300 da lista e o v1.03 o devolveu; nenhum foi fixado ([ADR 0019](../adr/0019-split-payment-so-leitura.md)). |
| 211110, 211124, 211128, 211130, 211140, 211150 | Adquirente (2) | Pedidos e declarações da própria empresa. Registrá-los é emitir evento, fora da 1.0; o recebimento da cópia pela distribuição não foi observado.                                                                                                                                                                    |
| 212110, 212120                                 | Sucessora (8)  | Transferência de crédito em sucessão, fora da compra e venda.                                                                                                                                                                                                                                                       |
| 412120, 412130                                 | Fisco (5)      | Resposta do fisco à transferência em sucessão.                                                                                                                                                                                                                                                                      |

Eventos do fisco que a distribuição entrega como `resEvento` sem pacote no
portal (por exemplo, os da série 610, vinculação de CT-e e MDF-e) não fazem
parte da lista do portal e continuam sem suporte; dependem da contagem por
tipo descrita em "Prioridade".

## Acompanhar o portal

Não há tarefa agendada. A conferência roda à mão, só lendo o portal:

1. Rode `bun run xml:portal --hashes` antes de cada release, ao saber de uma
   NT nova e ao começar trabalho em XML da NF-e. Saída 0 quer dizer que a lista
   oficial e os oito ZIPs fixados são os do levantamento.
2. Saída 1 lista cada diferença: pacote novo, título trocado, pacote retirado
   da lista oficial, ZIP fixado com outro SHA-256 ou pacote fixado sem decisão.
   Saída 2 quer dizer que a página não foi lida; repita depois e não registre
   levantamento.
3. Para cada diferença, decida trazer, adiar ou excluir e registre aqui, com a
   data. Um pacote trazido entra em `SOURCES` e `PINNED` de
   `scripts/fiscal/sync-nfe-schemas.py`, depois de baixado e revisado; rode
   `python scripts/fiscal/sync-nfe-schemas.py --download` e confira o diff de
   `manifest.json`, `schemas.json` e `schema-policy.json`. Acrescente o catálogo
   a `SCHEMA_CATALOGS` e, se o pacote passa a aceitar nota que o anterior
   recusava, mude `DANFE_GENERATOR_VERSION`.
4. Atualize `portal-survey.json` (data, títulos e decisões). O teste
   `scripts/fiscal/nfe-portal.test.ts` recusa pacote fixado sem decisão.

`--page <arquivo>` compara um HTML salvo da lista, sem rede; serve para
reproduzir uma conferência.

## Limites

- As fixtures dos eventos RTC e do 110300 são sintéticas, com o certificado do corpus. A
  validação prova o leiaute publicado, não a aceitação pela SEFAZ nem o que a
  distribuição entrega de fato.
- Um evento recusado com `XML_EVENT_UNSUPPORTED`, por importação ou captura,
  conserva o original como artefato, listado e baixável. Ele não pertence a um
  documento, então o reprocessamento de documento não o alcança. Quando o tipo
  passa a ser aceito, "Reprocessar recusas técnicas" (#499) relê as recusas de
  um parser anterior e as duas interpretações ficam no histórico. A recusa não
  registra catálogo, então só um novo `PARSER_VERSION` as reabre; regras em
  [IMPORTS.md](IMPORTS.md#recusas-técnicas-de-um-leitor-anterior).
  Um 110300 recusado antes do `nfe-parser/7` fica recusado e preservado até
  esse pedido; importar os mesmos bytes de novo cria outro artefato, aceito e
  ligado à NF-e.
- A troca do catálogo muda `catalogSha256` nos metadados de processamento. O
  fingerprint da evidência fiscal não usa esse hash.
