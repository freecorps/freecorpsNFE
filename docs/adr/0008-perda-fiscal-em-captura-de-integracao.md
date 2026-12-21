# Quem aceita a perda fiscal numa captura de integração

Data: 25/10/2026 · Status: **Aceita** pelo dono do projeto em 26/10/2026,
com as três decisões registradas em
[Decisões do dono em 26/10/2026](#decisões-do-dono-em-26102026): só o
Proprietário aceita a perda, com motivo; a exceção à ADR 0005, §1 fica
aceita; a integração recebe o evento `connection.history_limited`. Os PRs da
#442 implementam a opção (b) com essas regras.

## Contexto

A #419 (PR #440) criou "Aceitar a perda e continuar": quando a recuperação de
uma lacuna confirma, pelo 137 do `consNSU`, que a Receita não tem mais o
começo da lacuna, o stream fica em atenção com `RECONCILIATION_UNAVAILABLE`
até alguém aceitar a perda do trecho. A ação ficou só no console, só para
Proprietário ou Administrador, e só para a captura do projeto do console. A
razão, registrada no #440 e no adendo de 23/10/2026 da
[ADR 0007](0007-captura-fiscal-no-site.md#adendo-de-23102026-lacunas-recuperação-em-lote-e-perda-aceita):
aceitar uma perda fiscal é decisão de uma pessoa com papel, auditável a ela,
e uma chave de API não tem nem uma coisa nem outra.

Uma captura ativada por integração (`POST /v1/connections/nfe` com a chave do
projeto) que cai nessa lacuna ficava sem saída:

- **API e SDK.** Retomar pela chave pergunta de novo o primeiro NSU da
  lacuna, recebe o mesmo 137 e volta à atenção no mesmo checkpoint, gastando
  uma consulta pontual a cada vez. Não há ação de aceitar a perda, e o `GET`
  não mostra o trecho perdido.
- **Console.** `captures.acceptGap` respondia `INTEGRATION_RECORD`.
- **Transferência.** `captures.release` também responde `INTEGRATION_RECORD`
  e recusa um stream em lacuna (`RECONCILIATION_REQUIRED`).

Hoje só a chave ativa captura: a conexão Stripe não tem entrada de captura.

## Opções

- **(a) Ação na API e no SDK.** Rejeitada: entrega a decisão ao software da
  integração, que poderia aceitar perdas sozinho num laço de retentativa, sem
  que a empresa saiba; a auditoria apontaria para um projeto, não para uma
  pessoa; contraria o #440 e o adendo da ADR 0007; e custa ação, escopo e
  versão de contrato novos.
- **(b) O gestor decide no console também na captura de integração.**
  Escolhida. Quem aceita é uma pessoa com papel, e o registro aponta para ela
  e para o motivo. A captura continua da integração: a consulta seguinte é
  uma continuação da operação parada (`continueOperation`), no projeto, com a
  chave e sob os webhooks da integração. A API não muda (fora o evento da
  decisão 3). Diverge da [ADR 0005](0005-console-sem-projeto.md), §1 ("lidos
  mas não alterados pelo console"), como segunda exceção, depois de cancelar
  NFS-e.
- **(c) Transferir o stream para o console.** Rejeitada: resolve uma decisão
  trocando o dono do stream; a integração perde a captura sem volta pela API
  (`GET` em `null`, ativação em `STREAM_CONFLICT`), e a transferência teria de
  aceitar justamente o estado de lacuna que hoje recusa.

## Decisões do dono em 26/10/2026

1. **Quem aceita.** Só o Proprietário aceita a perda fiscal, com motivo
   obrigatório gravado na auditoria. A regra vale para toda captura, a do
   console e a da integração, para que as duas sigam o mesmo critério: um
   Administrador não aceita a perda em nenhuma delas. O resto da opção (b)
   fica como proposto; a captura de integração continua na integração, com a
   chave, o projeto e os webhooks dela.
2. **Exceção à ADR 0005, §1.** Aceita. Aceitar a perda é a segunda escrita do
   console num registro de integração, depois de cancelar NFS-e. A
   [ADR 0005](0005-console-sem-projeto.md#situação-em-26102026) recebeu uma
   situação datada; pausar, retomar, sincronizar e transferir a captura de
   integração continuam fora do console (`INTEGRATION_RECORD`).
3. **Aviso à integração.** A integração recebe um webhook próprio,
   `connection.history_limited`, quando o Proprietário aceita a perda. A
   decisão olha o longo prazo: a integração não deve depender de consultar o
   `GET` para saber que o histórico ficou limitado. O evento está descrito
   em [Evento da perda aceita](#evento-da-perda-aceita).

O adendo de 23/10/2026 da
[ADR 0007](0007-captura-fiscal-no-site.md#adendo-de-23102026-lacunas-recuperação-em-lote-e-perda-aceita)
dizia "só Proprietário ou Administrador" e "só no console" para a captura do
console. Ele não foi reescrito: recebeu uma situação datada que aponta para
esta ADR.

## Como a opção (b) funciona

- `captures.acceptGap` exige o Proprietário (os outros papéis recebem
  `ACCESS_DENIED`), um motivo válido, acesso de escrita à empresa, versão,
  intervalo e operação parada, e não exige mais o projeto do console. O
  motivo fica em `history_limited`, ao lado da pessoa, do intervalo e da
  versão; o log operacional não leva texto livre.
- Na captura de integração, antes de gravar qualquer coisa, a ação confere a
  origem da operação parada (`executionAllowed`): sem acesso da integração
  (chave revogada ou vencida, projeto desativado, concessão sem
  `connections:write` ou sem o ambiente), `INTEGRATION_ACCESS_REVOKED`, e nada
  muda. A integração retoma com uma chave válida, e a perda volta a poder ser
  aceita.
- Na captura do console, a próxima consulta é do projeto do console, com a
  pessoa como origem, e nenhum evento sai: o projeto do console não tem
  webhooks.

## Evento da perda aceita

`connection.history_limited` segue os outros `connection.*`: recurso
`connection` (o stream), `resource.version` igual à versão que a aceitação
deu ao stream, só para os destinos do projeto dono do stream que assinaram o
evento, com `connections:read` e `webhooks:manage`. Nasce na transação da
aceitação, pela outbox, com a mesma assinatura, retentativa e reenvio dos
outros eventos. A chave lógica é o stream mais essa versão. Uma repetição da
confirmação devolve o stream como está antes de chegar ao evento, e uma
aceitação recusada desfaz a transação inteira: um evento por aceitação.

Diferente dos outros eventos, este leva um campo `data`:

```json
{
  "type": "connection.history_limited",
  "resource": { "type": "connection", "id": "<stream>", "version": 7 },
  "data": {
    "lost": { "from": "000000000000002", "to": "000000000000040" },
    "decidedBy": "owner"
  }
}
```

(Os demais campos do envelope não mudam.) Por que dados no envelope, contra
a regra de "só identificadores":

- **O fato não está em nenhum outro lugar da API.** O `GET` mostra o
  checkpoint e `HISTORY_LIMITED` até a próxima resposta, não o intervalo
  perdido, e não há leitura das perdas aceitas para a chave. Com só
  identificadores, a integração receberia o aviso sem saber o que perdeu.
- **O fato não muda.** A regra de reler o recurso existe porque documentos e
  emissões mudam depois do evento e porque a leitura confere de novo a
  autorização. Um intervalo perdido é fixo; a entrega já confere o acesso do
  destino a cada tentativa (`endpointAllowed`).
- **Ampliar o `GET` custaria mais.** As respostas do contrato são estritas:
  um campo novo em `/v1/connections/nfe` faria todo SDK anterior recusar a
  resposta da captura, não só o de quem assina o evento.

O que fica de fora, pela LGPD (art. 6º, III, necessidade) e pelo que os
outros eventos já excluem:

- **O motivo.** É texto livre que o Proprietário escreve para a auditoria da
  própria empresa e pode citar pessoas, contatos ou fornecedores. Um webhook
  sai para o sistema de um terceiro, fica nos logs dele e não pode ser
  recolhido depois de enviado. `connection.attention_required` já não leva
  "motivo fiscal livre"; o log operacional também não guarda texto livre. O
  motivo continua no console, em "Histórico limitado por decisão
  registrada".
- **A pessoa.** O nome, o e-mail e o id da membership identificam alguém e
  não servem à integração, que não tem como resolver um id de membership pela
  API. O papel basta para ela saber que quem decidiu foi uma pessoa da
  organização no console, não a chave dela. `decidedBy` é sempre `owner`
  enquanto a decisão 1 valer; mudar quem decide muda o contrato.

Contrato 8.0.0: o evento amplia o enum de eventos, e o comparador do
contrato exige major para isso, como na 4.0.0 e na 6.0.0. O envelope continua
na versão `1`: `data` é opcional e só aparece neste evento.

Detalhes em [CAPTURE.md](../plataforma/CAPTURE.md#lacunas-e-histórico-limitado-419)
e [WEBHOOKS.md](../plataforma/WEBHOOKS.md).
