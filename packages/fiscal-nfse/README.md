# @freecorps/fiscal-nfse

Núcleo novo do motor de emissão NFS-e da plataforma: monta e assina a DPS,
monta e assina o cancelamento, converte câmbio pela PTAX, decide a rota de
emissão e fala o contrato ADN (Sefin Nacional e Campinas) por um transporte
injetado. Biblioteca Node independente: não importa Convex, não lê variáveis
de ambiente, não abre conexões e não consulta o relógio.

Foi portado do motor legado em `convex/engine/` (`dps.ts`, `signer.ts`,
`events.ts`, `sefin.ts`, `ptax.ts`, `codec.ts`, `danfse.ts`) e de seus testes. O legado
continua congelado e não é importado. A DPS e o pedido de cancelamento seguem
os do legado, menos onde o XSD oficial diverge dele (veja
[XSD oficial](#xsd-oficial)) e na representação dos valores (abaixo).

> [!WARNING]
> Nenhum teste deste pacote prova autorização no fisco. Os testes usam
> certificado autoassinado, dados sintéticos e respostas simuladas.

## Uso

```ts
import {
  nacional,
  resolveRoute,
  subitemFromCTribNac,
  type DpsInput,
  type NfseTransport,
} from "@freecorps/fiscal-nfse";

// Cliente HTTPS do chamador, com o A1 no handshake (mTLS), timeout e limites.
declare function mtlsFetch(url: string, init: RequestInit): Promise<Response>;
// PEMs já carregados pelo cofre da plataforma.
declare const privateKeyPem: string, certificatePem: string;

const dps: DpsInput = {
  /* tpAmb, dhEmi, prest, toma, serv, valores... (veja tests/inputs.ts) */
} as DpsInput;

const route = resolveRoute({
  municipioIbge: "3509502",
  regime: "nao-optante",
  subitem: subitemFromCTribNac(dps.serv.cTribNac),
  date: "2026-12-01", // data civil da emissão em Brasília, dada pelo chamador
});
if (route.kind === "unsupported") throw new Error(route.message);

const transport: NfseTransport = async ({ method, url, headers, body }) => {
  const res = await mtlsFetch(url, { method, headers, body });
  return { status: res.status, body: await res.text() };
};

const outcome = await nacional.issue(
  { dps },
  {
    signer: { privateKeyPem, certificatePem },
    transport,
    target: { id: route.target, environment: "producao-restrita" },
  },
);
```

## API

Montagem e assinatura são determinísticas e testáveis separadamente. A
montagem confere o XML no XSD oficial antes de devolvê-lo:

```ts
buildDps(input: DpsInput): { xml: string; id: string }
buildDpsId(input: { cLocEmi; serie; nDPS; prest: { cnpj } }): string
buildCancelEvent(input: CancelEventInput): { xml: string; id: string }
validateDpsXml(xml: string, layout?: DpsLayout): SchemaResult
validatePedRegEventoXml(xml: string, layout?: DpsLayout): SchemaResult
type SchemaResult = { valid: true } | { valid: false; issues: SchemaIssue[] }
type SchemaIssue = { element: string | null; message: string; line: number | null }
NFSE_SCHEMA_PACKAGE // "nfse-1.01-20260209", o leiaute padrão
DPS_LAYOUTS // ["nfse-1.01-20260209", "nfse-1.02-prodrest-20261208"]
VER_APLIC_MAX // 20
signDps(built, keys: SignerKeys, policy: "rsa-sha256" | "rsa-sha1"): string
signEvent(built, keys: SignerKeys, policy): string
verifySignature(signedXml: string, certificatePem: string): boolean
dhBrasilia(now: Date): string
hojeBrasilia(now: Date): string
competencia(year: number, month: number): string
gzipB64(xml: string): string
gunzipB64(b64: string): string
```

PTAX e conversão:

```ts
// side: "sale" (cotacaoVenda) ou "purchase" (cotacaoCompra);
// fetchPtaxSale e ptaxSaleForIssue, da 0.1.0, seguem como atalhos de venda
ptaxForReference(currency, referenceDate, side, transport): Promise<PtaxQuote>
fetchPtax(currency, isoDate, side, transport): Promise<PtaxQuote | null>
parsePtaxBulletins(body: string, side = "sale"): string | null
// rounding: "half-up" (padrão) ou "truncate", em 2 casas
convertToBrl(amount: string, rate: string, rounding = "half-up"): string
ptaxQuoteUrl(currency, isoDate): string
ptaxDateParam(isoDate): string
previousDay(isoDate): string
```

Roteamento e alvos:

```ts
resolveRoute(input: RouteInput, rules?: readonly RouteRule[]): RouteResult
ROUTE_RULES: readonly RouteRule[]
normalizeSubitem(subitem: string): string
subitemFromCTribNac(cTribNac: string): string
resolveEndpoint(target: NfseTarget): NfseEndpoint
NFSE_TARGET_IDS: readonly NfseTargetId[]
isNfseTargetId(value: string): value is NfseTargetId
ibsCbsRequirement(input: IbsCbsInput, rules?: readonly IbsCbsRule[]): IbsCbsRequirement
IBSCBS_RULES: readonly IbsCbsRule[]
```

Adaptador:

```ts
interface NfseProvider {
  readonly id: "nacional";
  issue(input: { dps: DpsInput }, ctx: NfseContext): Promise<IssueOutcome>;
  submitDps(
    input: { dpsId: string; signedDpsXml: string },
    ctx: NfseQueryContext,
  ): Promise<IssueOutcome>;
  consultByDps(dpsId: string, ctx: NfseQueryContext): Promise<ConsultOutcome>;
  consultByAccessKey(chaveAcesso: string, ctx: NfseQueryContext): Promise<NfseConsultOutcome>;
  consultEvents(chaveAcesso: string, ctx: NfseQueryContext): Promise<NfseEventsOutcome>;
  cancel(input: { event: CancelEventInput }, ctx: NfseContext): Promise<CancelOutcome>;
  submitCancelEvent(
    input: { eventId: string; chNFSe: string; signedEventXml: string },
    ctx: NfseQueryContext,
  ): Promise<CancelOutcome>;
}
type NfseContext = { signer: SignerKeys; transport: NfseTransport; target: NfseTarget };
type NfseQueryContext = { transport: NfseTransport; target: NfseTarget };
type NfseTransport = (req: NfseHttpRequest) => Promise<NfseHttpResponse>;
```

`issue` e `cancel` montam, assinam e enviam numa chamada. `submitDps` e
`submitCancelEvent` enviam um XML já montado (e assinado) pelo chamador, sem
remontar nem reassinar: é o caminho da plataforma, que persiste o XML antes do
primeiro envio e reenvia o mesmo texto depois de uma reconciliação. Antes de
enviar, eles fazem o parse do XML e conferem o elemento que vai ao fisco
(`DPS/infDPS` ou `pedRegEvento/infPedReg`): o `Id` dele contra o informado, a
chave do evento e o `tpAmb` dele contra o alvo. Comentário ou elemento fora do
alvo não contam; XML malformado, com DTD, com encoding diferente de UTF-8 ou
com mais de um alvo é recusado
(`DPS_ID_MISMATCH`, `EVENT_ID_MISMATCH`, `ENVIRONMENT_MISMATCH`, com
`sent: false`).

Erros de entrada lançam `NfseError` com `code` estável e mensagem em pt-BR.
Mensagens de assinatura nunca repetem material de chave. `DPS_SCHEMA_INVALID`
e `EVENT_SCHEMA_INVALID` dizem o elemento e a regra do XSD que falharam; em
`issue` e `cancel` viram desfecho `definitive` com `sent: false`.

`signDps` e `signEvent` só assinam um XML com um único alvo, filho direto da
raiz (`DPS/infDPS` ou `pedRegEvento/infPedReg`) e com o `Id` informado; outro
formato é recusado com `SIGNATURE_TARGET_INVALID`. `verifySignature` devolve
`false`, sem calcular digest nem conferir o `SignatureValue`, quando o XML não
tem exatamente uma `Signature`, filha da raiz, com uma única `Reference` para
o `Id` desse alvo e as transformações que o signer grava (enveloped e C14N).

O subcaminho `@freecorps/fiscal-nfse/pure` exporta só o que não depende de
Node (`node:zlib`, `xml-crypto`, `@xmldom`): `resolveRoute`, `ROUTE_RULES`,
`ibsCbsRequirement`, `IBSCBS_RULES`, `subitemFromCTribNac`, `buildDpsId`, `dhBrasilia`, `hojeBrasilia`,
`competencia`, `isCalendarDate`, `BACEN_CURRENCY`, `COM_EXT_DEFAULTS`,
`VER_APLIC_MAX`, `convertToBrl`, `previousDay`, as tabelas `PIS_COFINS_CST`,
`PIS_COFINS_RETENTION` e `PIS_COFINS_UNWITHHELD` (enumerações do XSD para o
grupo `tribFed/piscofins`) e `NfseError`. As mutations do
Convex usam esse subcaminho; montagem, validação no XSD, assinatura e
transporte ficam nas actions Node. `/pure` e `/danfse` não carregam o XSD nem
o `libxml2-wasm`.

## XSD oficial

`schemas/nfse-1.01-20260209/` guarda, byte a byte, os seis arquivos do pacote
oficial "Esquemas XSD v1.01-20260209" do Portal NFS-e
([Documentação Atual](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual)),
e `schemas/nfse-1.02-prodrest-20261208/`, os mesmos seis do pacote da produção
restrita de 08/12/2026
([Homologação/testes](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita)),
com o leiaute 1.02 (NT 009). São os arquivos
de que a DPS e o pedido de registro de evento dependem: `DPS`,
`pedRegEvento`, `tiposComplexos`, `tiposEventos` e `tiposSimples`, com a versão
do leiaute no nome (`_v1.01.xsd` ou `_v1.02.xsd`), e
`xmldsig-core-schema.xsd`. `schemas/manifest.json` registra a URL, a data de
obtenção, o SHA-256 do ZIP e de cada arquivo e o da cópia de runtime.
`scripts/fiscal/sync-nfse-schemas.py --download` baixa os ZIPs para `.ci-results/`,
recusa um ZIP diferente do fixado e gera `src/schemas.json`, o catálogo
offline que `src/schema.ts` registra no `libxml2-wasm`, como em
`@freecorps/fiscal-nfe`. Nada é baixado em runtime.

### Conferir o portal

Não há tarefa agendada. Rode `bun run nfse:portal --hashes` antes de cada release,
ao saber de uma NT nova e ao começar trabalho em XML da NFS-e. O comando compara
as páginas Documentação Atual, Homologação/testes e RTC com
`schemas/portal-survey.json` e, com `--hashes`, os ZIPs fixados. Saída 1 lista o
que mudou; saída 2 quer dizer que o portal não foi lido, e nada se registra.
Para cada arquivo novo ou retirado, atualize o levantamento com a data e a decisão:

- `incorporado`: o pacote de XSD fixado em `schemas/`, com o id dele, ou a nota
  que o código segue, sem id (a NT 008 v1.03.01, no DANFSe). O v1.02 da
  Documentação Atual e o da produção restrita são o mesmo ZIP;
- `pendente`: pede trabalho, com issue aberta;
- `consulta`: referência que nenhum código incorpora;
- `fora do escopo`: NFS-e Via.

A cópia de runtime difere do original em dois pontos, ambos no manifesto: o
BOM UTF-8 de alguns arquivos sai, e o padrão de `TSSerieDPS` do pacote de
produção (`^0{0,4}\d{1,5}$`) perde `^` e `$`; o da produção restrita já vem
sem eles. Expressões do XSD são ancoradas por
definição e não têm esses metacaracteres; o libxml2 os lê como literais e
recusaria qualquer série.

`DpsInput.valores.piscofins` monta `tribFed/piscofins` só com `CST` e, opcional,
`tpRetPisCofins`, entre `tribMun` e `totTrib`; sem ele, a DPS sai sem `tribFed`.
Código fora das tabelas é recusado com `DPS_FIELD_INVALID` antes do XSD.

### Leiaute por ambiente

`DpsInput.layout` escolhe o pacote: ausente, o de produção
(`nfse-1.01-20260209`); `nfse-1.02-prodrest-20261208` monta o leiaute 1.02 da
NT 009, no pacote que a produção restrita publica desde 08/12/2026. Nele, a DPS
e o pedido de evento saem com `versao="1.02"` (na produção, 1.01 e 1.00);
`finNFSe` sai do grupo `IBSCBS` e vem em `infDPS`, entre `tpEmit` e
`cLocEmi`, sempre informado; `indDest`, obrigatório, e `dest` também saem do
`IBSCBS` e vêm depois de `toma` (sem o grupo, `indDest` vale 0: o
destinatário é o tomador); `xDescServ` vem depois de `cNBS`; no `comExt`, o
valor na moeda estrangeira (`vServMoeda` da entrada) vai em `vFatura`; e `CST` e
`cClassTrib` ficam direto em `IBSCBS/valores/trib`, sem `gIBSCBS`. `buildDps`
confere a DPS no XSD do mesmo pacote, e cada leiaute é recusado pelo XSD do
outro. Sem `layout`, a saída é a mesma de antes, byte a byte.
`CancelEventInput.layout` segue a mesma regra no pedido de evento, e
`cnpjFitsLayout(cnpj, layout)` diz, antes de montar, se o leiaute admite o CNPJ
com letras. Em 02/11/2026 a
Sefin restrita recusou uma DPS do leiaute de produção com E1235 (#197).

O que o XSD mudou em relação ao legado:

- `verAplic` tem até 20 caracteres (`TSVerAplic`), na DPS e no evento.
- Tomador no exterior: `cEndPost`, `xCidade`, `xEstProvReg`, `xLgr`, `nro` e
  `xBairro` obrigatórios (`TCEnderExt` e `TCEndereco`), com os tamanhos do
  XSD.
- `dest` é filho de `IBSCBS`, depois de `indDest`, e só existe com `indDest` 1
  (Anexo I, E0910). O legado o punha depois de `toma`, onde o leiaute da
  produção restrita volta a pô-lo, com `indDest`.
- `tribMun`: sem `cLocIncid` (não existe na DPS 1.01) e `pAliq` depois de
  `tpRetISSQN`, com 2 casas (`TSDec1V2`). O legado invertia a ordem e usava 4
  casas.
- O pedido de cancelamento não leva `nPedRegEvento`, ausente do XSD (1.00 e
  1.01) e do Anexo II v1.01.

A inscrição municipal do prestador é opcional: `prest.im` sai como `<IM>`
entre `CNPJ` e `email` (`TCInfoPrestador`), com 1 a 15 caracteres
(`TSInscMun`); vazia ou maior é recusada com `DPS_FIELD_INVALID`. Sem
`prest.im`, a DPS fica sem `<IM>`, como no legado. Quem monta decide quando
mandá-la: pela E0120, ela não vai quando o prestador não tem cadastro
complementar no CNC do município emissor.

## DANFSe

O subcaminho `@freecorps/fiscal-nfse/danfse` (Node) gera o DANFSe em PDF a
partir do XML da NFS-e autorizada, sem importar nada de `convex/`:

```ts
renderDanfse(nfseXml: string, options?: { mark?: "simulated" | "restricted" }): Promise<Uint8Array>
readNfseForDanfse(nfseXml: string): DanfseData
consultaPublicaUrl(chave: string): string
```

Valores, alíquotas e datas do DANFSe saem de `formatDecimal`, `formatRate` e
`formatIsoDateTime` de `@freecorps/fiscal-core`, os mesmos do DANFE e do
console; o `formatDecimal` que este subcaminho exportava saiu.

**Norma.** Nota Técnica SE/CGNFS-e nº 008, "Especificações Técnicas do
DANFSe", versão 1.03.01, de 15/12/2026
([PDF no Portal NFS-e](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-008-se-cgnfse-danfse-20261215-v-1-03-01.pdf),
em Documentação técnica › Reforma Tributária). A nota não traz data de início
nem transição desde a 1.02; o DANFSe já preservado não é refeito e continua
no modelo v2.0. Desde 03/08/2026 a API de geração do DANFSe do ADN está
suspensa, e o emissor gera o documento.

- **Entrada.** O XML devolvido pelo fisco, não um resumo montado pelo
  chamador. `readNfseForDanfse` devolve cada campo do DANFSe já no formato da
  norma, bloco a bloco, e é o que `renderDanfse` desenha. XML sem
  `infNFSe`, sem a DPS, sem `tpAmb`, sem `prest` ou sem a chave no `Id` é
  recusado com `NfseError` `DANFSE_XML_INVALID`.
- **Modelo.** O do Anexo I, em uma página A4 retrato, com o corpo de 20,40 cm
  a 0,30 cm da borda (as posições da tabela do item 2.4.5), borda de 1 pt, divisórias de 0,5 pt e sombreamento
  cinza a 5% no cabeçalho, nos títulos de bloco, em "Emitente da NFS-e" e em
  "Valor Líquido da NFS-e + IBS/CBS". Títulos de bloco em 7 pt, negrito e
  caixa alta; rótulos em 6 pt negrito (7 pt e caixa alta na identificação);
  conteúdo em 7 pt. Os blocos seguem a ordem do modelo: cabeçalho
  ("DANFSe v2.1", "Documento Auxiliar da NFS-e", município do emitente,
  ambiente gerador e tipo de ambiente), dados da NFS-e com a chave de 50
  dígitos num bloco só e o QR, prestador/fornecedor, tomador/adquirente,
  destinatário, intermediário, serviço prestado, tributação municipal
  (ISSQN), federal (exceto CBS), IBS/CBS, Simples Nacional, valor total e
  informações complementares.
- **Campos.** Cada campo obrigatório dos itens 2.1.2 a 2.1.13 sai do caminho
  do XML que a tabela do item 2.4.5 indica, com as descrições das opções do
  leiaute (situação, emitente, finalidade, Simples Nacional, tributação e
  retenção do ISSQN e de PIS/COFINS) e os formatos da tabela: datas
  DD/MM/AAAA hh:mm:ss, CNPJ e CPF com pontuação, CEP nn.nnn-nnn, código
  nacional nn.nn.nn / municipal, NBS n.nnnn.nn.nn. Campo sem informação no
  XML sai com traço (nota 14); texto que não cabe na célula termina em
  reticências. Sem tomador, destinatário ou intermediário, o bloco traz só a
  frase do item 2.3 ("... NÃO IDENTIFICADO NA NFS-e"); com `indDest` 0, "O
  DESTINATÁRIO É O PRÓPRIO TOMADOR/ADQUIRENTE DA OPERAÇÃO". Com
  `tribISSQN` 4 (não incidência), o bloco do ISSQN traz só "TRIBUTAÇÃO
  MUNICIPAL (ISSQN) - OPERAÇÃO NÃO SUJEITA AO ISSQN" (nota 4). A linha de
  benefício municipal e ajustes some quando os quatro campos faltam
  (nota 6); a de PIS/COFINS de apuração própria só sai com competência até
  2026 (nota 7). Sem o grupo `IBSCBS` na DPS, "Valor Líquido da NFS-e +
  IBS/CBS" repete o `vLiq`. "Contribuições Sociais - Retidas" é o `vRetCSLL`, que apesar do
  nome já soma o que foi retido de PIS, COFINS e CSLL conforme o
  `tpRetPisCofins`, e `vPis` e `vCofins` são só o débito próprio
  ([NT 007](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc/nt-007-se-cgnfse-v1-0.pdf),
  item 2.c). Só o código 1 soma `vPis` e `vCofins` às retidas e zera o débito
  próprio, porque a NT 008 manda; nos demais, a mesma soma incluiria valor que
  não foi retido. As duas notas se chocam no código 1: se o emissor já somou os
  retidos em `vRetCSLL`, a soma impressa passa do que foi retido, e vale o total
  retido, que é o `vTotalRet` do XML. Quando o
  prestador é o emitente (`tpEmit` 1), o que a DPS não traz dele (nome,
  endereço, telefone, IM, e-mail) vem do grupo `emit` que o fisco preenche;
  com outro emitente, o `emit` é o tomador ou o intermediário e não é usado.
  "Total de Ajustes (Deduções/Reduções)" e "Ajustes da Base de Cálculo"
  seguem a fórmula do leiaute do XML: no da NT 009, o da norma,
  `vAjusteBCISSQN` mais `vCalcAjusteBCISSQN`, e `vCalcAjusteBCIBSCBS` ou
  `vCalcAjusteBCLocImoveis`; no de 02/2026, `vDR` ou `vCalcDR` mais
  `vCalcReeRepRes`. O ajuste de comércio exterior (`vAjusteBCIBSCBSComExt`)
  entra na soma com o próprio sinal, e o resultado sai sem ele, como a norma
  manda. O `vBC` do XSD soma esse ajuste e subtrai as outras parcelas, então,
  quando ele existe, o campo impresso não é a diferença até a base; a base
  impressa é sempre o `vBC` do XML.
- **Simples Nacional.** O bloco sai para o optante e some para o não optante
  (item 2.3.3); a linha de alíquotas e valores some sem nenhum dado (nota 6).
  `regApIBSCBSSN`, `cAtvSN`, `vReceitaBrutaSN`, `gTribSN` e `opSimpNac` 4
  estão na NT 009 v1.02 e no Anexo VI, mas em nenhum XSD publicado, nem no
  1.02 de 08/12/2026. O DANFSe já os lê; até o fisco devolvê-los, saem com
  traço ou são suprimidos.
- **Descrição e informações complementares** têm campos de 1.300 e 2.000
  caracteres e dividem o espaço livre da página. A linha dos totais
  aproximados dos tributos é fixa e nunca sai cortada; com `pTotTribSN`, ela é
  "Alíquota no Simples Nacional: %" (nota 12). As informações seguem a ordem e
  os prefixos da norma, separadas por `|`. Só a do contribuinte (`xInfComp`) é
  abreviada: as demais saem inteiras e tomam espaço dela e da descrição, e só
  são cortadas quando sozinhas não cabem na página única.
- **QR** com a URL do item 2.4.3,
  `https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave=` seguida da chave,
  desenhado em vetor a partir da matriz de `qrcode` (`QRCode.create`), sem PNG
  embutido, e a descrição complementar em três linhas embaixo. O quadro tem
  1,80 cm, com fundo branco e zona de silêncio de dois módulos, e o símbolo
  fica com cerca de 1,64 cm, centrado na posição sugerida (a norma fixa o
  mínimo de 1,52 cm).
- **Teste e simulador.** `tpAmb` 2 imprime "NFS-e SEM VALIDADE JURÍDICA" em
  vermelho, abaixo do título (item 2.4.3), mesmo sem a opção: a expressão não
  pode ser desligada. `mark: "restricted"` faz o mesmo; `mark: "simulated"`
  imprime a expressão e acrescenta a marca d'água "SIMULADA" em diagonal e
  cinza, no estilo das de cancelamento (item 2.5): o documento do sandbox não
  é NFS-e. Só produção (`tpAmb` 1 sem `mark`) sai sem elas.

**Divergências da NT 008.** Conferidas campo a campo; cada uma é decisão
desta entrega:

- Fontes: Helvetica e Helvetica Bold (fontes padrão do PDF) no lugar de Arial
  nos títulos e Microsoft Sans Serif no conteúdo, que não são redistribuíveis.
  A Helvetica tem as métricas da Arial; os tamanhos são os da norma. Como as
  fontes padrão só codificam WinAnsi, caractere fora dela vira `?`.
- Logomarca: o quadro da esquerda do cabeçalho traz "NFS-e" em texto, sem a
  imagem oficial do portal. O pacote é publicado no npm, e a imagem não tem
  licença de redistribuição declarada.
- Nome do município: a norma pede o nome dos códigos IBGE do prestador, do
  tomador, do destinatário e do intermediário. O pacote não carrega a tabela
  do IBGE; usa os nomes que o próprio XML traz (`xLocEmi`,
  `xLocPrestacao`, `xLocIncid`, `xLocalidadeIncid`) para o mesmo código e
  imprime "- / UF" nos demais, com a UF do prefixo do código e o código ao
  lado, em "Código IBGE / CEP".
- DANFSe Especial (seção 3 e Anexo II): não é gerado. É o modelo das operações
  que antes não tinham documento fiscal, como locação de imóveis e condomínio;
  o XML de uma delas sai no modelo padrão.
- Canhoto: o bloco é opcional (item 2.1.14) e não sai.
- Cancelada e substituída: a marca d'água do item 2.5 não sai. O DANFSe é
  gerado uma vez, na autorização, e preservado com hash; o cancelamento não o
  refaz ([ISSUANCE.md](../../docs/plataforma/ISSUANCE.md#documento-emitido-artefatos-uso-e-auditoria)).
- Margem: o corpo fica a 0,30 cm da borda do papel, como nas posições da
  tabela do item 2.4.5 e no Anexo I; o item 2.2.2 fala em margem de 0,15 a
  0,20 cm. A norma se contradiz, e o pacote segue a tabela e o modelo.
- QR: quadro de 1,80 cm (símbolo de cerca de 1,64 cm mais a zona de
  silêncio), centrado na posição sugerida para o de 1,52 cm (X
  17,48 cm, Y 1,67 cm). O item 2.4.3 fixa só o mínimo; o maior cabe até a
  descrição complementar e é lido com mais folga.

- **Valores** saem do texto decimal do XML (`formatDecimal` de
  `@freecorps/fiscal-core`), sem ponto flutuante. O XML não tem limite de tamanho prévio, então valores,
  alíquota e quebra de linha custam tempo linear no tamanho do texto: o
  agrupamento de milhares e a limpeza dos zeros da alíquota percorrem o
  texto uma vez. A quebra (`src/lineBreak.ts`, fora das entradas do
  pacote) mede cada palavra uma vez, a junção com a anterior em poucos
  caracteres e, se a palavra for maior que a linha, cada caractere
  sozinho e com o anterior. A largura é a soma da de cada caractere, sem o
  kerning que o pdf-lib desconta ao medir e não aplica ao escrever: com ele, a
  linha passava da borda. Uma célula corta o texto em 600
  caracteres antes de medir, e a descrição e as informações, nos limites da
  norma.
- **Determinismo.** Sem data de criação nem produtor: o mesmo XML e as mesmas
  opções dão os mesmos bytes. O pacote não consulta o relógio.

**Dependências.** O ADR 0004 limita o pacote às dependências de `fiscal-nfe`.
A validação no XSD usa o mesmo `libxml2-wasm` 0.7.2 (MIT) que `fiscal-nfe`, já
no `bun.lock`, agora declarado também aqui. O DANFSe acrescenta, por decisão desta entrega, as mesmas bibliotecas que o
legado já usava e que já estavam no `bun.lock`: `pdf-lib` 1.17.1 e `qrcode`
1.5.4 (MIT). Elas ficam fora do ponto de entrada principal e de `/pure`. O
`qrcode` traz, pelo manifesto, as dependências da sua CLI (`yargs` e afins,
MIT/ISC); `create` não as usa, mas elas entram nos avisos de runtime
(`THIRD_PARTY_NOTICES.txt`). Os tipos vêm de `@types/qrcode`, aceito pelo
verificador de fronteiras só como declaração de uma dependência declarada.

## Valores

Valores e alíquota chegam como texto decimal (`"67.60"`, `"2.5"`), nunca como
centavos inteiros nem float, e passam por `@freecorps/fiscal-core`. Valores
monetários saem com 2 casas e a alíquota com 4. Casas além da escala do
leiaute são recusadas (`DECIMAL_PRECISION`); negativos e notação
exponencial também.

A PTAX segue o legado: cotação de venda do dia útil anterior ao fato gerador,
boletim de Fechamento, recuo de até 10 dias. A taxa é fixada em 6 casas com
half-up, o mesmo valor dos micros do legado. `convertToBrl` faz o produto
exato (`multiply` de fiscal-core) e arredonda em 2 casas com half-up, o mesmo
resultado de `convertToBrlCents` para valores positivos. O teste compara as
duas fórmulas em casos de borda.

## Desfechos

Os desfechos seguem `platform/convex/lib/operationValues.ts`:

| Situação                                                        | `kind`       | `code`                                        |
| --------------------------------------------------------------- | ------------ | --------------------------------------------- |
| 2xx com chave de 50 posições (ou `NFS` + chave) e NFS-e legível | `success`    | —                                             |
| 5xx, 429                                                        | `transient`  | `ADN_UNAVAILABLE`, `ADN_RATE_LIMITED`         |
| 401, 403 (gateway ou credencial, como no legado)                | `transient`  | `ADN_ACCESS_DENIED`                           |
| 4xx com `erros` ou `erro` estruturado, ou mensagem de topo      | `definitive` | `ADN_REJECTED`, com todos os códigos e textos |
| Erro local antes do envio                                       | `definitive` | código do `NfseError`, `sent: false`          |
| Exceção do transporte                                           | `uncertain`  | `TRANSPORT_UNCERTAIN`                         |
| 2xx sem NFS-e, corpo não-JSON, 4xx sem erros ou só com códigos  | `uncertain`  | `RESPONSE_UNREADABLE`                         |
| 408, 1xx, 3xx                                                   | `uncertain`  | `HTTP_UNEXPECTED`                             |
| Duplicidade no código, mensagem ou complemento                  | `uncertain`  | `DPS_ALREADY_EXISTS`                          |

Todo desfecho de emissão enviado traz `dpsId` e `signedDpsXml`. O Id da DPS é
determinístico (município, CNPJ, série e número): diante de `uncertain` ou
`transient`, chame `consultByDps(dpsId)` antes de reenviar. Na consulta, exceção
do transporte é `transient` (`TRANSPORT_FAILED`), porque GET não tem efeito.
`consultByAccessKey` baixa a NFS-e autorizada para persistir o XML após a
reconciliação; o chamador confere que ela contém o Id da DPS consultada.

Só um 404 com o JSON do fisco confirma inexistência (`not-found`): um objeto
com o envelope do padrão nacional (`tipoAmbiente`, `versaoAplicativo` ou
`dataHoraProcessamento`, que a IMA devolve até no 404) ou com código ou mensagem
em `erros`/`erro`/`alertas`. `errors` é nome comum em gateways e não prova
ausência. 404 vazio, HTML, texto ou outro JSON (como o erro de
rota do servidor de aplicação, com `timestamp`, `status`, `error` e `path`)
pode vir de uma rota inexistente ou de um proxy e vira `uncertain`
`CONSULT_INCONCLUSIVE`, sem liberar reenvio. O mesmo vale em
`consultByAccessKey`. 200 sem chave, 4xx e corpo ilegível também são
`uncertain`.

`consultEvents` lê os eventos registrados na NFS-e
(`GET {base}{nfsePath}/{chave}/eventos`, só leitura). Com eventos, devolve
`found` e, de cada XML `evento`, o tipo (`101101`, cancelamento), o
`nSeqEvento`, o `dhProc` e o próprio XML descompactado, que a plataforma
preserva quando o cancelamento voltou como "evento já registrado". A nota sem evento é `none`: 404 com o JSON do fisco
ou uma resposta com `eventos` vazio. O manual dos contribuintes dá o caminho,
mas não o corpo da lista: a leitura procura o campo `eventoXmlGZipB64`, o mesmo
do registro, no objeto ou em listas dentro dele. Resposta sem esse campo,
evento ilegível ou evento de outra chave é `uncertain` com `diagnostic`; falha
de transporte, 5xx, 429, 401 e 403 são `transient`, como nas outras consultas.

Todo desfecho `uncertain` que teve resposta traz `diagnostic`
(`ResponseDiagnostic`): `httpStatus`, `contentType` (tipo de mídia sem
parâmetros, opcional em `NfseHttpResponse`), `body` (`empty`, `json-object`,
`json-other`, `html`, `xml` ou `text`) e `keys`, até 20 nomes das chaves de
topo do JSON que tenham forma de identificador. Nunca valores: o corpo pode
trazer XML fiscal, chave de acesso ou dados do tomador. `xmlError` diz que a
NFS-e veio e não pôde ser descompactada nem lida. Sem resposta
(`TRANSPORT_UNCERTAIN`), `diagnostic` é `null`.

A rejeição e os códigos do diagnóstico leem os mesmos campos: `erros`,
`errors` e `erro`, objeto ou lista, com a variação de caixa. Texto
solto, vazio ou objeto sem código nem mensagem não é rejeição.

No cancelamento, 2xx é sucesso mesmo sem XML do evento, salvo quando o corpo
traz um erro, mesmo ilegível, e nenhum evento (`uncertain`), e a rejeição de evento
já registrado (no código, na mensagem ou no complemento) vira `success` com
`alreadyRegistered: true`, como no legado. Rejeição só com código é
`uncertain`: sem texto, não dá para descartar duplicidade.

`gunzipB64` só devolve texto que volta aos mesmos bytes que o fisco compactou,
BOM incluído: base64, gzip ou UTF-8 inválido gera `NfseError`
`XML_DECOMPRESS_INVALID`. O adaptador trata a resposta como `uncertain`;
`readDistribution` devolve o registro com `xml: null` e o código em `xmlError`.
Quebra de linha e falta de preenchimento no base64 são aceitas.

`tpAmb` da DPS ou do evento precisa corresponder ao ambiente do alvo
(`producao` = 1, `producao-restrita` = 2); divergência para antes do envio.

## Alvos

| Alvo             | Ambiente            | Host                                 | Base                  | Assinatura |
| ---------------- | ------------------- | ------------------------------------ | --------------------- | ---------- |
| `sefin-nacional` | `producao-restrita` | `sefin.producaorestrita.nfse.gov.br` | `/SefinNacional`      | RSA-SHA256 |
| `sefin-nacional` | `producao`          | `sefin.nfse.gov.br`                  | `/SefinNacional`      | RSA-SHA256 |
| `campinas-adn`   | `producao-restrita` | `preprod-nfseapi.ima.sp.gov.br`      | `/notafiscal-ws/nfse` | RSA-SHA1   |
| `campinas-adn`   | `producao`          | `nfseapi.campinas.sp.gov.br`         | `/notafiscal-ws/nfse` | RSA-SHA1   |

Na produção, a Sefin Nacional tem um segundo endereço desde 08/12/2026, `/v2`
no mesmo host, que só recebe o leiaute 1.02; o `/SefinNacional` continua só no
1.01. `NfseTarget.api: "v2"` o escolhe, e quem chama passa junto o leiaute da
DPS e do evento: o pacote não confere um contra o outro. Consulte e cancele a
nota no endereço em que ela foi emitida.

Os quatro caminhos são explícitos no `NfseEndpoint` (`submitPath`, `dpsPath`,
`nfsePath`, relativos à base) e montados por `submitUrl`, `dpsUrl`, `nfseUrl`
e `eventsUrl`:

| Chamada                | Sefin Nacional                     | Campinas (IMA)                |
| ---------------------- | ---------------------------------- | ----------------------------- |
| Envio da DPS           | `POST {base}/nfse`                 | `POST {base}`                 |
| Consulta por DPS       | `GET {base}/dps/{id}`              | `GET {base}/dps/{id}`         |
| NFS-e pela chave       | `GET {base}/nfse/{chave}`          | `GET {base}/{chave}`          |
| Cancelamento (eventos) | `POST {base}/nfse/{chave}/eventos` | `POST {base}/{chave}/eventos` |

Os hosts e caminhos de Campinas vêm do guia da Prefeitura de 18/09/2026
(produção desde 21/09/2026), registrado no ADR 0004, e coincidem com os da
biblioteca `4success/nfse-campinas`. Até 09/10/2026 o pacote usava a base
`/notafiscal-ws` com os caminhos da Sefin: a consulta por DPS caía em
`/notafiscal-ws/dps/{id}`, rota que não existe (#197). O par do legado
(`novanfse.campinas.sp.gov.br`, `/notafiscal-ws/api/adn`, envio em `/dps`) está
desatualizado. RSA-SHA1 vem da rejeição E0714 no homolog antigo e precisa ser
reconfirmado no endpoint novo.

## Roteamento

`resolveRoute` percorre `ROUTE_RULES` em ordem; a primeira regra que casa
município, regime, subitem e vigência (inclusiva) decide. Cada regra tem fonte
textual. Sem regra própria do município, o padrão é `sefin-nacional`. MEI segue as regras do
Simples. A rota não confere adesão do município nem credenciamento; a
plataforma confere a adesão na aceitação
([ISSUANCE.md](../../docs/plataforma/ISSUANCE.md#adesão-do-município)).

São Paulo (3550308) recusa o não optante, que emite pela Nota Fiscal
Paulistana, salvo com `formerSimples` desde 01/11/2026: o ex-optante que
permaneceu no Emissor Nacional segue para `sefin-nacional`.

Campinas (3509502), conforme a [ADR 0004](../../docs/adr/0004-motor-de-emissao-nfse.md):

| Regra | Regime      | Subitens                    | Vigência           | Resultado                             |
| ----- | ----------- | --------------------------- | ------------------ | ------------------------------------- |
| C1    | qualquer    | qualquer                    | até 20/09/2026     | ABRASF, `unsupported`                 |
| —     | Simples     | qualquer                    | 21/09 a 30/09/2026 | ABRASF, `unsupported`                 |
| —     | não optante | qualquer                    | 21/09 a 30/09/2026 | `campinas-adn`, alternativa ABRASF    |
| C5    | Simples     | qualquer                    | 01/10 a 31/10/2026 | `campinas-adn`, alternativa ABRASF    |
| C6    | Simples     | qualquer                    | desde 01/11/2026   | `sefin-nacional` (Res. CGSN 191/2026) |
| C2    | não optante | exceto 1.03/1.05/1.09/16.01 | desde 01/10/2026   | `campinas-adn`                        |
| C3    | não optante | 1.03/1.05/1.09/16.01        | 01/10 a 30/11/2026 | `campinas-adn`, alternativa ABRASF    |
| C4    | não optante | 1.03/1.05/1.09/16.01        | desde 01/12/2026   | `campinas-adn`                        |

Onde o ADR deixa o emissor à escolha, o padrão é `campinas-adn` e
`alternatives` registra o ABRASF. Quando só o ABRASF serve, o resultado é
`unsupported` com mensagem em pt-BR; a plataforma não opera esse emissor.

## Obrigatoriedade do IBS/CBS

`ibsCbsRequirement` diz se o grupo `IBSCBS` é obrigatório para regime,
subitem e data do fato gerador (`dCompet`), pela tabela `IBSCBS_RULES`, com o
mesmo formato de `ROUTE_RULES`: a primeira regra que casa regime e subitem dá
o início da obrigação (`since`), o `ruleId` e a fonte. A fonte é o Ato
Conjunto RFB/CGIBS 4/2026, art. 1º, III e § 1º, na redação do Ato Conjunto
RFB/CGIBS 7/2026, que conta a obrigação pelos fatos geradores a partir de cada
data:

| `ruleId`          | Regime                | Subitens                | Obrigatório desde |
| ----------------- | --------------------- | ----------------------- | ----------------- |
| `ato4-simples-ii` | Simples, MEI incluído | 1.03, 1.05, 1.09, 16.01 | 01/03/2027        |
| `ato4-simples`    | Simples, MEI incluído | os demais               | 01/01/2027        |
| `ato4-iii-b`      | não optante           | 1.03, 1.05, 1.09        | 01/03/2027        |
| `ato4-iii-c`      | não optante           | 16.01                   | 01/03/2027        |
| `ato4-iii-d`      | não optante           | os demais               | 01/10/2026        |

As plataformas digitais (alínea "a", 01/03/2027) e os fornecimentos fora da
lista da LC 116 (alíneas "e" a "h", 01/01/2027) não se reconhecem pelo
subitem; a regra fica com a data mais cedo do regime, a da alínea "d" para o
não optante e a do § 1º, I, para o Simples. Mandar o grupo
antes da obrigação não é rejeitado (ocorrência 0-1 no leiaute 1.01). A função
não decide canal nem classificação (`cIndOp`, CST, `cClassTrib`), e não
conhece exigências de canal, como a do validador de Campinas.

## Exportação

O tomador no exterior usa NIF ou `cNaoNIF`, endereço completo em `endExt`
(código postal, cidade, estado/província/região) mais logradouro, número e
bairro, e o grupo `comExt` (moeda BACEN, `mdPrestacao`, `vincPrest` etc.). Sem
bairro no endereço, a região, o distrito ou `N/A` cabem em `TSBairro`. `tribISSQN=3`
(exportação) leva `cPaisResult` quando informado (o campo é opcional nos dois
XSD); `tribISSQN=4` (não incidência) é aceito. O local da prestação é o
município (`cLocPrestacao`) ou, na exportação, o país (`cPaisPrestacao`), um só.
O teste de exportação usa um tomador fictício no Canadá, valor em CAD e uma
resposta Olinda sintética, e confere a ordem dos grupos por DOM.

## O que não está provado

- Autorização, rejeição ou cancelamento reais em qualquer ambiente do fisco.
- Que o fisco aceite a DPS que passa no XSD: as regras de negócio do Anexo I
  só ele aplica. A forma sem `dest`, sem `cLocIncid` e com `pAliq` depois de
  `tpRetISSQN` segue o XSD e o Anexo I, mas não foi enviada à IMA nem à Sefin.
- Que o validador do fisco leia o padrão de `TSSerieDPS` sem as âncoras, como
  a cópia de runtime: é inferência da DPS real com série 20001, recusada só
  por outros campos.
- Formato real das respostas: as fixtures em `fixtures/adn/` são sintéticas,
  modeladas pelo tratamento do legado.
- Os caminhos de consulta e eventos e a política RSA-SHA1 no endpoint novo de
  Campinas.
- Cadeia ICP-Brasil, revogação e titularidade do certificado; a verificação
  local só confere a própria assinatura.
- Códigos e mensagens exatos de duplicidade: a detecção usa o padrão textual
  do legado.
- O DANFSe do modelo da NT 008 contra uma NFS-e real: os testes usam XML
  sintético no formato esperado do ADN, inclusive o grupo `IBSCBS` da NFS-e;
  o grupo devolvido de verdade pela Sefin não foi visto. A leitura do QR é
  provada por rasterização do PDF, não por câmera nem pela consulta pública
  aberta.

## Testes

`bun run nfse:test` (ou `vp test run packages/fiscal-nfse`). O pacote entra
também em `bun run platform:test`. Publicado no npm como `@freecorps/fiscal-nfse`.
`schema.test.ts` confere os hashes do manifesto, os originais no catálogo, o ajuste ao carregar e todas
as montagens de DPS e de cancelamento, sem e com assinatura, contra o XSD,
incluindo o equivalente sintético da exportação recusada em 09/10/2026.
