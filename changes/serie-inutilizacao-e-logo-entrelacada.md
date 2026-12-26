- A inutilização de uma faixa de NF-e recusa as séries 890 a 999 no campo da
  série, no painel e no servidor, com o mesmo limite do perfil: 0 a 889 (#1334).
  Antes, o pedido voltava com `NFE_VOIDING_NUMBER_UNKNOWN`, como se o número fosse
  o problema; agora o código é `NFE_VOIDING_INVALID`, com `field: "series"`. A API
  REST e o SDK não mudam: eles inutilizam o número de uma emissão, sem receber
  série.
