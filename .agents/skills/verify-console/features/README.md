# Jornadas da verificação do console

| Jornada e filtro | Entrada no console local após `/app/<org>` | Estados | Última execução |
| --- | --- | --- | --- |
| [Telas principais](telas-principais.md) | Início, empresas, documentos, chaves e webhooks | dados, vazio, carregando, erro | 17/12/2026 |
| Cobrança (`cobranca`) | `/usage`, cartão Cobrança | dados, vazio, carregando, erro | 17/12/2026 |
| Uso e plano (`uso`) | `/usage`, página inteira | dados, vazio, carregando, erro | 17/12/2026 |
| Emissões NFS-e (`emissoes`) | `/issuances?company=<empresa>` | dados, vazio, carregando, erro | 17/12/2026 |
| Captura (`captura`) | `/companies/<empresa>?aba=captura` | dados, vazio, carregando, erro | 17/12/2026 |
| Stripe (`stripe`) | `/developer/stripe/<projeto>` | dados, vazio, carregando, erro | 17/12/2026 |

## O que conferir nas novas jornadas

| Tela | Dados | Vazio |
| --- | --- | --- |
| Cobrança | Sandbox sem vencimento | Sem plano em vigor |
| Uso e plano | Plano vigente | Em medição |
| Emissões | Tomador de verificação com nota autorizada pelo simulador | Nenhuma emissão da empresa |
| Captura | Fluxo ativado com aviso de que o Sandbox não consulta a Receita | Ação para ativar a captura |
| Stripe | Evento de teste pendente de dados, sem NIF | Projeto sem conexão |

Em carregamento, a retenção das respostas do Convex mostra o esqueleto comum
do painel. No erro, a rota usa uma organização, empresa ou projeto inexistente.
Nesses estados o cartão de cobrança ainda não existe e a captura inclui a
página inteira. O axe sempre verifica a página inteira.

Para reproduzir a comparação, capture `--screen cobranca` antes e depois de
alterar temporariamente a descrição "Como a organização paga pelo plano."
em [plans-billing.tsx](../../../../apps/console/src/billing/plans-billing.tsx).
Confira o texto nos dois PNG de dados e desfaça só a alteração temporária.

Em 17/12/2026, a rodada completa produziu 40 capturas conformes. Repetimos
as quatro situações de cobrança, emissões e Stripe com a descrição alterada.
Dos 12 PNG, só mudaram os de cobrança com dados e vazio. Nas duas rodadas, o
axe não registrou violações e o Convex devolveu `authorized` para a emissão
e `pending_data` para o evento Stripe.

Contratos de referência: [ACCEPTANCE.md](../../../../docs/v1.0/ACCEPTANCE.md),
[navegador.md](../../../../docs/desenvolvimento/navegador.md) e
[worktrees](../../../../docs/worktrees.md). As provas de domínio de cada tela
continuam nos runners de `apps/console/e2e/`; esta skill confere a aparência e
os estados, não substitui aquelas jornadas.
