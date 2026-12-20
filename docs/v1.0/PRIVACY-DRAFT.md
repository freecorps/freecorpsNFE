# Política de privacidade e retenção, D06: fontes e decisões

> **Publicada em 01/11/2026 (#428).** A versão mais nova é o arquivo
> [`politica-de-privacidade-2026-12-13.md`](../termos/arquivo/politica-de-privacidade-2026-12-13.md),
> versão 1.4, publicada em 13/12/2026 e vigente a partir de 12/01/2027, que
> só diz "painel" e "projeto" ([versão 1.4](#versão-14-de-13122026)). A
> [`1.3`](../termos/arquivo/politica-de-privacidade-2026-12-11.md),
> publicada em 11/12/2026, vale de 10/01/2027 a 11/01/2027 e descreve o
> serviço de hoje ([versão 1.3](#versão-13-de-11122026)). A
> [`1.2`](../termos/arquivo/politica-de-privacidade-2026-12-09.md),
> publicada em 09/12/2026, vale de 08/01/2027 a 09/01/2027 e
> tira a guarda dos documentos fiscais depois do encerramento
> ([ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md)); até 07/01/2027 vale a
> [`1.1`](../termos/arquivo/politica-de-privacidade-2026-11-09.md), de
> 09/11/2026, que troca a Blacksmith pelo GitHub na execução dos jobs; a 1.0 é
> [`politica-de-privacidade-2026-11-01.md`](../termos/arquivo/politica-de-privacidade-2026-11-01.md).
> A versão mais nova é mostrada sem login em `/privacidade`, com a versão, a
> data de publicação, a situação (em vigor, a partir de quando vale ou quando
> foi substituída, pela data de Brasília), o SHA-256 e a vigência
> (`PRIVACY_POLICY_ARCHIVE`, `platform/convex/lib/privacyPolicyArchive.ts`)
> e as versões anteriores. Ninguém aceita a política; os termos de uso apontam
> para ela. Uma mudança é uma versão nova, num arquivo novo, com o aviso da
> seção 9 quando ela muda o tratamento.
>
> O texto foi aprovado pelo mantenedor em 28/10/2026, sem revisão jurídica
> (#586). Em 01/11 ele recebeu, sem mudar prazos nem bases legais: a Stripe
> como provedora da cobrança por cartão, a classe "Cobrança" na seção 2 e um
> parágrafo sobre a guarda fria do arquivamento, que vale quando o
> arquivamento for ativado. As tabelas viraram listas, porque o console mostra
> só parágrafos, listas e títulos.

## Fontes de cada seção

| Seção | Fonte                                                                                                                                                         |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1, 2  | [RIGHTS.md](../plataforma/RIGHTS.md#papéis-e-responsáveis), [CAPTURE.md](../plataforma/CAPTURE.md) e [BILLING.md](../plataforma/BILLING.md)                   |
| 3     | Bases legais por classe propostas em 25/10 e aprovadas em 28/10 (#586); [avaliação do CNPJ](../licenses/CNPJ-LEGITIMATE-INTEREST.md)                          |
| 4     | Inventário de D03 e o adendo de 29/10; [STRIPE.md](../plataforma/STRIPE.md)                                                                                   |
| 5     | [RETENTION.md](../plataforma/RETENTION.md), D03, D04 e a [documentação da Convex](https://docs.convex.dev/database/backup-restore) consultada em 05/10/2026   |
| 6     | [Encerramento implementado](../plataforma/RETENTION.md#encerramento-implementado-d01) e [Minha conta](../plataforma/RIGHTS.md#exclusão-de-conta)              |
| 7     | [Atendimento a direitos](../plataforma/RIGHTS.md#dados-de-pessoas-físicas-em-documentos-fiscais) e a [caixa de privacidade](../operacao/privacidade-email.md) |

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

## Histórico das condições de D06

Estado das condições em 18/10/2026 (histórico; D03 e D04 foram aceitos em 28/10, ver a nota acima), conforme [Retenção](../plataforma/RETENTION.md):

| Condição                              | Estado                                                                                                                                                                                                         |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D01, encerramento e guarda por classe | Encerramento, expurgo e expurgo ao fim da guarda (#186) implementados; prova só em `convex-test`; guarda contada do ano do encerramento aceita pelo mantenedor em 21/10/2026; aplicação na instalação pendente |
| D02, atendimento a direitos           | Caixa ativada em 21/10, com conta autorizada verificada e ensaio pelo console aceito; substituto indicado, sem conta nem acesso testado ([roteiro](../operacao/privacidade-email.md))                          |
| D03, logs dos provedores              | Roteiro do inventário documentado (#190); configuração da instalação não conferida                                                                                                                             |
| D04, backups                          | Cópia externa configurada em 08/10; agendamentos falharam de 09/10 a 18/10 (RPO violado), corrigidos pela #244 e aprovados em 19/10; custódia definitiva pela #248; ensaio de perda do host pendente           |
| D05, restauração                      | Ensaio local aprovado em 07/10                                                                                                                                                                                 |
| Revisão fiscal/privacidade por classe | Guarda decidida em 07/10; bases legais e papel por classe propostos em 25/10 e aprovados pelo mantenedor em 28/10, sem jurídico                                                                                |

Em 25/10/2026 (#428), o rascunho passou a cobrir a captura fiscal no site,
os dados de terceiros nas notas e uma proposta de base legal por classe, e
ganhou a [cláusula de operadora](OPERADORA-DRAFT.md) como anexo. O site
guardou notas reais de clientes de 22/10/2026 até a publicação sem a política
nem o contrato de operadora que a
[guarda](../plataforma/RETENTION.md#guarda-após-o-encerramento-d01) exige; a
publicação de 01/11/2026 fechou essa lacuna. D01 continua na #80, sem bloquear
a publicação (ADR 0011).
