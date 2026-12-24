# Níveis de risco do freecorpsNFE

Use o maior nível que se aplica à PR como um todo. Os invariantes citados estão
em `AGENTS.md`, seção "O que o freecorpsNFE não pode perder".

## Alto

Marque a PR como risco alto se ela muda código executável em:

- **Acesso e escopo:** `platform/convex/lib/*Access.ts`, `platform/convex/access*.ts`,
  `platform/convex/keys.ts`, `platform/convex/auth*.ts`, as rotas REST
  (`platform/convex/http.ts`, `platform/convex/rest.ts`, `platform/convex/*Rest.ts`) e o
  proxy de autenticação do console (`apps/console/auth-proxy*`, Worker do console).
- **Emissão NFS-e e gates de produção:** `platform/convex/issuance*.ts`,
  `platform/convex/lib/issuance*.ts`, `packages/fiscal-nfse/src/`, e tudo que lê
  `FISCAL_ENV`, `FNFE_ISSUANCE_FISCAL`, `FNFE_CAPTURE_*`, `PRODUCT_ENV` ou o perfil da
  plataforma.
- **Captura e certificados:** `platform/convex/capture*.ts`,
  `platform/convex/nfseCapture*.ts`, `platform/convex/certificate*.ts`,
  `platform/convex/lib/siteCapture*.ts`, `platform/convex/lib/nfseCapture*.ts`.
- **Valores e identificadores fiscais:** `packages/fiscal-core/src/`,
  `packages/fiscal-nfe/src/` (parser, eventos, DANFE).
- **Retentativa e efeito único:** `platform/convex/operations*.ts`,
  `platform/convex/imports*.ts`, `platform/convex/webhook*.ts`, a outbox e os
  workers.
- **Guarda e histórico:** `platform/convex/retention*.ts`, `platform/convex/cold*.ts`,
  `platform/convex/lib/originalStore.ts`, `platform/convex/lib/retentionClasses.ts`,
  `platform/convex/schema.ts`.
- **Cobrança:** `platform/convex/billing*.ts`, `platform/convex/stripe*.ts`.
- **Publicação e CI:** `.github/workflows/`, `.github/CODEOWNERS`, `deploy/`,
  `scripts/deploy/` e todo caminho com dono em `.github/CODEOWNERS`.
- **Contrato público:** `packages/contracts/src/`, `packages/sdk/src/`.
- **Enfraquecer uma verificação:** pular ou afrouxar teste, trocar asserção exata
  por parcial, relaxar uma regra de `tooling/oxlint-plugin-freecorps/`, subir um
  teto de `budget.json`, acrescentar exceção em `knip.jsonc` ou na varredura pública
  (`scripts/public-copy/`), desligar job de CI.

## Médio

Marque pelo menos risco médio para mudança de comportamento fora das áreas acima:

- Telas do console (`apps/console/src/`) que não mudam acesso nem gates.
- Scripts de desenvolvimento e prova (`scripts/`, fora de `scripts/deploy/`), testes
  e helpers em `tests/`.
- Pacote `packages/convex-rate-limiter/`.
- Qualquer mudança cujo alcance ou compatibilidade não fica claro pelo diff.

## Baixo

Marque risco baixo só quando o comportamento em execução e a segurança não mudam:

- Documentação (`docs/`, `apps/docs/content/`), skills (`.agents/skills/`) e esta
  pasta `.gitar/`.
- Edição só de comentário, mesmo em arquivo de risco alto, sem mudar código, schema
  ou regra.
- Teste novo que mantém todas as asserções e exceções existentes.
