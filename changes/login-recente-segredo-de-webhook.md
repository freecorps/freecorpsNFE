- Rotacionar o segredo de um destino de webhook pelo painel pede a senha quando
  o login não é recente, como já acontecia ao cadastrar o destino ou trocar o
  endereço dele. Pela API, a rotação não muda (#1149).
- Encerrar a organização e excluir a conta também pedem a senha quando o login
  não é recente (#1149).
- Depois da confirmação de senha, a página continua aberta e mostra a chave de
  API ou o segredo de webhook gerado. Antes, ela podia recomeçar sem mostrá-lo
  (#1149).
