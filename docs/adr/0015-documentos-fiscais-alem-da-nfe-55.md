# Documentos fiscais além da NF-e 55

Data: 09/12/2026 · Status: **Aceita** pelo dono do projeto em 09/12/2026, na
[#482](https://github.com/freecorps/freecorpsNFE/issues/482), com as
recomendações do levantamento publicado na issue.

Esta ADR fixa a ordem em que a plataforma passa a receber e a emitir
documentos fiscais eletrônicos além da NF-e 55 e da NFS-e. Ela não habilita
nenhum documento novo: cada entrega tem issue, contrato e prova próprios.

## Situação em 10/12/2026

> A definição da emissão de NF-e 55 citada no §2 saiu na
> [ADR 0016](0016-primeira-emissao-nfe-55.md). A ordem desta ADR não muda: a
> emissão de NFC-e continua depois da entrega da NF-e 55, com ADR própria.

## Contexto

A plataforma recebe NF-e modelo 55 (importação e captura) e emite NFS-e
nacional. Qualquer outro modelo é recusado na importação com
`XML_MODEL_UNSUPPORTED` ([IMPORTS.md](../plataforma/IMPORTS.md)), e a captura
não busca NFC-e, NFS-e nem CT-e ([CAPTURE.md](../plataforma/CAPTURE.md)).

O [Ato Conjunto RFB/CGIBS nº 4/2026](https://www.cgibs.gov.br/upload/arquivos/202607/31091735-20260730-16h30-ato-conjunto-rfb-cgibs-na-c2-ba-4-260731-090909.pdf),
art. 1º, fixa o início da obrigatoriedade de emissão dos documentos com IBS e
CBS por fato gerador:

| Documento                                                                               | Início                                                      | Dispositivo                             |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------- |
| NF-e 55, NFC-e 65, CT-e 57, CT-e OS 67, MDF-e 58, GTV-e 64, NF3e 66, DC-e 99, NFS-e Via | 03/08/2026                                                  | I, II, IV, V, VII, VIII, IX, XII e XIII |
| BP-e 63                                                                                 | 03/08/2026; 01/12/2026 no semiurbano, metropolitano e aéreo | VI                                      |
| NFCom 62                                                                                | 01/10/2026                                                  | X                                       |
| NFS-e                                                                                   | 01/10/2026 ou 01/12/2026, conforme a alínea                 | III                                     |
| NFGas 76, NFAg 75, NF-e ABI 77                                                          | 01/12/2026                                                  | XI, XVI e XVIII                         |
| NF-e 55 de não contribuinte do ICMS                                                     | 01/12/2026                                                  | § 4º                                    |
| NF-e 55 monofásica e na importação                                                      | 01/01/2027                                                  | §§ 2º e 3º                              |
| Simples Nacional, todos os documentos                                                   | 01/01/2027                                                  | § 1º                                    |

Com o IBS e a CBS, as aquisições em geral dão crédito, inclusive frete,
energia e telecomunicação. Guardar só a NF-e 55 deixa de fora documentos que
a empresa compradora passa a usar na apuração.

Receber e emitir têm públicos e riscos diferentes. Receber serve a qualquer
empresa compradora e não fala com o fisco quando é importação. Emitir só
interessa a quem vende aquele tipo de operação e exige credenciamento,
numeração, contingência e evidência do fisco.

## Decisão

### 1. Recepção, nesta ordem

1. **NFC-e 65, só por importação**
   ([#540](https://github.com/freecorps/freecorpsNFE/issues/540)). Mesmo
   leiaute 4.00 e mesma NT 2025.002 da NF-e, então o parser e os campos de
   IBS/CBS já lidos servem quase sem mudança. A captura não entra: a
   distribuição DF-e que a captura usa trata de NF-e 55.
2. **CT-e 57 e CT-e OS 67, por importação**
   ([#541](https://github.com/freecorps/freecorpsNFE/issues/541)), **e depois
   por captura do tomador**
   ([#542](https://github.com/freecorps/freecorpsNFE/issues/542)). O frete é
   o crédito novo mais comum entre os documentos que a plataforma não guarda.
3. **NF3e 66 e NFCom 62**, contas recorrentes de quase toda empresa, depois
   do CT-e e sem issue aberta ainda.
4. **NFAg 75 e NFGas 76**, depois que os leiautes estabilizarem.

MDF-e, GTV-e, BP-e e DC-e ficam fora: em regra não são aquisição da empresa
administrada.

### 2. Emissão: nenhum modelo novo nesta rodada

- A emissão de NF-e 55 segue em definição na
  [#11](https://github.com/freecorps/freecorpsNFE/issues/11).
- A emissão de NFC-e só depois da #11, com uma ADR nova que substitua a
  [ADR 0002](0002-motor-nfce-sp.md) e trate CSC no cofre, QR code, DANFE
  NFC-e, contingência off-line e credenciamento por UF.
- CT-e só com demanda declarada de transportadora.
- NF3e, NFCom, NFAg, NFGas e os demais ficam fora, salvo demanda.

### 3. Contrato

Cada modelo novo entra como valor novo do enum público de modelo
(`packages/contracts/src/external.ts`), como mudança aditiva no contrato, no
SDK e no changelog, com aviso para integradores que tratam `model` de forma
exaustiva. Documento com o mesmo leiaute reaproveita o `payload.kind` e o
formato existentes: a NFC-e é `model: "65"` com o payload da NF-e 55.
Documento com leiaute próprio, como o CT-e, ganha `payload.kind` próprio.

A identidade lógica continua organização + empresa + ambiente + modelo +
chave, então um modelo novo não colide com outro na deduplicação.

### 4. Documento auxiliar

DANFE NFC-e e DACTE ficam fora dos primeiros recortes. O documento importado
traz XML e JSON, e `DANFE_MODEL_UNSUPPORTED` continua valendo para o modelo 65.

### 5. Gates de ambiente

Importação não fala com o fisco e não ganha gate fiscal novo. Cada captura
nova tem liberação própria por empresa e não herda a liberação da captura de
NF-e ([CAPTURE.md](../plataforma/CAPTURE.md)) nem a chave
`FNFE_ISSUANCE_FISCAL` da emissão NFS-e
([ADR 0013](0013-emissao-fiscal-no-site.md)).

## Consequências

- Integradores passam a receber valores novos de `model` à medida que cada
  entrega sai. O changelog do contrato avisa antes de cada uma.
- Cada entrega confere no portal oficial a versão vigente de MOC, NT e XSD
  antes de começar; esta ADR não fixa versões.
- A suspensão da rejeição por ausência de IBS/CBS citada na #482 não foi
  conferida no texto do Ato Técnico Conjunto CGIBS/RFB nº 1/2026. Ela não
  muda a ordem desta decisão, só o tratamento de notas sem o grupo, que cada
  parser já preserva como vierem.
- Uma ordem diferente, ou a emissão de um modelo novo, exige revisar esta ADR.
