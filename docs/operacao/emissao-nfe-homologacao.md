# Emissão NF-e 55: homologação da SEFAZ

Roteiro do operador para levar uma empresa do simulador à homologação da
SEFAZ (`tpAmb` 2, sem validade fiscal) no deployment hospedado e voltar. O
comportamento está em [NFE-ISSUANCE.md](../plataforma/NFE-ISSUANCE.md#homologação-da-sefaz);
a decisão, na [ADR 0016, §7](../adr/0016-primeira-emissao-nfe-55.md#7-ambientes-e-gates).

O perfil hospedado é `prod:elated-possum-295` (`APP_ENV=installation`,
`PRODUCT_ENV=sandbox`, `FISCAL_ENV=disabled`, `FNFE_CRONS=off`); o tipo `prod`
do Convex não o torna produção fiscal. Incluir uma empresa na lista é mudança
de configuração que o mantenedor autoriza, empresa por empresa. Nada aqui toca
`FISCAL_ENV`, `FNFE_ISSUANCE_FISCAL`, a liberação da emissão ou da captura nem
os workflows fiscais.

Comandos em Git Bash, a partir de `platform/`, com a chave de deploy só na
sessão do operador, como em [emissao-nfse.md](emissao-nfse.md#1-conferir-o-alvo-e-a-versão).
Confira o alvo antes de cada escrita.

## 1. Pré-condições

- O `/health` serve um SHA que contém a #594 (e a #595, para cancelar e inutilizar).
- Empresa declarada da UF com autorizador na tabela (hoje só SP), com A1 ativo
  do próprio CNPJ no cofre, perfil NF-e completo (inscrição estadual ativa) e
  credenciada como emissora de NF-e na homologação da SEFAZ da UF. Sem o
  credenciamento, o fisco rejeita a nota, e o número fica consumido.
- Um projeto da organização com a concessão `nfe:issue` da empresa em sandbox
  e uma chave com o mesmo escopo, para o `POST /v1/nfe-issuances`.

```sh
for name in APP_ENV PRODUCT_ENV FISCAL_ENV FNFE_ISSUANCE_FISCAL FNFE_NFE_SANDBOX_TRANSPORT FNFE_NFE_HOMOLOGATION_COMPANIES; do
  printf '%s=%s\n' "$name" "$(bunx convex env get "$name")"
done
bunx convex run operatorSummary:companyFiscal '{"companyId":"<companyId>"}'
```

Esperado: `installation`, `sandbox`, `disabled`, `FNFE_ISSUANCE_FISCAL`
ausente ou diferente de `enabled`, as duas da NF-e ausentes, e o certificado
`active` com `cnpjMatchesCompany: true`.

## 2. Abrir só para a empresa

```sh
bunx convex env set FNFE_NFE_HOMOLOGATION_COMPANIES '<companyId>'
bunx convex env set FNFE_NFE_SANDBOX_TRANSPORT sefaz-homologacao
```

A lista primeiro: com a variável de transporte sozinha, nenhuma empresa sai do
simulador. Emissões aceitas antes continuam no transporte em que foram
aceitas.

## 3. Emitir a nota de teste

Pedido com valores mínimos, destinatário da mesma UF e nenhum dado de cliente;
o nome do destinatário sai trocado pelo literal de homologação. A resposta do
aceite traz `transport: "sefaz-homologacao"`; acompanhe pelo `GET` até
`authorized`, `rejected` ou `denied`. Rejeição em homologação não tem efeito
fiscal: corrija e peça de novo, com outro número.

## 4. Cancelar e inutilizar

Com a nota autorizada, peça o cancelamento pelo
`POST /v1/nfe-issuances/{issuanceId}/cancellation` (chave com `nfe:cancel`) ou
pelo detalhe da emissão no painel, dentro de 24 horas da autorização. Para a
inutilização, use uma emissão rejeitada da mesma empresa, menos a rejeitada
com 539, cujo número é de outra NF-e: `.../voiding` ou o painel. Os dois saem
pela homologação com o A1 fixado no pedido; acompanhe pelo `GET` até
`cancelled` ou `voided`. Uma operação pausada com o número ou a nota retidos
não se resolve com outro pedido: retome-a no painel, com a empresa ainda na
lista.

## 5. Guardar a evidência

O `nfeProc` autorizado, o `procEventoNFe` do cancelamento e o `ProcInutNFe`
(com CNPJ, IE e chave) são evidência restrita
([EVIDENCE-STORAGE.md](../v1.0/EVIDENCE-STORAGE.md#evidência-restrita)): baixe
cada um para fora do repositório, cifre com `age` para os custodiantes e
registre no recibo público só `cStat`, `tpAmb`, data, sufixos e os SHA-256 do
original e do arquivo cifrado.

## 6. Fechar

```sh
bunx convex env remove FNFE_NFE_SANDBOX_TRANSPORT
bunx convex env remove FNFE_NFE_HOMOLOGATION_COMPANIES
bunx convex env get FNFE_NFE_SANDBOX_TRANSPORT   # ausente
```

Sem a lista, nada sai: nem envio, nem consulta, nem cancelamento ou
inutilização, que também passam a ser recusados no pedido. Uma emissão ou um
evento que nunca foi enviado é rejeitado; um já enviado fica incerto e pausa
depois das tentativas. Para resolvê-la, ponha a empresa de novo na lista e retome a
operação no painel: a retomada consulta antes de qualquer reenvio.
