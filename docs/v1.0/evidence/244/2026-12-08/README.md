# Sefin restrita: consulta da DPS existente e classificação da exportação

Janela de produção restrita de 08/12/2026 no perfil hospedado
`prod:elated-possum-295` (`PRODUCT_ENV=sandbox`, `FISCAL_ENV=disabled`),
pelo roteiro da fase 3 de
[emissao-nfse.md](../../../../operacao/emissao-nfse.md#fase-3-produção-restrita).
Ela fecha a [#244](https://github.com/freecorps/freecorpsNFE/issues/244) com
o que podia ser provado sem emitir. Os itens 1 e 2 da issue, tomador com NIF e
404 de DPS ausente, estão no
[registro de 16/11/2026](../2026-11-16/README.md). Nada foi emitido nem
cancelado, e nenhum dado de produção fiscal foi tocado: só leituras `GET` na
produção restrita (`tpAmb` 2).

| Campo                | Valor                                                                               |
| -------------------- | ----------------------------------------------------------------------------------- |
| Operador             | Agente de código, com a autorização do mantenedor na sessão                         |
| Variáveis no passo 1 | `installation`, `sandbox`, `disabled`, `off`, NFS-e ausentes, keyring presente      |
| SHA na janela        | `aa908b8c5b79e2ad95b7b86e9a9c32462931d0d6` (#350, `/health` e `build.json`)         |
| Janela aberta        | 2026-12-08T14:07:51Z (`FNFE_NFSE_RESTRICTED_COMPANIES` primeiro, transporte depois) |
| Janela fechada       | 2026-12-08T14:08:07Z (as duas variáveis removidas e conferidas ausentes)            |
| Empresa              | Freecorps, A1 versão 1 do cofre                                                     |

## Consulta da DPS existente, a da reconciliação

A reconciliação depois de um resultado incerto consulta a DPS pelo Id
(`GET /SefinNacional/dps/{Id}`). Até aqui, essa consulta só tinha visto o 404
de DPS ausente. Depois da E2400 de 07/12/2026, o Id passou a ir com 42
dígitos, sem o prefixo `DPS`, mas a consulta nunca tinha recebido o 200 de
uma DPS que existe. A #350 abriu `issuanceProbe.verifyIssued` à produção
restrita. A verificação consulta a DPS e baixa a NFS-e pela chave gravada, só
com `GET`, e foi rodada sobre as três notas da Freecorps já canceladas na
série 2:

| Nota      | DPS pelo Id                   | NFS-e pela chave       | `single` |
| --------- | ----------------------------- | ---------------------- | -------- |
| nº 100001 | `found`, 200, a chave gravada | `found`, 200, mesmo Id | `true`   |
| nº 100002 | `found`, 200, a chave gravada | `found`, 200, mesmo Id | `true`   |
| nº 100003 | `found`, 200, a chave gravada | `found`, 200, mesmo Id | `true`   |

`nacional.consultByDps`, o mesmo código da reconciliação, leu da Sefin
restrita a chave de cada DPS, e ela é a que a emissão gravou. A NFS-e de cada
chave traz o `infDPS` com o mesmo Id. O desfecho que a reconciliação daria a
essas DPS é `authorized` com a chave certa.

O **timeout real continua sem prova**: induzi-lo no deployment hospedado pede
publicar código com outro prazo ou derrubar a rede. O que muda é que as duas
pontas da reconciliação, a DPS ausente (16/11) e a DPS existente (08/12), já
têm resposta real da Sefin restrita.

## Classificação IBS/CBS da exportação

O item 3 pedia uma DPS com o grupo `IBSCBS` autorizada e cancelada, desde
que houvesse a classificação oficial de `cIndOp`, CST e `cClassTrib` da
exportação imune do 01.05. A consulta à Prefeitura e à contadora da #6 não
tem resposta registrada. Em 08/12/2026, as fontes oficiais disponíveis foram
conferidas:

- **Anexo VIII v1.02.00 (26/10/2026)**, a
  [tabela de correlação](https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/rtc)
  do Portal NFS-e. O 01.05 e a NBS 1.1103.22.00 continuam só com `cIndOp`
  100501 e `cClassTrib` 000001. Nenhuma linha da tabela usa um `cClassTrib`
  410xxx. A aba de operações com adquirente no exterior manda para 100102,
  100302 ou 100502, e o Anexo VII v1.03.00 (NT 009) define o 100502 para
  destinatário no País, como antes.
- **Anexo VI v1.04.02 (NT 009)**. A regra E0239 exige tomador com CNPJ ou CPF
  e endereço nacional quando o CST tributa e o `cIndOp` localiza a operação no
  endereço do tomador. É a explicação mais provável do E0187 da IMA com o 100501.
- **Calculadora da RFB** (`piloto-cbs.tributos.gov.br`, banco V0074 de
  26/11/2026), que a Sefin consulta. Fato gerador em 04/01/2027
  (`calculadora-rfb-2026-12-08.json`):
  - para a NBS 111032200, o único `cIndOp` é o 100501, com adquirente no País
    (`adquirenteExterior` falso), e a única classificação é CST 000 com
    `cClassTrib` 000001;
  - o `cClassTrib` 410004 ("Exportações de bens e serviços") e o 410027
    ("Exportação de serviço ou de bem imaterial") existem, os dois com CST
    410, valem para NFS-e e não exigem os valores do grupo;
  - a validação de `cIndOp`, com `cTribNac` 010501, recusou todas as
    combinações com essa NBS: 100501, 100502, 100301 e 100302 com 410004,
    410027 e 000001. Ela recusou também o par 100501 com 000001, que a própria
    correlação dá, então não decide nada sozinha. O WAF da calculadora passou
    a bloquear as chamadas antes de repetir a validação sem `cTribNac`.
    A conclusão se apoia nas duas consultas de correlação acima.

Não há classificação oficial que a DPS de exportação da Freecorps possa
levar. Mandar à Sefin uma combinação recusada pela própria calculadora
contrariaria a fonte que ela usa, e a plataforma não muda a DPS sem resposta
oficial. Nenhuma DPS com o grupo foi enviada. A recusa da exportação com o
grupo obrigatório (`ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`) fica como **limite
com data**: para o Simples, a partir das competências de 01/01/2027. Ela cai
quando a Prefeitura ou a contadora responderem, ou quando a calculadora
correlacionar a NBS a um `cIndOp` de adquirente no exterior.

Para a nota doméstica do Simples em 2027, as consultas de correlação dão a
classificação do perfil (100501, CST 000, `cClassTrib` 000001), mas a
validação recusou esse par com `cTribNac` 010501. A conferência fica
inconclusiva até uma DPS com o grupo ir à Sefin.

## Arquivos

- `verify-issued-sefin-2026-12-08.json`: as três verificações, com o
  desfecho de cada leitura e só o sufixo da chave de acesso.
- `certificate-audit-sefin-2026-12-08.json`: as ações do A1 na janela. Cada
  verificação gravou um `nfse-probe` com `authorized` e outro com `success`,
  com o operador genérico. O histórico do probe guarda o login e o build
  `aa908b8`.
- `calculadora-rfb-2026-12-08.json`: as respostas públicas da calculadora da
  RFB, resumidas.

Não estão aqui: ids de organização, empresa, emissão ou certificado do
deployment, a chave de acesso completa, o XML, a chave de deploy e o
keyring.
