- Conexão Stripe: a nota rejeitada por dado do tomador se corrige no próprio
  evento (#1352). "Corrigir dados" abre com o que foi enviado e faz um novo
  pedido, com outro número de DPS; as DPS rejeitadas continuam na linha, e o
  reembolso acha a nota que valeu. Com a conexão desativada, sem acesso ou à
  espera de confirmação, ou a emissão real não liberada, completar, corrigir e
  tentar de novo são recusados antes de mudar a cobrança, com o que fazer.
