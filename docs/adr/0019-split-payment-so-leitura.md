# Split payment: a plataforma lê o vínculo e não transmite nem afirma liquidação

Data: 20/12/2026 · Status: **Aceita** pelo dono do projeto em 20/12/2026, na
[#586](https://github.com/freecorps/freecorpsNFE/issues/586). A leitura já
existe; esta ADR não muda código.

## Contexto

A NT 2026.006 criou duas formas de o emitente vincular a nota a uma transação
de pagamento: o grupo `gPgtoVinc` da própria NF-e e o evento 110300, depois da
autorização. A versão 1.02
([portal](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=G%2FxTZsy3NEA%3D),
SHA-256 `4d039fe427cb386f8c8eb55d1d580a2e83d01c02a7fe3eaedf6b4a358dc8eb1d`)
pôs os dois em produção em 14/12/2026, sem exigir o preenchimento em 2026. Ela
prevê o split payment "a partir de 2027", sem data, e avisa que o vínculo "não
necessariamente representa um pagamento efetuado e liquidado": um boleto pode
ser emitido e nunca pago.

O vínculo é fácil de ler como pagamento, e o erro custa caro: o comprador
pode contar com um crédito que não existe.

## Decisão

### 1. Quatro estados, cada um só com a sua fonte

| Estado                         | Fonte que o sustenta                                  | Na plataforma |
| ------------------------------ | ----------------------------------------------------- | ------------- |
| Vínculo declarado              | `gPgtoVinc` no XML da NF-e, ou um 110300 sem registro | Lido          |
| Evento registrado              | 110300 com o registro da autorizadora                 | Lido          |
| Informação financeira recebida | Instituição de pagamento ou recebedor                 | Fora          |
| Liquidação comprovada          | Fonte oficial do CGIBS ou da RFB, ainda não publicada | Fora          |

Nenhum estado se deduz de outro. O grupo `pag`, o evento ECONF (NT 2024.002),
uma cobrança do Stripe ou a soma deles não provam os dois últimos. API, SDK,
webhook e tela não usam "pago" nem "liquidado" para um vínculo.

### 2. Só leitura

A plataforma não monta, não assina e não transmite o 110300 nem o
cancelamento dele. As outras liberações fiscais, inclusive a emissão de NF-e,
não abrem essa transmissão.

### 3. As regras da autorizadora não são reavaliadas

A plataforma não repete YC05-10 (meio de pagamento) nem YC06-10 (CNPJ do
recebedor), e não compara `gPgtoVinc` com `pag`:

- a autorizadora já aplica as duas regras, e a tabela de meios muda sem NT;
  o código fica como declarado, e um código fora da tabela lida aparece sem
  rótulo;
- o CNPJ do recebedor pode ser de uma plataforma ou de outra entidade, então
  divergir do emitente não é erro;
- a NT exige `pag` mesmo com `gPgtoVinc` preenchido e não define coerência
  entre eles. Um aviso nosso inventaria uma regra fiscal.

### 4. O cancelamento 110001 espera a fonte oficial

A NT 2026.006 v1.02, seção 5, manda cancelar o 110300 pelo 110001, e o XSD dos
pacotes 010g e 010h aceita isso. A NT 2026.011 v1.00
([portal](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=lCYgbVn2A%2FA%3D)),
regra P23-10, e o XSD do PL 010i v1.02 tiram o 110300 da lista de eventos
canceláveis; a mudança tem produção marcada para 05/04/2027.

Enquanto as duas se contradizem, o 110001 continua recusado como
`XML_EVENT_UNSUPPORTED`, com o original preservado. A
[#955](https://github.com/freecorps/freecorpsNFE/issues/955) faz a leitura
quando chegar o primeiro 110001 real ou um esclarecimento oficial. O custo
aceito: até lá, um 110300 cancelado aparece no histórico sem o cancelamento.

> **Nota de 27/12/2026.** O esclarecimento oficial chegou: a NT 2026.011 v1.01,
> de 24/12/2026
> ([portal](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=8//E5DW4zYk=)),
> pôs o 110300 na regra P23-10, e o XSD do PL 010i v1.03 também o lista. A
> condição desta seção está cumprida, e a #955 pode seguir.

## Quando reabrir

**Transmissão.** Precisa das duas condições: cronograma oficial do CGIBS ou da
RFB para o split payment e pedido declarado de cliente. A decisão nova define,
antes de qualquer envio:

- **Ator e serviço.** Só o emitente registra o evento, com o A1 dele no cofre.
  A NT 2026.011 lista o 110300 entre os eventos autorizados pela SVRS;
  confirmar o serviço e o ambiente na homologação.
- **Intenção.** Um pedido explícito de pessoa ou de API key. Webhook de
  cobrança, Stripe incluído, nunca dispara evento fiscal.
- **Permissão.** Papel que opera documentos, ou API key com escopo próprio,
  ambiente e concessão ativa da empresa, mais liberação por empresa e corte
  geral próprios, com saída, como na [ADR 0013](0013-emissao-fiscal-no-site.md).
- **Repetição.** Idempotência por empresa, ambiente, chave, tipo e
  `nSeqEvento`. Depois de um timeout, consultar o evento e só então decidir;
  ausência na consulta não libera novo envio.
- **Auditoria.** Quem pediu, XML enviado, resposta e tentativas, sem apagar.
- **Prova em homologação.** Registro, rejeições 466, 1273 e 1274, duplicidade
  573, timeout reconciliado e cancelamento, com recibo sanitizado.

**Liquidação.** Precisa de uma fonte oficial consultável pela empresa. Extrato
de banco ou de PSP sustentaria só "informação financeira recebida".

## Alternativas recusadas

- **Transmitir já.** O serviço está no ar, mas o uso é facultativo, o
  mecanismo não tem data e nenhum cliente pediu.
- **Ler o 110001 já, pelo XSD do 010g.** Fixaria uma regra que a NT mais nova
  retira, com mudança de contrato, SDK e tela.
