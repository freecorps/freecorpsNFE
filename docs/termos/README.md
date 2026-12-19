# Termos da captura fiscal e termos de uso

Este diretório guarda os textos legais do serviço hospedado, cada versão num
arquivo imutável: os termos que a empresa aceita no console para ligar a
[captura fiscal no site](../plataforma/CAPTURE.md#liberação-fiscal-no-site)
(ADR 0007, emenda de 22/10/2026), os [termos de uso](#termos-de-uso), com a
cláusula de operadora, que a organização aceita (#586), e a
[política de privacidade](#política-de-privacidade). As fontes de cada
afirmação e as decisões ficam em `docs/v1.0/`:
[termos de uso](../v1.0/TERMS-DRAFT.md),
[cláusula de operadora](../v1.0/OPERADORA-DRAFT.md) e
[política de privacidade](../v1.0/PRIVACY-DRAFT.md).

| Caminho                                                  | O que é                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [`arquivo/`](arquivo/)                                   | Cada versão oferecida no console, com o texto exato que a pessoa leu e aceitou |
| [`captura-fiscal-proxima.md`](captura-fiscal-proxima.md) | Próxima versão, aprovada sem jurídico em 28/10/2026 (#586); não vigente        |

## Versões arquivadas

| Versão                               | No console desde                                      | SHA-256 do arquivo                                                 | Situação                                                           |
| ------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `captura-fiscal-2026-10-22`          | 22/10/2026, PR #406 (`a4ec90c`)                       | `46dfca81f3c7413e2001d76c011417a9fd03a1f4bb3a863af7e7811a37379daa` | Atual                                                              |
| `emissao-fiscal-2026-12-06`          | Servidor desde 06/12/2026; tela na fase 3 da ADR 0013 | `75004cc194271663e393deca0567e5804761555157e4bc47f68c7bc9c052db30` | Atual                                                              |
| `ciencia-operacao-2026-12-19`        | Servidor desde a #590; a ciência está desligada       | `110864ef09ff56fb06ffbbfce45111dfe02c3e5503f418057a6b190f85bd7bed` | Aguarda o aval do dono antes de ligar                              |
| `termos-de-uso-2026-11-01`           | 01/11/2026 (#428)                                     | `9473250bf91250e3bb6091f01eb1f6e05b6e5259a440027bd7761b3de23e1e3b` | Substituída em 02/11/2026                                          |
| `termos-de-uso-2026-11-02`           | 02/11/2026 (#142)                                     | `3d0ebb439785d879900f7822b6d7bfa2480737ea0acdf8824db6498f85ba5984` | Substituída em 04/11/2026                                          |
| `termos-de-uso-2026-11-04`           | 04/11/2026 (ADR 0012)                                 | `41a617856f796a8d6219d04eb4a5260effc3eb59669d6146c483ca7f2f130748` | Substituída em 05/11/2026                                          |
| `termos-de-uso-2026-11-05`           | 05/11/2026 (#169)                                     | `6454cb58aab5a4608b3971ca3d564ebc13132d4cf7aca1cca14ef638ca15f726` | Substituída em 09/11/2026                                          |
| `termos-de-uso-2026-11-09`           | 09/11/2026                                            | `5e724f85a52c0cdf3fcbfcdd29699c0e94f42007a70b0ea8ec355a67242ba64b` | Substituída em 09/12/2026; vale até 07/01/2027 para quem a aceitou |
| `termos-de-uso-2026-12-09`           | 09/12/2026 (ADR 0014)                                 | `946859d2724954bed57289e5db0f52a321c6611761c6acb6a37eaf8d8276fa33` | Substituída em 11/12/2026; vale até 09/01/2027 para quem a aceitou |
| `termos-de-uso-2026-12-11`           | 11/12/2026 (#703)                                     | `a680e7661b2a285395e8a4b478ccfa35e7bfdf442cac499b1f00cd38c911f9d0` | Substituída em 12/12/2026; vale até 10/01/2027 para quem a aceitou |
| `termos-de-uso-2026-12-12`           | 12/12/2026 (#719)                                     | `365ea6544329d6411fddfe27cbe9adaf307b924b05eaa955eaf008b2081ebdb9` | Substituída em 13/12/2026; vale até 11/01/2027 para quem a aceitou |
| `termos-de-uso-2026-12-13`           | 13/12/2026 (#724, #736)                               | `050d189c466904866819c1216b757a7e3dc6d48022d629deeb4f5c3031a81d5c` | Atual                                                              |
| `politica-de-privacidade-2026-11-01` | 01/11/2026 (#428)                                     | `02742f6e09412c1120dfde651216ce4c4c9c601a63fd453aaf3109dd04a3a899` | Substituída em 09/11/2026                                          |
| `politica-de-privacidade-2026-11-09` | 09/11/2026                                            | `73bafea7430910be042f4afa890eb02cbfab3450fd4fa30018487b67065050c5` | Vale até 07/01/2027                                                |
| `politica-de-privacidade-2026-12-09` | 09/12/2026 (ADR 0014)                                 | `02e8ad2ef6b5cae2a8b88be51686197a26040f043e18c733c6e0ae377bbc2824` | Vale de 08/01/2027 a 09/01/2027                                    |
| `politica-de-privacidade-2026-12-11` | 11/12/2026 (#703)                                     | `d62f97c5d33f7788f04085978f9f12b1957c6c927b340608717002a9a0df8956` | Vale de 10/01/2027 a 11/01/2027                                    |
| `politica-de-privacidade-2026-12-13` | 13/12/2026 (#736)                                     | `5cdf7cc83c392d1c8794ff79518df04da2385eb1196bb6c7c773d79f61851794` | Vale a partir de 12/01/2027                                        |

O texto de `captura-fiscal-2026-10-22` é o mesmo desde que entrou no console.
O histórico do Git mostra uma única mudança no componente, em 23/10/2026
(`82bf10d`, PR #448, da #432): ela trocou classes de CSS e não mudou nenhuma palavra.
Até a #428 o texto vivia só no componente; o arquivo reproduz esse texto, um
parágrafo por linha.

## Termos da ciência da operação

`ciencia-operacao-AAAA-MM-DD` é a família que a empresa aceita antes da primeira
[Ciência da Operação](../plataforma/CAPTURE.md#ciência-da-operação-590)
([ADR 0007](../adr/0007-captura-fiscal-no-site.md), emenda de 10/12/2026), por um
Proprietário ou Administrador. `nfeManifestationTerms` guarda pessoa, versão e
SHA-256, e o registro em vigor fica em `lib/manifestationTerms.ts`. Uma versão
nova pede outro aceite. O prazo de 10 dias e o dever de manifestação conclusiva
vêm do [Ajuste SINIEF 07/05](https://www.confaz.fazenda.gov.br/legislacao/ajustes/2005/AJ007_05),
cláusula décima quinta-C, § 4º, § 5º e caput (90 dias, com as exceções do § 1º).

## Uma fonte só

O arquivo é a única cópia do texto. O console o importa sem transformar
(`apps/console/src/terms/capture-terms.tsx`) e o mostra no formulário de ativação e
na página `/termos/captura-fiscal/<versão>`, que só abre para quem entrou no
console. O servidor guarda a versão e o SHA-256 de cada arquivo em
`CAPTURE_TERMS_ARCHIVE` (`platform/convex/lib/fiscalCaptureRelease.ts`).
`apps/console/src/terms/capture-terms.test.tsx` falha quando:

- um arquivo de `arquivo/` não está em `CAPTURE_TERMS_ARCHIVE`, ou o inverso;
- o SHA-256 do arquivo difere do registrado;
- o arquivo tem CR ou BOM, ou marcação que o console mostraria crua (ênfase,
  link, colchetes, lista numerada, recuo, título que não seja um bloco de uma
  linha `## Título`);
- o texto que o console mostra difere do arquivo.

O formatador não toca `docs/termos/arquivo/` (`vite.config.ts`), e o
`.gitattributes` fixa LF nesses arquivos. O texto aceito por alguém não muda:
um texto novo é outra versão, num arquivo novo.

Para conferir um hash, com o arquivo como está no Git:

```sh
git show HEAD:docs/termos/arquivo/captura-fiscal-2026-10-22.md | sha256sum
```

No PowerShell, num checkout com LF:

```powershell
Get-FileHash -Algorithm SHA256 docs\termos\arquivo\captura-fiscal-2026-10-22.md
```

## O que o servidor registra no aceite

`captureRelease.enable` só aceita a versão atual (`CAPTURE_TERMS_VERSION`;
outra responde `CAPTURE_RELEASE_TERMS_REQUIRED`). O evento
`console_release` de `captureReleaseEvents` grava a pessoa
(`membershipId`), a versão (`terms`) e, desde a #428, o SHA-256 do texto
(`termsSha256`), escolhidos pelo servidor. Os aceites anteriores têm só a
versão; como o texto de uma versão não muda, a versão continua apontando para
o arquivo certo, e nenhum aceite antigo foi reescrito.

`captureRelease.status` devolve `acceptedTerms`, o aceite da liberação em
vigor, lido do evento que liberou: a versão, o horário e o nome de quem
aceitou. O nome vai só para Proprietário e Administrador, os papéis que veem
os membros da organização ([ORGANIZATIONS.md](../plataforma/ORGANIZATIONS.md));
os outros papéis recebem `acceptedBy: null`. O nome é o que o membership
guarda, também de quem já saiu. Com a captura desligada, retirada pela
Freecorps ou cortada no deployment, o valor é `null`.

Para as pessoas, cada versão se chama pela data em que passou a ser pedida
(`since` em `CAPTURE_TERMS_ARCHIVE`): a linha "Captura fiscal ativa" diz
"Termos de 22/10/2026 aceitos por <nome> em <data e hora>" e o link "Ler os
termos". O identificador da versão fica na página dos termos, com a situação
("Em vigor para novas ativações", ou "Substituída em <data>; vale para as
ativações feitas antes até <último dia do prazo>, prazo para aceitar a nova")
e o hash. O link leva o endereço de onde foi aberto
(`?voltar=`, conferido como o retorno do login), e "Voltar" devolve a pessoa
à aba Captura da empresa; aberta direto, a página oferece as organizações. O
formulário de ativação mostra o texto da versão que o servidor pede; uma
página aberta antes de uma versão nova, sem esse texto, não deixa marcar o
aceite.
Evidência no navegador.

## Publicar uma versão nova

Nada disso foi feito. O mantenedor aprovou o texto da próxima versão em
28/10/2026, sem revisão jurídica (#586); falta o plano e o preço da captura.

1. Fechar o texto com o dono, sem marcadores "a definir".
2. Criar `arquivo/captura-fiscal-AAAA-MM-DD.md` no subconjunto aceito pelo
   console (parágrafos de uma linha e listas com `- `).
3. Acrescentar a versão, o hash e a data (`since`) a `CAPTURE_TERMS_ARCHIVE` e trocar
   `CAPTURE_TERMS_VERSION`. A versão anterior fica no arquivo e no registro.
4. Atualizar a tabela acima.

Trocar `CAPTURE_TERMS_VERSION` vale de imediato para novas ativações. Para
as empresas já liberadas, o dono decidiu em 28/10/2026 (#428): o console pede
o novo aceite e, 30 dias depois da data da versão nova (`since`), as
consultas à Receita esperam o aceite, sem retirar a liberação nem apagar
nada. Um Proprietário ou Administrador aceita na aba Captura, e as consultas
voltam em até uma hora. O servidor grava esse aceite como o da ativação, com
pessoa, versão e SHA-256 (evento `console_terms`), e a linha "Captura fiscal
ativa" passa a citá-lo
([CAPTURE.md](../plataforma/CAPTURE.md#liberação-fiscal-no-site)). Por isso
a data em `since` precisa ser a do dia em que a versão entra no console: ela
conta o prazo.

## Termos da emissão fiscal

O proprietário ou administrador aceita os termos `emissao-fiscal-<data>` ao
liberar a emissão real de NFS-e no site ([ADR 0013](../adr/0013-emissao-fiscal-no-site.md)).
O servidor guarda a versão e o SHA-256 de cada arquivo em
`ISSUANCE_TERMS_ARCHIVE` (`platform/convex/lib/issuanceTerms.ts`), e
`issuanceFiscal.enable` grava no evento `console_release` de
`issuanceGateEvents` a pessoa, a versão e o hash, como na captura. Só a versão
atual (`ISSUANCE_TERMS_VERSION`) libera; outra responde
`ISSUANCE_RELEASE_TERMS_REQUIRED`. `apps/console/src/terms/terms-of-use.test.tsx`
confere arquivo, versão, hash, LF e ausência de BOM.

## Termos de uso

A primeira versão, `termos-de-uso-2026-11-01` (versão 1.0, com a cláusula
de operadora), entrou no console em 01/11/2026 (#428). As organizações
criadas desde então a aceitam na criação; as que já existiam têm até
01/12/2026, meia-noite de Brasília, para aceitar, e depois disso não criam
operações novas até o aceite. A data não depende de uma release global
([ADR 0011](../adr/0011-entregas-graduais.md)). O mantenedor aprovou o texto,
inclusive o anual da seção 5A e a custódia fria da seção 9, sem revisão
jurídica ([decisões de 01/11](../v1.0/TERMS-DRAFT.md#decisões-de-01112026)).
O registro da publicação está em
evidence/428/publicacao-2026-11-01.md.

A versão 1.1, `termos-de-uso-2026-11-02`, entrou no console em 02/11/2026. Ela
só tira da seção 1 a importação de lotes NFS-e ABRASF, retirada da plataforma
no mesmo dia (#142), e diz que as NFS-e já importadas continuam para leitura,
download e exportação; o resto do texto é o da 1.0. O mantenedor decidiu
publicá-la na hora, com o aviso e os 30 dias da seção 11: as organizações
aceitam a 1.1 até 02/12/2026, meia-noite de Brasília, inclusive as que ainda
não tinham aceitado a 1.0.

A versão 1.2, `termos-de-uso-2026-11-04`, entrou no console em 04/11/2026. Ela
leva a cobrança ao aniversário da contratação
([ADR 0012](../adr/0012-periodo-por-aniversario.md)): o primeiro parágrafo da
seção 5 diz que as cotas do Gratuito seguem o mês civil UTC e as dos planos
pagos, o mês da assinatura, e a seção 5A é nova inteira. Nela, os planos
pagos são só por cartão, cada mês da assinatura vai da data e hora da
contratação ao mesmo dia e hora do mês seguinte, o mensal e o anual são
cobrados na contratação e renovam no aniversário, e o reembolso do anual
conta os meses da assinatura. O Pix, a escolha do meio de pagamento e a
contratação recusada antes do dia 1 saem. O resto do texto é o da 1.1. O dono
aprovou o texto em 03/11/2026
([decisão](../v1.0/TERMS-DRAFT.md#decisão-de-03112026)); as organizações
aceitam a 1.2 até 04/12/2026, meia-noite de Brasília, inclusive as que ainda
não tinham aceitado a 1.1.

A versão 1.3, `termos-de-uso-2026-11-05`, entra no console em 05/11/2026. Ela
alinha os termos à guarda da NF-e real importada no Sandbox (#108, #169): a
seção 2 diz que o Sandbox tira o efeito fiscal da emissão simulada, não da
NF-e importada; a seção 9 e o item 11 da cláusula de operadora dizem que uma
nota recebida conta como dado de Produção, mesmo guardada no Sandbox, salvo
quando o XML a declara emitida em homologação; e o parágrafo "Organização só
com Sandbox" segue esse critério. O resto do texto é o da 1.2
([decisão](../v1.0/TERMS-DRAFT.md#decisão-de-04112026)). As organizações
aceitam a 1.3 até 05/12/2026, meia-noite de Brasília, inclusive as que ainda
não tinham aceitado a 1.2.

A versão 1.4, `termos-de-uso-2026-11-09`, entra no console em 09/11/2026. Ela
troca a Blacksmith pelo GitHub como suboperador que executa os jobs de
integração contínua, publicação e backup, nos itens 7 e 8 da cláusula de
operadora, porque todos os workflows passaram para o runner do GitHub. O
resto do texto é o da 1.3. O item 7 promete aviso de 30 dias antes de trocar
um suboperador; o mantenedor decidiu em 09/11/2026 fazer a troca de imediato
porque o serviço não tem clientes, só organizações da própria Freecorps. As
organizações existentes aceitam a 1.4 até 09/12/2026, meia-noite de Brasília.

A versão 1.5, `termos-de-uso-2026-12-09`, entra no console em 09/12/2026. Ela
traz a guarda só com a conta ativa da
[ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md) (#495): a seção 4 diz
que a guarda exigida por lei é do emitente e do destinatário, pelo prazo da
legislação aplicável, com o CTN, art. 173, como exemplo; a falha de pagamento
da seção 5A bloqueia entradas e operações novas no vencimento, mantém leitura
e exportação até o 70º dia e então encerra a organização; a seção 8 separa a
suspensão da falta de pagamento; a seção 9 guarda o XML e o PDF por 5 anos da
emissão só enquanto a organização está ativa, apaga os documentos fiscais ao
fim da janela de exportação, encerra o Gratuito parado por 12 meses depois de
aviso e 60 dias e tira o arquivamento com custódia fria; e os itens 1 e 11 da
cláusula de operadora deixam a guarda depois do encerramento. O resto do texto
é o da 1.4. O mantenedor aprovou o texto na PR. As organizações existentes
aceitam a 1.5 até 08/01/2027, meia-noite de Brasília. Até o código da
[#492](https://github.com/freecorps/freecorpsNFE/issues/492) ser publicado,
a plataforma faz menos do que o texto permite: nada é encerrado por
inadimplência nem por inatividade do Gratuito, e o encerramento ainda guarda
os documentos fiscais.

A versão 1.6, `termos-de-uso-2026-12-11`, entra no console em 11/12/2026
(#703). Ela descreve o serviço de hoje, sem mudar prazos, preços, guarda nem
cobrança: a emissão real de NFS-e em Produção, pela Sefin Nacional, para a
empresa que a libera no console, inclusive a pedida pela conexão Stripe, com a suspensão dela na seção 8; a
importação de NFC-e 65, CT-e 57 e CT-e OS 67; o canal de segurança; o nome
Freecorps Fiscal; e, na cláusula de operadora, a emissão, a DPS e o DANFSe.
As fontes de cada mudança estão em
[TERMS-DRAFT.md](../v1.0/TERMS-DRAFT.md#versão-16-de-11122026). O dono
aprova o texto na PR. As organizações existentes aceitam a 1.6 até
10/01/2027, meia-noite de Brasília, inclusive as que ainda não tinham
aceitado a 1.5; as regras que a 1.5 trouxe continuam valendo a partir de
08/01/2027, como ela anunciou.

A versão 1.7, `termos-de-uso-2026-12-12`, entra no console em 12/12/2026
(#719). Ela acompanha a troca do plano de entrada da #708: o antigo Gratuito
passa a se chamar plano Sandbox, sem custo e só para teste, sem importação,
captura nem emissão novas em Produção, e a Produção passa a pedir um plano
pago, a partir do Essencial. A proibição de multiplicar o plano gratuito vale
para o Sandbox, e o encerramento por 12 meses sem atividade vale para a
organização com dados de Produção no plano Sandbox ou sem plano. O
preço continua fora do texto: é o que o console mostra. O resto do texto é o
da 1.6, e as fontes de cada mudança estão em
[TERMS-DRAFT.md](../v1.0/TERMS-DRAFT.md#versão-17-de-12122026). O dono aprova
o texto na PR. As organizações existentes aceitam a 1.7 até 11/01/2027,
meia-noite de Brasília, inclusive as que ainda não tinham aceitado a 1.6.

A versão 1.8, `termos-de-uso-2026-12-13`, entra no console em 13/12/2026
(#724, #736). Ela acompanha a PR #724: na seção 5A, o anual sobe para
qualquer plano anual maior, o Essencial para o Intermediário ou o Grande e o
Intermediário para o Grande, mais de uma vez no mesmo período, pela diferença
dos anuais a partir do plano do mês em curso; cada mudança se desfaz nos 7
dias do próprio pagamento, da última para a primeira, e volta ao plano
anterior a ela. Ela também aplica os nomes da #672: "painel" no lugar de
"console" e "projeto" no lugar de "integração"; na seção 9, o encerramento
desativa os projetos, os webhooks e as conexões Stripe e revoga as chaves,
como o código faz. O resto do texto é o da 1.7
([fontes](../v1.0/TERMS-DRAFT.md#versão-18-de-13122026)). A 1.7 entrou no
console em 12/12/2026, e a 1.8 leva a data do dia seguinte: a PR é mergeada
e publicada em 13/12/2026. O dono aprova o texto na PR. As organizações
existentes aceitam a 1.8 até 12/01/2027, meia-noite de Brasília, inclusive as
que ainda não tinham aceitado a 1.7.

Cada versão é um arquivo `arquivo/termos-de-uso-AAAA-MM-DD.md`, imutável, no
subconjunto aceito pelo console, e o servidor guarda a versão, o SHA-256 e a
data em que entrou no console em `TERMS_OF_USE_ARCHIVE`
(`platform/convex/lib/termsOfUseArchive.ts`). O console importa o arquivo sem
transformar e o mostra no aceite e nas páginas públicas, sem login, `/termos`
(a versão em vigor) e `/termos/uso/<versão>`, com a versão, a data, o hash e
as outras versões. O build do console grava um HTML de cada uma dessas
páginas, com título, descrição e o texto, e só `/termos` entra na busca
([PUBLIC.md](../plataforma/PUBLIC.md#indexação-e-publicação)); versão nova
entra sozinha, sem passo extra. `apps/console/src/terms/terms-of-use.test.tsx` falha nas mesmas
condições do teste da captura e quando um arquivo do diretório não é de uma
das três famílias. O que o fluxo faz com a versão em vigor está em
[ORGANIZATIONS.md](../plataforma/ORGANIZATIONS.md#termos-de-uso).

Nos testes da plataforma nenhuma versão vigora (`tests/setup/terms-of-use.ts`):
as organizações das suítes nascem sem o aceite que `organizations.create`
grava. `platform/convex/termsOfUse.test.ts` e `platform/convex/termsOfUseNotice.test.ts`
provam o aceite, o aviso e o corte com versões próprias.

Para publicar uma versão nova:

1. Fechar o texto com o dono, sem colchetes, com a versão e a data.
2. Criar `arquivo/termos-de-uso-AAAA-MM-DD.md` com os termos e a cláusula
   de operadora, no subconjunto do console.
3. No perfil com clientes, o e-mail de contas precisa estar ligado com
   `ACCOUNT_EMAIL_RECIPIENTS=*`, que tira a allowlist só no perfil
   `installation`; senão o aviso não chega a todos. O mantenedor decidiu em
   29/10/2026 (#428) tirá-la ([e-mail de contas](../plataforma/ACCOUNT-EMAIL.md#caminho-da-requisição-e-limites)).
4. Acrescentar a versão, o hash e a data (`since`) a `TERMS_OF_USE_ARCHIVE`
   e trocar `TERMS_OF_USE_VERSION`, no mesmo PR, e a linha da tabela acima.
5. Publicar a plataforma no mesmo dia. O aviso por e-mail aos proprietários e
   administradores, que a seção 11 dos termos promete, sai sozinho depois da
   publicação (#594), descrito abaixo.

`since` é o dia em que a versão entra no console: as organizações novas
aceitam desde então, e as existentes têm 30 dias para aceitar antes do
corte. A primeira versão também contou 30 dias para todas as organizações que
já existiam.

O estado `sent` da fila comprova aceitação pelo provedor, não recebimento
na caixa do destinatário; o registro da publicação distingue as duas
observações. Testes com relógio simulado comprovam a regra do prazo, não o
transcurso desse prazo na instalação.

## Política de privacidade

A política não é aceita: ela vale para todos e fica pública em
`/privacidade`, com a versão, a data, o hash e as versões anteriores
(`/privacidade/<versão>`), como promete a seção 9 dela; como nos termos de
uso, só `/privacidade` entra na busca. Cada versão é um
arquivo `arquivo/politica-de-privacidade-AAAA-MM-DD.md`, no mesmo subconjunto,
registrado com o SHA-256, a data de publicação (`since`) e a de vigência
(`effective`) em `PRIVACY_POLICY_ARCHIVE`
(`platform/convex/lib/privacyPolicyArchive.ts`); `PRIVACY_POLICY_VERSION` é a
versão mais nova, a que `/privacidade` mostra. A linha "Situação" de cada
versão e a lista de versões dizem, pela data de Brasília no carregamento da
página, qual vale hoje, a partir de quando vale uma versão publicada e quando
uma versão foi substituída (#703). `apps/console/src/terms/privacy-policy.test.tsx` falha nas mesmas
condições dos termos. A primeira versão, `politica-de-privacidade-2026-11-01`,
vale desde 01/11/2026 (#428). A 1.1, `politica-de-privacidade-2026-11-09`,
vale desde 09/11/2026: o GitHub passa a executar os jobs, inclusive o backup,
no lugar da Blacksmith, que continua listada só pelos logs dos jobs que
executou. Sem clientes, o mantenedor dispensou o aviso de 30 dias da seção 9. A 1.2,
`politica-de-privacidade-2026-12-09`, foi publicada em 09/12/2026 e vale a
partir de 08/01/2027, com os termos de uso 1.5
([ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md), #505): os documentos
fiscais ficam guardados só enquanto a organização está ativa e são excluídos
no fim do prazo para exportar (30 dias no encerramento, 70 dias do vencimento
na falta de pagamento, 60 dias do aviso no Gratuito sem atividade); depois do
encerramento ficam só os registros da própria Freecorps. Como na 1.1, sem
clientes, o mantenedor dispensou o aviso de 30 dias da seção 9 em
09/12/2026; a vigência continua em 08/01/2027, a mesma dos termos 1.5 para
as organizações que já existiam. Desde a publicação, `/privacidade` mostra a
1.2 como versão atual, com a data de publicação e a de vigência no
cabeçalho, e a 1.1 no histórico: a página serve de aviso, e até 08/01/2027
vale a 1.1. Uma versão nova que mude o tratamento exige o
aviso de 30 dias da seção 9, por e-mail e no painel. Até a #753, o aviso
automático cobria só os termos de uso, e o e-mail da política era feito à
parte; o fluxo de hoje está em [Publicar uma versão nova da
política](#publicar-uma-versão-nova-da-política). No
painel, desde a #788, as páginas da organização mostram a todo membro cada
versão publicada que ainda não vale e o dia em que passa a valer, com o link
para `/privacidade`, até a vigência da última
(`apps/console/src/terms/privacy-policy-notice.tsx`). Ninguém aceita a
política, então o aviso não pede nada e pode ser fechado; fechado, fica assim
no navegador até sair uma versão mais nova.

A 1.3, `politica-de-privacidade-2026-12-11`, foi publicada em 11/12/2026 e
vale a partir de 10/01/2027 (#703). Ela descreve dados que o serviço já
trata e a 1.2 não citava: as NFS-e emitidas, com a DPS, o DANFSe e os dados
do tomador, enviados à Sefin Nacional; a conexão Stripe e os avisos de pagamento que ela guarda; a liberação da emissão pelo console;
e o segundo fator da verificação em duas etapas. Os prazos, as bases legais
e os provedores são os da 1.2
([fontes](../v1.0/PRIVACY-DRAFT.md#versão-13-de-11122026)). Com isso, a 1.1
vale até 07/01/2027, a 1.2 em 08 e 09/01/2027, e a 1.3 em 10 e 11/01/2027, até a 1.4. O
prazo do aviso por e-mail de 30 dias antes da vigência terminou em 11/12/2026
sem envio; como na 1.1 e na 1.2, sem clientes afetados, o dono dispensou em
14/12/2026 o e-mail da 1.3 e da 1.4 (#788). O aviso no painel mostra a 1.2,
a 1.3 e a 1.4, cada uma até a véspera da sua vigência, e some em 12/01/2027.

A 1.4, `politica-de-privacidade-2026-12-13`, foi publicada em 13/12/2026 e
vale a partir de 12/01/2027 (#736). Ela só diz "painel" no lugar de
"console" e "projeto" no lugar de "integração", com os termos de uso 1.8, sem
mudar o tratamento
([fontes](../v1.0/PRIVACY-DRAFT.md#versão-14-de-13122026)). Como repete as
mudanças da 1.3, que esperam 10/01/2027, ela não vale antes: a 1.3 vale em 10
e 11/01/2027, e a 1.4 desde 12/01/2027.

### Publicar uma versão nova da política

1. Fechar o texto com o dono e criar
   `arquivo/politica-de-privacidade-AAAA-MM-DD.md`, no subconjunto do console.
2. Acrescentar a versão, o hash, a data de publicação (`since`) e a de
   vigência (`effective`) a `PRIVACY_POLICY_ARCHIVE` e trocar
   `PRIVACY_POLICY_VERSION`, com a linha da tabela acima. `effective` fica
   pelo menos 30 dias depois de `since`; uma mudança exigida por lei ou
   segurança pode valer antes, com o motivo em `shortNotice`, e o e-mail sai
   no dia da publicação.
   `apps/console/src/terms/privacy-policy.test.tsx` recusa a versão com menos
   de 30 dias sem motivo.
3. Uma correção que não muda o tratamento fica só no histórico (seção 9):
   registre o motivo em `noticeWaived`, e nenhum e-mail sai dela. Uma versão
   anterior ainda não vigente e não dispensada continua sendo avisada.
4. Publicar a plataforma no mesmo dia em que `since` diz. O e-mail aos
   proprietários e administradores de cada organização aberta sai sozinho
   depois da publicação (#753), descrito abaixo, e o painel mostra a versão
   até a vigência.

### Aviso por e-mail

Depois de cada publicação de um perfil com organizações (sandbox hospedado,
bootstrap incluído, produção fiscal da emissão, validação e instalação
própria local), o publicador chama `termsOfUseNotice:start`, que avisa os
termos de uso e, desde a #753, a política de privacidade; na instalação
hospedada independente, que o operador publica pela CLI do Convex, quem chama
é ele
([instalação própria](../operacao/instalacao-propria.md#convex-cloud-e-servidor-próprio-hospedado)).
Com uma versão em
vigor, ele percorre as organizações em lotes de 100 e avisa **uma vez cada
organização por versão**, com uma mensagem a cada membro ativo com papel
`owner` ou `admin`, com a versão, a data de
vigência (`since` mais 30 dias, à meia-noite de Brasília) e o link para
`/termos/uso/<versão>`. Não recebem a organização encerrada, a que já aceitou
a versão e a que não tem proprietário nem administrador ativo. Como o envio
sai na publicação que põe a versão no console, os 30 dias da seção 11 contam
dela; por isso `since` é o dia dessa publicação, e o PR que muda
`TERMS_OF_USE_VERSION` não deve esperar para ser publicado.

O envio usa o canal do [e-mail de contas](../plataforma/ACCOUNT-EMAIL.md), com
as mesmas regras: no perfil de desenvolvimento (`APP_ENV=development`), que
inclui os worktrees e a instalação própria local de `scripts/selfhost.mjs`,
as mensagens ficam no coletor; nos demais, inclusive a instalação hospedada
independente (`APP_ENV=installation`), só os destinatários autorizados em
`ACCOUNT_EMAIL_RECIPIENTS` recebem, pela Cloudflare, ou todos com `*`, que
só a instalação aceita; na validação, portanto, só as contas da allowlist. Cada mensagem tem uma tentativa, sem
repetição automática; a linha da organização termina `sent`, `partial` ou
`unconfirmed` conforme o provedor aceite todas, parte ou nenhuma, sem
reenvio, e o aviso no console continua valendo. A falha da chamada a `start`
fica no recibo da publicação, que não reprova (no self-host local, só no log;
na instalação independente, na saída da CLI). Com `TERMS_OF_USE_VERSION` em
`null` ou com o
e-mail de contas desligado, nada é registrado nem enviado. Detalhes em
[ORGANIZATIONS.md](../plataforma/ORGANIZATIONS.md#termos-de-uso).

O aviso da política (#753) segue o mesmo caminho, canal e regras, com três
diferenças: vai a toda organização aberta com proprietário ou administrador
ativo, porque a política não é aceita; avisa cada versão sem `noticeWaived`
que ainda não vale, ou que vale desde o dia da publicação, nesse dia; e a
mensagem traz a data de publicação, a de vigência (`effective`) e o link para
`/privacidade/<versão>`. A 1.4,
versão mais nova quando o envio entrou, tem `noticeWaived` (#788), então a
primeira política avisada por e-mail será a próxima. Detalhes em
[ORGANIZATIONS.md](../plataforma/ORGANIZATIONS.md#termos-de-uso).
