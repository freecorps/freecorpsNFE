# freecorpsNFE

**Emita NFS-e nacional e transforme XML de NF-e em dados para o seu sistema**
com a [API REST](docs/v1.0/API-REFERENCE.md), o [SDK TypeScript](packages/sdk/README.md)
ou o [Painel](https://nfe.freecorps.com.br/app).

[Ver um XML de exemplo sem cadastro](https://nfe.freecorps.com.br/docs/visualizar-xml-nfe) ·
[Ler os guias](https://nfe.freecorps.com.br/docs) · [Instalar o SDK](#integrar-com-typescript)

## Tente emitir uma NFS-e no sandbox em 5 minutos

Com a [empresa declarada e o perfil de emissão configurado](https://nfe.freecorps.com.br/docs/emitir-nfse#requisitos),
faça o teste pelo Painel, sem chave de API. A empresa de demonstração não emite.

1. Abra **Emissões NFS-e** → **Nova emissão** e confira a empresa e o ambiente **Sandbox**.
2. Informe o serviço, o valor e o tomador. Revise os dados e envie o pedido.
3. Acompanhe a emissão. Quando o simulador autorizar, baixe o XML e o DANFSe em PDF.

![Emissão simulada de NFS-e, do envio ao download após a autorização](docs/plataforma/nfse-sandbox.gif)

O sandbox simula a resposta do fisco. A nota sai **sem validade fiscal**.
Em [produção](https://nfe.freecorps.com.br/docs/emitir-nfse#producao), a emissão real tem validade fiscal.

**Licença** — O SDK é MIT. A [Freecorps 1.0](LICENSE) permite uso interno da plataforma e do motor fiscal e exige autorização escrita para prestar serviços fiscais a terceiros, inclusive em um ERP.

## O que dá para fazer

- Organizar organizações, membros, empresas, projetos e API keys com escopos e
  concessões.
- Importar NF-e 55 com deduplicação e consultar XML original, JSON normalizado,
  itens, eventos e histórico de processamento.
- Validar NF-e tecnicamente e consultar referências fiscais e cadastro.
- Guardar certificados A1 num cofre e capturar NF-e por NSU direto da Receita.
- Receber webhooks assinados, com retentativas e controle de acesso.
- Acompanhar consumo, cotas, auditoria e exportações.

Validação XML não comprova autorização fiscal. Os limites de cada recurso estão
em [capacidades e limites](docs/v1.0/ACCEPTANCE.md#capacidades-e-limites).

## Integrar com TypeScript

Crie uma conta em [nfe.freecorps.com.br/signup](https://nfe.freecorps.com.br/signup),
crie um projeto no Painel e conceda a ele acesso a uma empresa no sandbox
com `companies:read`. Gere a chave de sandbox com esse mesmo escopo para
listar empresas. Defina `FREECORPS_API_KEY` no servidor e instale o SDK.

```bash
npm install @freecorps/freecorpsnfe-sdk
```

```ts
import { FreecorpsClient } from "@freecorps/freecorpsnfe-sdk";

const client = new FreecorpsClient({
  baseUrl: "https://api.nfe.freecorps.com.br",
  apiKey: process.env.FREECORPS_API_KEY!,
  environment: "sandbox",
});

const companies = await client.companies.list({ limit: 20 });
```

Cada recurso da API é uma propriedade do cliente, com um método por operação,
desde a 0.2.0. A 0.3.0, publicada no npm em 12/12/2026, traz o contrato 9.0.0
e lê respostas com campos que ela ainda não conhece. A 0.4.0, ainda não publicada,
acrescenta `client.webhooks.deleteEndpoint` e `client.issuances.getReadiness`. `client.call("listCompanies", …)`
continua como a forma de baixo nível. O SDK requer Node 22 ou 24. O [guia do SDK](docs/v1.0/SDK.md) cobre retentativas,
idempotência e verificação de webhooks; o contrato completo está no
[OpenAPI](docs/v1.0/openapi.json). Não coloque API keys em código, URLs ou
bundles de navegador.

Quer rodar a plataforma na sua própria infraestrutura? Siga a
[instalação própria](docs/operacao/instalacao-propria.md).

## Algumas notas

> [!WARNING]
> **A emissão NFS-e tem validade fiscal em produção** para a empresa que ativa
> a emissão real no console, com o próprio A1; no sandbox, pela API e pelo SDK,
> o transporte é simulado e a nota sai sem validade fiscal
> ([ISSUANCE.md](docs/plataforma/ISSUANCE.md)).

O serviço hospedado roda no perfil sandbox, com transporte fiscal e crons
desligados. Há três exceções, cada uma ligada por empresa no console com o
próprio A1. A captura de NF-e lê, desde 22/10/2026, a distribuição real da
Receita em consultas agendadas por stream
([ADR 0007](docs/adr/0007-captura-fiscal-no-site.md),
[runbook](docs/operacao/captura-fiscal.md)). A emissão de NFS-e vai à Sefin
Nacional desde 08/12/2026
([ADR 0013](docs/adr/0013-emissao-fiscal-no-site.md)). A captura de NFS-e, que lê a
distribuição do Ambiente Nacional, está pronta no código e ainda não foi
ligada no serviço hospedado
([ADR 0018](docs/adr/0018-captura-nfse-no-site.md),
[runbook](docs/operacao/captura-fiscal.md#captura-nfs-e)). A entrega de webhooks por HTTPS
está ativa desde 07/10/2026.

A importação de lotes NFS-e ABRASF saiu em 02/11/2026; as NFS-e já importadas
ficam só para leitura ([IMPORTS.md](docs/plataforma/IMPORTS.md#lotes-nfs-e-abrasf-retirados)).
Esta plataforma substituiu o serviço antigo no mesmo endereço. O backoffice
Clerk e o motor de emissão NFS-e/NFC-e daquele serviço saíram na #345 e não
fazem parte deste repositório.

## Documentação

O [índice da documentação](docs/README.md) organiza tudo pela tarefa.

- [SDK e quickstart](docs/v1.0/SDK.md)
- [Referência REST](docs/v1.0/API-REFERENCE.md) e [OpenAPI](docs/v1.0/openapi.json)
- [Webhooks](docs/plataforma/WEBHOOKS.md)
- [Captura de NF-e](docs/plataforma/CAPTURE.md) e [certificados](docs/plataforma/CERTIFICATES.md)
- [Retenção de dados](docs/plataforma/RETENTION.md)
- [Capacidades e aceite](docs/v1.0/ACCEPTANCE.md) e [evidências](docs/v1.0/EVIDENCE.md)
- [Arquitetura](docs/ARQUITETURA.md) e [decisões (ADRs)](docs/adr/)
- [Instalação própria](docs/operacao/instalacao-propria.md) e
  [publicação em produção](docs/operacao/deploy-producao.md)

## Quer contribuir? Leia isto antes

Leia o [CONTRIBUTING.md](CONTRIBUTING.md) e os
[termos de contribuição](CONTRIBUICOES.md) antes de abrir uma issue ou PR. O
repositório é público, inclusive issues, logs e artefatos do CI: use só dados
fictícios. Vulnerabilidades vão por
[relato privado](https://github.com/freecorps/freecorpsNFE/security/advisories/new)
([SECURITY.md](SECURITY.md)).

### Instale o `vp`

O projeto usa [Vite+](https://viteplus.dev/guide/), então você precisa do
comando global `vp`. Também são necessários Git, Bun 1.4.0 e Node com npm.

macOS / Linux:

```bash
curl -fsSL https://vite.plus | bash
```

Windows (PowerShell):

```powershell
irm https://vite.plus/ps1 | iex
```

### Instale as dependências e crie um worktree

```bash
vp install --frozen-lockfile
bun run worktree:create feat/minha-tarefa --from origin/main --app platform
cd ../freecorpsNFE-worktrees/feat-minha-tarefa
bun run dev
```

Cada worktree tem banco, portas e segredos locais próprios, sem conta Convex
nem credenciais da Freecorps. `bun run dev` sobe backend e frontend juntos e
imprime a URL do site. Abra `/signup` com um e-mail fictício e leia o código de
verificação em outro terminal:

```bash
bun run worktree mail conta@development.invalid
```

O passo a passo completo está em [docs/worktrees.md](docs/worktrees.md).

### Verifique as mudanças

```bash
vp check
vp test run
bun run ci:local
```

`bun run help` lista todos os scripts e os roteiros rodados pelo caminho, com a
aplicação e o ambiente que cada um atinge. Os testes por área estão em
[ci.md](docs/desenvolvimento/ci.md#testes), que também descreve o que o CI
confere. Nenhum script
publica em produção; isso cabe ao workflow `Deploy production`, disparado a
cada push na `main`.

### Onde fica cada coisa

| Caminho                 | O que tem                                                         |
| ----------------------- | ----------------------------------------------------------------- |
| `apps/console/`         | Console React, site, guias públicos e o Worker Cloudflare         |
| `platform/convex/`      | Backend: Better Auth, permissões, documentos, API e tarefas       |
| `packages/contracts/`   | Contratos externos e geração do OpenAPI                           |
| `packages/fiscal-core/` | Identificação fiscal e decimais exatos                            |
| `packages/fiscal-nfe/`  | Parsing, validação, normalização e distribuição NF-e              |
| `packages/fiscal-nfse/` | Núcleo de emissão NFS-e                                           |
| `packages/sdk/`         | Cliente TypeScript e verificador de webhooks                      |
| `scripts/`              | Worktrees, builds, validação, publicação e provas de distribuição |
| `docs/`                 | Contratos, procedimentos, decisões e evidências                   |

## Licença

A plataforma e o motor usam a Licença de Código Disponível Freecorps 1.0; o SDK
cliente usa MIT. O código é público desde 03/11/2026. As condições para schemas,
dados, dependências e servidor Convex estão em [LICENSING.md](LICENSING.md).
