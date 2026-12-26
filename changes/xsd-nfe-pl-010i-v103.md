- A NF-e com vários códigos de identificação no mesmo produto (`cIdentProd`) ou
  com o total de IBS e CBS sem `vBCIBSCBS` passa na validação e sai no DANFE sem a
  marca "SEM VALOR FISCAL". O XSD fixado é o PL 010i v1.03 (#1417).
  `DANFE_GENERATOR_VERSION` passa a `"8"`, então os PDFs em cache são refeitos no
  próximo download; nas demais notas muda só o número da versão no rodapé.
