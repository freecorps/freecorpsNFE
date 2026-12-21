# Captura de NFS-e no site hospedado

Data: 18/12/2026 · Status: **Aceita** pelo dono do projeto em 21/12/2026, na
[#17](https://github.com/freecorps/freecorpsNFE/issues/17), com as
recomendações publicadas na issue para as chaves de API (§2) e os termos
(§6).

Esta ADR define como uma empresa libera a leitura das próprias NFS-e na
distribuição do ADN e o contrato que essa leitura publica. Ela não liga
transporte nem implementa nada: cada fase tem issue e prova próprias.

## Contexto

A [#16](https://github.com/freecorps/freecorpsNFE/issues/16) leu a fila de
DF-e do ADN de produção com o A1 da própria Freecorps, em 18/12/2026
([evidência](../v1.0/evidence/16/2026-12-18/README.md),
[ISSUANCE.md › Distribuição do ADN](../plataforma/ISSUANCE.md#distribuição-do-adn)).
O que a leitura mostrou e muda o desenho em relação à captura de NF-e:

- **Uma rota, um CNPJ por consulta.** `GET /contribuintes/DFe/{NSU}` só
  responde com `cnpjConsulta`; sem ele, 400 `REJEICAO`. A fila traz as notas
  em que o CNPJ é emitente, tomador ou intermediário.
- **Consulta exclusiva, lotes de 50, fim em 404 `E2220`.** O NSU 1 só aparece
  pedindo o 0. Ler não consome a fila: a releitura devolve os mesmos NSU e
  XMLs.
- **Eventos na mesma fila.** Vieram NFS-e e `CANCELAMENTO`. Substituição,
  eventos de ofício, notas municipais compartilhadas e o limite de
  requisições ainda não apareceram
  ([#918](https://github.com/freecorps/freecorpsNFE/issues/918)).
- **Histórico desde janeiro de 2026**, anterior à plataforma: 63 registros só
  para a Freecorps, entre notas emitidas fora do site, notas emitidas pelo
  site e notas tomadas.

A captura de NF-e ([ADR 0007](0007-captura-fiscal-no-site.md)) já abre
`production` no site para uma empresa liberada, e a
[ADR 0015, §5](0015-documentos-fiscais-alem-da-nfe-55.md#5-gates-de-ambiente)
diz que cada captura nova tem liberação própria. A NFS-e emitida no site já
vira um `fiscalDocuments` com `model: "nfse"` e a chave de acesso de 50
dígitos, mas sem versão em `documents/1`
([ISSUANCE.md](../plataforma/ISSUANCE.md#documento-emitido-artefatos-uso-e-auditoria)):
o contrato público só aceita a identidade `nfse:...` das NFS-e ABRASF
importadas.

## Decisão

### 1. Escopo: leitura da distribuição, só em `production`

A captura NFS-e lê a fila `GET /DFe/{NSU}` do ADN de produção, com o A1 da
empresa e `cnpjConsulta` igual ao CNPJ dela, e publica cada NFS-e e cada
evento como documento da empresa. Ela não emite, não cancela, não manifesta,
não confirma nada no ADN e não abre a importação manual de NFS-e em
produção.

Esta é uma **ampliação da exceção fiscal da ADR 0007, §3**: além da captura
de NF-e, `production` no site passa a cobrir a leitura da distribuição NFS-e
de empresas liberadas para ela. Emissão, cancelamento e a liberação da
[ADR 0013](0013-emissao-fiscal-no-site.md) não mudam.

No `sandbox`, a captura NFS-e existe com transporte simulado sobre as
fixtures de `packages/fiscal-nfse/fixtures/adn/`, sem rede fiscal, como a
captura de NF-e.

### 2. Liberação própria, pela empresa, no console

O modelo é o da emenda de 22/10/2026 da ADR 0007 e da ADR 0013, §2, com
registro separado:

- **Ligar** é do Proprietário ou do Administrador com acesso à empresa. O
  servidor exige empresa declarada de organização aberta, certificado A1
  ativo e válido com o CNPJ completo da empresa e o aceite da versão vigente
  dos termos da captura NFS-e (§6).
- **Desligar** pela empresa também é no console, a qualquer momento.
- **A Freecorps** retira por workflow de emergência, sem aprovação, restrito
  às pessoas de `deploy/issuance-gate.json`; a retirada bloqueia a empresa de
  ligar de novo até outro workflow desfazer o bloqueio, sem ligar nada.
- **Corte geral próprio:** a captura NFS-e só existe no deployment com
  `FNFE_CAPTURE_NFSE_FISCAL=enabled`. Sem o valor, nenhuma empresa liga e as
  ligadas valem como retiradas. A variável só fecha. Como na NF-e, o
  adaptador real tem chave de transporte própria e o deployment tem uma
  parada própria, sem editar variável; faltando qualquer uma, a consulta
  pausa sem gastar cota nem janela.
- **Histórico** só de acréscimo, com pessoa, versão e SHA-256 dos termos,
  estado anterior e novo, visível na auditoria da organização.

As três liberações fiscais são independentes nos dois sentidos: ligar ou
retirar a captura de NF-e, a emissão NFS-e ou a captura NFS-e não liga nem
retira as outras, e cada corte geral fecha só a sua. Para parar tudo, a
Freecorps remove as três variáveis.

Nenhuma chave de API, função pública fora do console ou membro sem papel de
gestão liga, desliga ou aceita termos. Como na NF-e, iniciar a consulta
depois de ligar é um comando separado de quem opera documentos (Operador,
Administrador ou Proprietário), e Leitura vê a situação sem agir.

**Chaves de API ao ligar.** Diferente da captura de NF-e, que revoga as chaves
de produção que alcançam a empresa
([CAPTURE.md](../plataforma/CAPTURE.md#liberação-fiscal-no-site)), ligar a
captura NFS-e não revoga nenhuma: revogar quebraria a integração de emissão
NFS-e da empresa. Para controlar a conexão NFS-e, a chave de produção precisa
do escopo `connections:write`, que a emissão sozinha não usa.

### 3. Efeito da retirada

Retirada pela empresa, pela Freecorps ou pelo corte geral barra consultas
novas ao ADN. Continuam a leitura, o download, a exportação e os webhooks dos
documentos já capturados, e o cursor fica guardado: ligar de novo retoma do
último NSU confirmado, sem reler o histórico.

### 4. Conector próprio, sobre a mesma infraestrutura

A captura NFS-e é um serviço novo, não um valor a mais no `nfe-distribution`.
A tabela de streams da NF-e tem o serviço literal e consultas únicas por
empresa e ambiente, e as regras de agenda (137, 138, 656, `consNSU`) não
valem para o ADN. Por isso:

- **Reaproveita** operações, cofre de certificados, outbox de webhooks, uso e
  cota, auditoria e o modelo de projeto dono do stream (console ou
  integração, [ADR 0005](0005-console-sem-projeto.md)).
- **Tem próprios** o stream por empresa, ambiente e serviço, a liberação e
  seu histórico, o adaptador em `packages/fiscal-nfse` (`readDistribution`) e
  a finalidade de uso do A1 no cofre
  ([ADR 0003](0003-cofre-de-certificados-da-plataforma.md)), que não se cruza
  com `capture-production` nem com as da emissão, com teto por empresa e hora
  próprio.
- **Cursor.** O checkpoint avança só sobre o prefixo contíguo de registros
  persistidos, nunca copia um número da resposta, e nenhum comando o edita. A
  próxima consulta pede o checkpoint, porque a rota é exclusiva. O stream
  novo começa em 0, que traz todo o histórico que o ADN guarda. Um salto de
  NSU dentro de um lote põe o stream em atenção sem avançar: a perda aceita
  da [ADR 0008](0008-perda-fiscal-em-captura-de-integracao.md) não vale por
  analogia, e a regra para esse caso entra com a prova dele (#918).
- **Agenda.** Lote cheio pede a página seguinte logo; 404 `E2220` espera o
  intervalo mínimo da empresa, de 1 a 24 horas, escolhido na liberação. 429
  ou 5xx são transitórios, respeitam `Retry-After` quando houver e não
  avançam o cursor. Nenhum limite da NF-e, como 656 ou 90 dias, vale por
  analogia.
- **Desfecho incerto.** Timeout não prova falha: como ler não consome a fila,
  a retentativa relê a mesma página e a deduplicação converge.

### 5. Contrato: `documents/1` com a chave nacional, sem API v2

As NFS-e capturadas entram no contrato atual, de forma aditiva, como a
ADR 0015, §3, fez com NFC-e e CT-e:

- **Documento.** `model: "nfse"`, `payload.kind: "service-invoice"`,
  `source: "distribution-xml"`. `documentKey` passa a aceitar a chave de
  acesso nacional de 50 dígitos além da identidade `nfse:...` das ABRASF. A
  identidade lógica continua organização + empresa + ambiente + modelo +
  chave.
- **Nota emitida no site e depois capturada** é o mesmo documento lógico: a
  captura acrescenta o XML do ADN como mais um original preservado, sem criar
  outro documento. Por isso o documento emitido passa a ter versão publicada
  em `documents/1` na mesma entrega.
- **Papel da empresa.** O envelope ganha um campo aditivo com o papel da
  empresa na nota (emitente, tomadora ou intermediária), lido do XML.
- **Eventos.** Cada evento da fila é evento do documento, com `payload.kind`
  próprio da NFS-e, e muda a situação fiscal por uma regra própria
  (`nfse-status/1`). Evento que chega antes da nota cria o documento
  conhecido só pelos eventos, como na NF-e.
- **Conexão.** `GET` e `POST /v1/connections/nfse`, com os escopos
  `connections:read` e `connections:write` e o mesmo formato de
  `/v1/connections/nfe`, no SDK como `client.connections`. Sem rota de
  recuperação por chave nesta entrega: a API de contribuintes não tem
  consulta de nota por chave, só de eventos.
- **Webhooks.** `document.received`, `document.updated` e
  `document.event_received` cobrem as NFS-e capturadas; os `connection.*`
  levam o serviço. Não há tipo novo nem opt-in: o valor `nfse` já existe no
  enum público de modelo, que avisa que a lista cresce, e o changelog anuncia
  a entrega.
- **Exportação.** Inclui os documentos capturados com os originais.

Não há `documents/2` nem `/v2/documents`: nada da leitura da #16 é
incompatível com o envelope atual. Se a forma de um evento de substituição
ou de nota municipal compartilhada (#918) não couber, a decisão volta para
cá.

### 6. Termos

A captura NFS-e tem termos próprios, numa versão nova e imutável em
`docs/termos/arquivo/`, com SHA-256 registrado como as demais. Os termos da
captura de NF-e e da emissão não mudam, e o aceite deles não vale para a
captura NFS-e. O texto diz que a fila inclui notas emitidas fora da
plataforma e o histórico desde o início do ADN, que a nota ausente pode ser
compartilhamento municipal pendente e não inexistência, e que a retirada
conserva a leitura do que foi capturado.

O texto segue o padrão dos termos da captura de NF-e: o dono do projeto o
aprova antes da fase 4, e a revisão jurídica fica para antes de anunciar a
abertura ampla.

### 7. Uso e custo

Sem medidor novo: cada consulta lógica conta em `captures`, cada NFS-e nova
na cota de notas e os bytes em `bytes`, nos dois ambientes como hoje
([USAGE.md](../plataforma/USAGE.md)). O histórico inicial conta como notas
novas; quando a cota esgota, a captura pausa e volta no período seguinte,
como a de NF-e.

### 8. Fora desta decisão

- procuração e consulta por CPF (`cpfConsulta`);
- conectores municipais diretos e NFS-e ABRASF, que seguem só leitura;
- certificado A3 e A1 de outro CNPJ, inclusive matriz para filial;
- início por data (`GET /DFe/PrimeiroNSU/{data}`);
- qualquer emissão, cancelamento ou manifestação disparada pela captura.

## Fases

1. Esta ADR.
2. Contrato: chave nacional em `documentKey`, papel da empresa, eventos e
   `nfse-status/1`; publicação do documento NFS-e emitido em `documents/1`
   ([#980](https://github.com/freecorps/freecorpsNFE/issues/980)).
3. Backend: liberação, histórico, corte geral, workflows de emergência,
   stream, adaptador e agenda, com transporte simulado e os testes de
   isolamento entre ambientes, empresas e serviços
   ([#981](https://github.com/freecorps/freecorpsNFE/issues/981)).
4. Console e REST: liberação com termos, conexão NFS-e, documentos
   ([#982](https://github.com/freecorps/freecorpsNFE/issues/982)).
5. Primeira captura real na empresa da Freecorps, com recibo sanitizado
   ([#983](https://github.com/freecorps/freecorpsNFE/issues/983)).

## Consequências

- O site passa a guardar NFS-e de terceiros recebidas pela empresa e notas
  emitidas fora dele. O risco de dado pessoal de tomador pessoa física entra
  nos termos e na guarda como o da NF-e capturada.
- Integradores que tratam `key` como 44 caracteres ou como `nfse:...` passam
  a receber a chave de 50 dígitos. O changelog avisa antes da fase 2.
- O primeiro ciclo de uma empresa antiga pode consumir a cota do mês com o
  histórico.
- Um desligamento do ADN ou uma mudança no envelope pausam só a captura NFS-e;
  a captura de NF-e e a emissão seguem.
