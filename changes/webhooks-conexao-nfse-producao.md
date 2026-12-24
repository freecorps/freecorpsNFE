- Quem liberou só a captura de NFS-e em Produção agora consegue assinar e
  receber os webhooks `connection.*`: o destino era recusado com `NOT_FOUND`,
  e o que já existia não recebia nada. Cada entrega segue a liberação da
  captura que gerou o evento (#1130).
