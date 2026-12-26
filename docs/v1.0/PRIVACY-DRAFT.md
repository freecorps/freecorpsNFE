# Política de privacidade e retenção, D06: fontes e decisões

O texto publicado de cada versão é o arquivo dela em `docs/termos/arquivo/`;
a lista das versões, a vigência de cada uma e o que `/privacidade` mostra
estão em [Termos](../termos/README.md#política-de-privacidade). Ninguém aceita
a política; os termos de uso apontam para ela. Uma mudança é uma versão nova,
num arquivo novo, com o aviso da seção 9 quando ela muda o tratamento. Este
documento guarda a origem de cada seção e as decisões.

O texto foi aprovado pelo mantenedor em 28/10/2026, sem revisão jurídica
(#586). Antes da publicação de 01/11 ele recebeu, sem mudar prazos nem bases
legais: a Stripe como provedora da cobrança por cartão, a classe "Cobrança" na
seção 2 e um parágrafo sobre a guarda fria do arquivamento. As tabelas viraram
listas, porque o console mostra só parágrafos, listas e títulos.

## Fontes de cada seção

| Seção | Fonte                                                                                                                                                       |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1, 2  | [RIGHTS.md](../plataforma/RIGHTS.md#papéis-e-responsáveis), [CAPTURE.md](../plataforma/CAPTURE.md) e [BILLING.md](../plataforma/BILLING.md)                 |
| 3     | Bases legais por classe propostas em 25/10 e aprovadas em 28/10 (#586); [avaliação do CNPJ](../licenses/CNPJ-LEGITIMATE-INTEREST.md)                        |
| 4     | Inventário de D03 e o adendo de 29/10; [STRIPE.md](../plataforma/STRIPE.md)                                                                                 |
| 5     | [RETENTION.md](../plataforma/RETENTION.md), D03, D04 e a [documentação da Convex](https://docs.convex.dev/database/backup-restore) consultada em 05/10/2026 |
| 6     | [Encerramento implementado](../plataforma/RETENTION.md#encerramento-implementado-d01) e [Minha conta](../plataforma/RIGHTS.md#exclusão-de-conta)            |
| 7     | [Atendimento a direitos](../plataforma/RIGHTS.md#dados-de-pessoas-físicas-em-documentos-fiscais) e a [caixa de privacidade](../operacao/email.md)           |

## Versão 1.3, de 11/12/2026

A [#703](https://github.com/freecorps/freecorpsNFE/issues/703) mostrou que a
1.2 não cita dados que o serviço já trata. A 1.3 os descreve, sem mudar
prazos, bases legais nem provedores; o texto segue para aprovação do dono na
PR, sem revisão jurídica.

| Onde       | Mudança                                                                                                                                | Fonte                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Título, 1  | Nome comercial Freecorps Fiscal                                                                                                        | [ARQUITETURA.md](../ARQUITETURA.md), "Marca e distribuição"                                                  |
| 1, 2, 5, 7 | NFS-e emitidas a pedido do cliente, com DPS, DANFSe e eventos de cancelamento, e o tomador declarado pelo cliente                      | [ISSUANCE.md](../plataforma/ISSUANCE.md#documento-emitido-artefatos-uso-e-auditoria)                         |
| 1, 3       | Liberação da emissão no console, com pessoa, versão e hash dos termos, como a da captura; emergência e verificações pelo GitHub        | [ISSUANCE.md](../plataforma/ISSUANCE.md#liberação-da-emissão-real) (`issuanceGateEvents`)                    |
| 2, 8       | Segredo TOTP e dez códigos de recuperação, cifrados, para quem ativa a verificação em duas etapas                                      | Plugin `twoFactor` em `platform/convex/auth.ts`; a exclusão da conta os apaga (`platform/convex/account.ts`) |
| 2, 3, 5    | Conexões Stripe, com o segredo cifrado, e os avisos de pagamento com os dados do tomador, guardados mesmo sem nota, até o encerramento | [STRIPE.md](../plataforma/STRIPE.md#retenção) e `stripeEvents` em `platform/convex/lib/stripeSchema.ts`      |
| 4          | Os dados da nota vão à Sefin Nacional na emissão, e a captura consulta a Receita, como autoridades fiscais                             | [ISSUANCE.md](../plataforma/ISSUANCE.md#ambientes-e-transporte) e [CAPTURE.md](../plataforma/CAPTURE.md)     |

A seção 9 promete aviso de 30 dias por e-mail e no console a uma mudança no
que é tratado. Por isso a 1.3 vale a partir de 10/01/2027, 30 dias depois da
publicação, e `/privacidade` mostra a situação de cada versão. Na publicação
da 1.3 o aviso por e-mail da política não era automático, e o dono o
dispensou (#788); desde a #753 ele sai na publicação
([Termos](../termos/README.md#política-de-privacidade)).

## Versão 1.4, de 13/12/2026

A [#736](https://github.com/freecorps/freecorpsNFE/issues/736) leva à
política os nomes da #672: "painel" no lugar de "console" e "projeto" no lugar
de "integração". O dono decidiu em 12/12/2026 publicar a troca sozinha, com os
termos de uso 1.8 ([versão 1.8](TERMS-DRAFT.md#versão-18-de-13122026)); o
texto segue para aprovação do dono na PR, sem revisão jurídica.

| Onde          | Mudança                                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1, 2, 4, 6, 9 | "painel" no lugar de "console", nas 7 ocorrências                                                                                                             |
| 2             | "Empresas e projetos" no lugar de "Empresas e integrações", sem repetir "projetos" na lista                                                                   |
| 3             | Autenticar "pessoas e chaves de API" e as "configurações dos projetos"                                                                                        |
| 5, 6          | "projetos" na lista do que é excluído, e o encerramento desativa os projetos, os webhooks e as conexões Stripe e revoga as chaves, como na seção 9 dos termos |
| 5             | "Painel de administração do Convex" no lugar de "painel do deployment", como no item 5 da cláusula de operadora                                               |

"Integração contínua", nos provedores, continua: é o processo de publicação.
Nada muda no que é tratado, para que, com quem ou por quanto tempo; pela
seção 9, uma correção assim fica só no histórico, sem o aviso de 30 dias. A
1.3 traz mudanças de tratamento que ainda esperam 10/01/2027, e a 1.4 as
repete; por isso ela não vale antes da 1.3: vale a partir de 12/01/2027, 30
dias depois da publicação, e a 1.3 vale em 10 e 11/01/2027.

## Captura de NF-e e dados de terceiros

Em 25/10/2026 (#428), o rascunho passou a cobrir a captura de NF-e no site, os
dados de terceiros nas notas e uma proposta de base legal por classe, com a
[cláusula de operadora](OPERADORA-DRAFT.md) como anexo. O site guardou notas
reais de clientes de 22/10/2026 até a publicação sem a política nem o contrato
de operadora que a [guarda](../plataforma/RETENTION.md#guarda-após-o-encerramento-d01)
exige; a publicação de 01/11/2026 fechou essa lacuna.
