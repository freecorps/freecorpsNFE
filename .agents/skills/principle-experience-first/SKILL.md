---
name: principle-experience-first
description: "Decidir trade-offs de produto, UX e escopo a favor da experiência de quem usa, mesmo quando outra solução é mais fácil de implementar. Use ao cortar escopo, escolher entre duas interfaces ou decidir quanto acabamento uma entrega precisa."
---

# Experiência primeiro

Quando a conveniência de implementar conflita com a experiência de quem usa,
escolha a experiência. Origem e adaptações estão em
[EXTERNAS.md](../EXTERNAS.md#sincronização-de-skills-em-08122026).

- **Cada recurso se justifica.** Controle, opção ou tela nova precisa de um
  uso concreto. Na dúvida, fica de fora.
- **Menos, mais bem-feito.** Três recursos polidos valem mais que dez crus.
  Corte escopo antes de cortar acabamento.
- **Protótipo antes de produção.** Decidir interface num protótipo descartável
  custa menos que no console. Veja [prototype](../prototype/SKILL.md) e, para
  interação sem precedente,
  [principle-exhaust-the-design-space](../principle-exhaust-the-design-space/SKILL.md).
- **Detalhe conta.** Transição, alinhamento, espaçamento, feedback, estado de
  erro, vazio e carregando fazem parte da entrega. O padrão visual está em
  [DESIGN.md](../../../DESIGN.md); a conferência rodando, em
  [ui-review](../ui-review/SKILL.md).
- **O fluxo central primeiro.** No freecorpsNFE, o fluxo central é importar,
  consultar e entregar documentos fiscais. Recurso que não serve a esse fluxo
  não pode atrapalhá-lo.

Quem usa é quem consome o trabalho. Na interface, é a pessoa no console. Na
API REST e no SDK, é quem integra. Na skill ou no script, é o agente ou o dev
que roda. Quem mantém o código depois também conta. Pese a experiência de
cada um da mesma forma e explique o impacto do ponto de vista dele.

Experiência não passa por cima das garantias do [AGENTS.md](../../../AGENTS.md).
A interface mostra o que aconteceu, sem sugerir sucesso antes de a operação ou
o fisco responderem. Atalho que esconda erro ou estado não é experiência boa.
