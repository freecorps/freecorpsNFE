- Depois da troca do segredo de uma conexão Stripe, um evento assinado com o
  segredo anterior não emite nem cancela nota: fica em Eventos recebidos à
  espera de uma pessoa. Se duas pessoas trocam o segredo ao mesmo tempo, a
  segunda recebe um aviso em vez de desfazer a troca da primeira (#1046).
- Certificado A1 vazio ou acima do tamanho é recusado sem criar uma versão no
  histórico (#1049).
