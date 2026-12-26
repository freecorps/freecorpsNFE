- O DANFE imprime quantidade, valor unitário e valor total do item numa linha só,
  mesmo com os maiores valores do leiaute (#1404). Antes, um preço como
  150,0000000000 saía partido em duas linhas e parecia dois valores.
- Número de fatura e de duplicata e espécie, marca e numeração de volume saem
  inteiros no DANFE, até os 60 caracteres do leiaute (#1404). Os rótulos dos totais
  do ICMS não encolhem mais abaixo do corpo mínimo, e a marca "SEM VALOR FISCAL"
  não desce mais sobre o rodapé quando os quadros ocupam quase toda a folha.
  `DANFE_GENERATOR_VERSION` passa a `"10"`, então os PDFs em cache são refeitos no
  próximo pedido.
