## Política de privacidade e retenção de dados do Freecorps Fiscal

Versão 1.4, publicada em 13 de dezembro de 2026 e vigente a partir de 12 de janeiro de 2027. Até 7 de janeiro de 2027 vale a versão 1.1, em 8 e 9 de janeiro de 2027, a versão 1.2, e em 10 e 11 de janeiro de 2027, a versão 1.3. Aplica-se ao serviço hospedado em https://nfe.freecorps.com.br e à API em https://api.nfe.freecorps.com.br.

## 1. Quem somos e qual é o nosso papel

O Freecorps Fiscal é operado por FREECORPS TECNOLOGIA DA INFORMACAO LTDA, CNPJ 63.113.119/0001-90 ("Freecorps"). Tratamos dados em dois papéis:

- Como operadora, em nome do cliente que contrata o serviço, a organização: documentos fiscais importados, recebidos pela captura fiscal ou emitidos a pedido do cliente, seus XML originais, eventos e itens, as declarações e os PDF das NFS-e emitidas, cadastros de empresas e certificados. O cliente é o controlador desses dados e decide sobre eles, nos termos da cláusula de operadora, parte dos termos de uso que o cliente aceita no painel. Os documentos fiscais contêm dados de terceiros, descritos na seção 2.
- Como controladora: contas de usuário, membros e convites das organizações, registros de acesso à aplicação, registros de uso, cobrança e idempotência, registros de atendimento a direitos, o histórico de liberação da emissão real de NFS-e e da captura fiscal, com a pessoa da organização que a ativou ou desativou e a versão e o hash dos termos aceitos, e as retiradas de emergência e as verificações feitas com o certificado do cliente, com os logins GitHub dos colaboradores da Freecorps que as dispararam e aprovaram.

## 2. Dados que tratamos

- Conta: nome, e-mail, senha protegida, sessões e dispositivos confiáveis. Para quem ativa a verificação em duas etapas, também o segredo do aplicativo autenticador e os códigos de recuperação, guardados cifrados.
- Organização: nome, endereço no painel, membros, papéis e convites.
- Empresas e projetos: CNPJ, dados cadastrais, chaves de API, das quais guardamos só o hash, destinos de webhook e conexões Stripe, com o segredo de assinatura cifrado.
- Certificados A1: o arquivo e a senha ficam cifrados no cofre; não aparecem em logs nem em telemetria.
- Documentos fiscais: XML original preservado, versões normalizadas, itens e eventos. Vêm da importação feita pelo cliente, da emissão de NFS-e que ele pede ou, para as empresas que ativaram a captura fiscal, da distribuição de NF-e da Receita, consultada com o certificado A1 da empresa. Das NFS-e emitidas guardamos também a declaração (DPS), assinada em Produção, o PDF (DANFSe) e os pedidos e eventos de cancelamento.
- Conexão Stripe: os avisos de pagamento que a conta Stripe do cliente envia, com os dados do cliente dele que viram o tomador da nota, como nome, CPF ou CNPJ, e-mail e endereço. Guardamos o aviso mesmo quando ele não vira nota, por faltar dado ou não se aplicar.
- Dados de terceiros nos documentos fiscais: as notas trazem o que o emitente declarou sobre as partes da operação, como emitente, destinatário ou tomador, transportador e pessoas autorizadas a obter o XML. Nas NFS-e emitidas aqui, quem declara os dados do tomador é o cliente, diretamente ou pela conta Stripe dele. Quando uma delas é pessoa física, a nota tem o CPF dela e, conforme o grupo, nome e endereço, e pode ter outros dados nas informações complementares. Guardamos o XML original inteiro; não filtramos nem mascaramos esses dados, porque o documento fiscal precisa ficar íntegro.
- Uso: contagens por unidade e período, planos e alterações de plano.
- Cobrança: pedidos e pagamentos dos planos. Pagamentos por cartão são processados pela Stripe; não recebemos o número do cartão.
- Registros de acesso: identificação do usuário ou da chave, endereço IP e data e hora de cada acesso autenticado ao painel e à API.
- Telemetria operacional: identificadores de requisição e operação, rota, estado e duração, sem corpo de requisição, XML ou credenciais.

## 3. Para que usamos e com que base legal

Usamos os dados para prestar o serviço contratado, que é importar, emitir, guardar, consultar, exportar e notificar sobre documentos fiscais, autenticar pessoas e chaves de API, medir uso e aplicar limites do plano, cobrar os planos pagos, investigar falhas e abusos, cumprir obrigações legais e regulatórias e atender pedidos dos titulares. Cada classe de dado tem um papel e uma base legal:

- Documentos fiscais e dados de terceiros neles. Papel: operadora. Base legal: a do cliente controlador; para guardar as notas, o cumprimento da obrigação fiscal do contribuinte (LGPD, art. 7º, II), enquanto a organização está ativa. Depois do encerramento, a Freecorps não guarda esses documentos: a guarda que a lei exige é obrigação do emitente e do destinatário, como dizem os termos de uso.
- Cadastro de empresas, certificados, configurações dos projetos e avisos da conexão Stripe. Papel: operadora. Base legal: a do cliente controlador; para a Freecorps, a execução do contrato com ele (art. 7º, V).
- Conta, sessões, membros e convites. Papel: controladora. Base legal: execução do contrato (art. 7º, V).
- Registros de acesso. Papel: controladora. Base legal: obrigação legal (art. 7º, II), pelo Marco Civil da Internet, art. 15.
- Uso, cobrança, planos e idempotência. Papel: controladora. Base legal: execução do contrato (art. 7º, V) e obrigação legal da Freecorps (art. 7º, II) para a guarda, conforme o Código Tributário Nacional, art. 173, e o Código Civil, art. 1.194.
- Históricos da liberação da emissão real de NFS-e e da captura fiscal, e das verificações da emissão. Papel: controladora. Base legal: exercício regular de direitos (art. 7º, VI), com legítimo interesse (art. 7º, IX) durante a vigência.
- Telemetria operacional, auditoria HTTP e notificações. Papel: controladora. Base legal: legítimo interesse (art. 7º, IX), para segurança, diagnóstico e suporte.
- Atendimento a direitos. Papel: controladora. Base legal: obrigação legal (art. 7º, II) e comprovação do atendimento (art. 16, I e II).
- Consulta e cache de CNPJ. Papel: controladora. Base legal: legítimo interesse (art. 7º, IX), conforme avaliação própria da Freecorps.

## 4. Com quem compartilhamos

Usamos provedores de infraestrutura que tratam dados em nosso nome, todos com sede nos Estados Unidos:

- Convex: banco de dados, arquivos e funções do serviço. Os dados ficam nos Estados Unidos, na AWS, região us-east-1.
- Cloudflare: painel, API e Workers; recebimento e envio de e-mail; cópia externa cifrada do backup. As requisições passam pela rede global da Cloudflare, no ponto mais próximo de quem acessa; a cópia de backup fica no leste da América do Norte.
- GitHub: código e execução dos jobs de integração contínua, publicação e backup, incluindo o processamento transitório da cópia antes de cifrá-la. Os jobs rodam em máquinas da Microsoft Azure contratadas pelo GitHub, fora do Brasil.
- Stripe: processamento dos pagamentos por cartão dos planos pagos, quando contratados.

Por instrução do cliente, a emissão e o cancelamento de NFS-e em Produção enviam os dados da nota, inclusive os do tomador, à Sefin Nacional, e a captura fiscal consulta a Receita Federal. O fisco recebe esses dados como autoridade fiscal, não como prestador da Freecorps.

Mensagens de privacidade passam por uma fila privada e ficam no banco do serviço para atendimento pelos responsáveis autorizados. Não vendemos dados. Dados de um cliente não são entregues a outro cliente nem a terceiros sem decisão do controlador ou obrigação legal.

## 5. Por quanto tempo guardamos

Enquanto a organização está ativa, no plano Gratuito ou num plano pago em dia:

- Documentos fiscais, XML originais, operações e sua auditoria, inclusive as NFS-e emitidas, com a declaração, o PDF e os eventos: o XML e o PDF de cada documento fiscal por 5 anos, contados da emissão, enquanto a organização estiver ativa.
- Uso, planos e registros de cobrança e idempotência: enquanto a organização existir.
- Conexões Stripe e os avisos de pagamento recebidos por elas: enquanto a organização existir.
- Registros de acesso, com usuário ou chave, IP, data e hora: 6 meses, pelo Marco Civil da Internet, art. 15.
- Rastros HTTP de diagnóstico: 30 dias.
- Projeção de auditoria operacional: 365 dias.
- Notificações no painel: 30 dias.
- Recibos de consultas de empresas pela API: 31 dias; depois, só os totais.
- Cache de consulta cadastral de CNPJ: até 30 dias.
- Cópias de backup: 14 dias na cópia externa cifrada; os backups do provedor do banco seguem a retenção dele.

Os logs ficam na retenção de cada provedor, sem exportação para outro destino:

- GitHub, integração contínua e publicação: logs e artefatos dos jobs por até 30 dias. Os logs gravados antes de 19/10/2026 seguem o prazo anterior, de 90 dias, e saem até 17/01/2027.
- Cloudflare: registros das requisições HTTP e histórico de recebimento de e-mail por 30 dias; histórico de envio de e-mail consultável por até 30 dias; logs do Worker que recebe as mensagens de privacidade, sem o conteúdo delas, por 3 dias.
- Convex: só o histórico curto de logs das funções no painel de administração do Convex, sem prazo fixado pela Convex.
- Blacksmith, que executou os jobs até 9 de novembro de 2026: as máquinas de cada job foram descartadas ao fim dele; os logs desses jobs ficam no painel da Blacksmith enquanto a Freecorps for cliente e são apagados em até 30 dias depois do fim do contrato, conforme a política da Blacksmith.

Os backups nativos do Convex, quando feitos, seguem a retenção do provedor: sete dias para os manuais e diários e 14 para os semanais, conforme a documentação da Convex consultada em 05/10/2026.

Prazo para exportar antes da exclusão, conforme o caminho do encerramento, descrito na seção 6:

- Encerramento pelo Proprietário, ou pela Freecorps sem motivo, por violação ou por inatividade de organização só com Sandbox: 30 dias depois do encerramento.
- Falta de pagamento: até o 70º dia depois do vencimento do período pago, antes do encerramento.
- Plano Gratuito sem atividade por 12 meses: 60 dias depois do aviso, antes do encerramento.

Depois do encerramento e do prazo para exportar:

- Cadastro, membros, convites, empresas, certificados, projetos, chaves, exportações e os documentos fiscais, com os XML originais, eventos, protocolos, recibos e a auditoria original das operações fiscais: exclusão em até 7 dias.
- Registros comerciais, de cobrança e idempotência, e os aceites dos termos de uso: até 31 de dezembro do quinto ano seguinte ao do encerramento, por obrigação da própria Freecorps.
- Históricos de liberação da emissão NFS-e e da captura fiscal: o mesmo prazo, para defesa da Freecorps.
- Registro do encerramento e das retenções legais, só com identificadores e datas: um ano depois desse prazo, para defesa da Freecorps.
- Registros de acesso: 6 meses desde cada acesso.
- Registros de atendimento a direitos: 5 anos desde o encerramento do pedido.

Esses prazos valem para toda organização, tenha usado a Produção ou só o Sandbox. Uma retenção legal ativa adia a exclusão até a liberação.

Os documentos recebidos pela captura fiscal seguem a mesma guarda dos importados. Desativar a captura não apaga nada: o que já foi recebido continua disponível para consulta e exportação enquanto a organização estiver ativa.

Fiscalização, processo ou pedido formal de autoridade pode exigir a conservação além desses prazos; nesse caso registramos a referência, o responsável e a data de revisão. Prazos de exclusão indicam quando o dado deixa de ser guardado no banco em uso; cópias de backup saem quando a cópia expira, e uma restauração reaplica as exclusões antes de reabrir o acesso.

## 6. Encerramento e sua conta

O Proprietário da organização pode encerrá-la no painel. O encerramento bloqueia novas operações e desativa os projetos, os webhooks e as conexões Stripe e revoga as chaves de API na hora. Durante 30 dias, Proprietários e Administradores podem exportar os dados da organização. Depois, em até 7 dias, os dados da organização são excluídos, inclusive os documentos fiscais; ficam só os registros que a Freecorps guarda por obrigação ou defesa própria, com os prazos da seção 5. A Freecorps também encerra a organização no 70º dia depois do vencimento de um plano pago não pago e no fim do aviso de inatividade do plano Gratuito; nesses casos, o prazo para exportar já correu antes do encerramento, e a exclusão começa nele. Exportar os documentos fiscais e guardá-los pelo prazo da lei é obrigação do cliente.

Contas de usuário são independentes das organizações e não saem com o encerramento. Você corrige o nome ou o e-mail e exclui a sua conta no painel, em Minha conta; a troca de e-mail exige um código enviado ao novo endereço. A exclusão exige que você tenha saído de todas as organizações. Seu nome e e-mail saem do histórico de membro e dos convites, que ficam com cada organização com papel, datas, estado e o identificador técnico da conta; a auditoria da organização guarda esse mesmo identificador. Registros de acesso e cópias de backup seguem os prazos da seção 5.

## 7. Seus direitos

Você pode pedir confirmação de tratamento, acesso, correção, anonimização, bloqueio ou eliminação, portabilidade, informação sobre compartilhamento e os demais direitos do art. 18 da LGPD pelo canal privacidade@nfe.freecorps.com.br. Encarregado: Wolf Stievano. Respondemos à confirmação de existência e ao acesso de imediato, de forma simplificada, ou por declaração completa em até 15 dias. Pedidos sobre dados que tratamos como operadora são encaminhados ao cliente controlador, e executamos a decisão dele. Alguns dados precisam ser conservados por obrigação legal mesmo após o pedido; nesse caso informamos o motivo e o prazo.

Se você aparece numa nota fiscal guardada aqui, por exemplo como destinatário pessoa física de uma NF-e ou tomador de uma NFS-e, o controlador é o cliente que importou, emitiu ou recebeu a nota. Encaminhamos o seu pedido a ele e executamos o que ele decidir. A nota é um documento fiscal autorizado pelo fisco: não alteramos o seu conteúdo, e uma correção só pode vir de quem a emitiu, pelos meios do fisco. Enquanto a organização do cliente estiver ativa, a nota só é apagada por decisão dele; ela sai com os demais documentos fiscais na exclusão que segue o encerramento da organização, descrita na seção 5.

## 8. Segurança

Autorização conferida no servidor para cada organização, projeto, empresa e ambiente; verificação em duas etapas opcional para cada conta; chaves de API guardadas só como hash; certificados e senhas cifrados no cofre; registros de log sem corpo de requisição, XML ou credenciais. Nenhuma medida elimina todo risco; incidentes relevantes serão comunicados conforme a lei. As medidas detalhadas estão no anexo técnico da cláusula de operadora, nos termos de uso.

## 9. Alterações

Mudanças nesta política recebem nova versão e data de vigência, publicadas nesta página com o histórico das versões anteriores. Uma mudança que altere o que tratamos, para que, com quem ou por quanto tempo é avisada por e-mail aos Proprietários e Administradores das organizações e no painel com pelo menos 30 dias de antecedência. Uma mudança exigida por lei ou por segurança pode valer antes, com aviso. Correções que não mudam o tratamento ficam só no histórico.
