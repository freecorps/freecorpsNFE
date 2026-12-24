# @freecorps/fiscal-core

Conceitos compartilhados por consumidores existentes: CNPJ (contratos e NF-e),
CPF (NF-e, emissão NFS-e e console), conferência de XML antes do parser,
decimais exatos, resultados de verificações e versões de processamento. Não contém
modelo universal de documento fiscal, acesso a ambiente, rede ou SDK do SaaS.

`ExactDecimal` usa `{ coefficient: string, scale: number, declared: string }`.
`declared` preserva a escrita recebida, inclusive zeros; `coefficient` permite
JSON sem perder inteiros grandes. Cálculos usam `bigint` internamente. Limites:
40 dígitos inteiros e 20 fracionários. `add` preserva a maior escala e recusa
resultado fora desses limites. `multiply` devolve o produto exato, com a soma
das escalas, sem arredondar; recusa escala acima de 20 (`DECIMAL_SCALE`) e
resultado fora dos limites. `quantize` exige escolha explícita entre `reject`,
`truncate`, `half-up` e `half-even`; o modo `reject` recusa perda de precisão.
Escalas fiscais pertencem ao pacote do modelo, não a este núcleo.

`formatDecimal`, `formatRate`, `formatIsoDate`, `formatIsoDateTime` e
`splitIsoDateTime` exibem texto fiscal em pt-BR para DANFE, DANFSe e console,
sem `number` nem `Date`: `"1234.5"` vira `"1.234,50"` (milhar com ponto, todas
as casas declaradas, ao menos `minScale`, padrão 2) e
`"2026-10-08T12:00:00-03:00"` vira `"08/10/2026 12:00:00"`, sem aplicar fuso.
`formatRate` exibe alíquota com `%`, sem zeros à direita além de duas casas:
`"2.5000"` vira `"2,50%"` e `"2.0125"` vira `"2,0125%"`. Nada é arredondado;
texto que não é decimal nem data de calendário volta como veio (a data, sem os
espaços das pontas). Nas funções `format*`, o valor ausente vira `absent` (padrão vazio);
`splitIsoDateTime` devolve data e hora vazias.

`scanMarkup` conta profundidade e elementos de um XML e acusa DTD antes de o
parser tocar o texto. É a mesma conferência nos leitores de NF-e e de NFS-e, e
cada um passa os próprios limites.

`validateAccessKey` aceita só chave de acesso de NF-e modelo 55: uma chave
válida de outro modelo, como a NFC-e 65, é recusada com o motivo `model`
(`NFE_MODEL_MISMATCH`). É regra de projeto, não lacuna: a plataforma importa
só NF-e 55, e aceitar outro modelo exige decisão e pacote próprios.

Instalação: `npm install @freecorps/fiscal-core`. Licença em [LICENSING.md](LICENSING.md).
