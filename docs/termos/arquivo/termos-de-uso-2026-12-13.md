## Termos de uso do Freecorps Fiscal

Versão 1.8, publicada em 13 de dezembro de 2026. Para uma organização criada a partir dessa data, vale desde o aceite no painel. Para uma organização que já existia, vale desde o aceite ou a partir de 12 de janeiro de 2027, o que vier antes.

Estes termos se aplicam ao painel em https://nfe.freecorps.com.br e à API em https://api.nfe.freecorps.com.br, operados por FREECORPS TECNOLOGIA DA INFORMACAO LTDA, CNPJ 63.113.119/0001-90 ("Freecorps"). O uso do código em infraestrutura própria segue a licença do repositório, não estes termos.

## Contratação

O cliente contrata no painel. Ao criar a organização, e de novo a cada versão destes termos, um Proprietário lê e aceita estes termos e a cláusula de operadora, que é parte deles e vem no fim deste texto, e declara que pode representar a organização. A Freecorps registra quem aceitou, quando, a versão e o SHA-256 do texto aceito. Um contrato assinado à parte só existe quando as partes o combinarem, por exemplo no plano Personalizado, e prevalece no que disser de diferente.

## 1. O serviço

O Freecorps Fiscal guarda e organiza documentos fiscais eletrônicos para o software do cliente e emite NFS-e para as empresas dele. Hoje ele:

- importa XML de NF-e modelo 55, NFC-e modelo 65, CT-e modelo 57 e CT-e OS modelo 67, preserva o arquivo original e entrega o documento normalizado, com os itens, quando o modelo os tem, e os eventos, pelo painel, pela API REST e pelo SDK TypeScript. As NFS-e importadas de lotes no padrão ABRASF até 2 de novembro de 2026 continuam disponíveis para leitura, download e exportação;
- valida a estrutura técnica do XML. Validar não comprova que a nota foi autorizada pelo fisco;
- consulta referências fiscais, como municípios e NCM, e o cadastro de CNPJ;
- guarda certificados A1 cifrados num cofre;
- notifica o sistema do cliente por webhooks assinados, com novas tentativas;
- exporta os documentos da organização;
- mede o consumo e aplica as cotas do plano;
- emite e cancela NFS-e no padrão nacional, a pedido feito pelo painel, pela API ou pelo SDK, ou automaticamente pela conexão Stripe, que pede uma nota para cada pagamento que a conta Stripe do cliente avisa. No Sandbox, a nota sai sem validade fiscal. Em Produção, a Freecorps assina a nota com o certificado A1 da empresa e a envia à Sefin Nacional, e a nota autorizada tem validade fiscal; isso vale só para as empresas que liberam a emissão real no painel, sob os termos próprios da emissão, que a empresa aceita ao liberá-la;
- consulta a distribuição de NF-e da Receita, em produção, para as empresas que ativam a captura fiscal no painel, sob os termos próprios da captura, que a empresa aceita ao ativá-la.

Não fazem parte do serviço: emissão de NF-e, NFC-e e CT-e; escolha de alíquotas, classificação e apuração de tributos, porque a emissão usa os dados e as configurações que a empresa informa; manifestação do destinatário; captura de NFS-e, NFC-e e CT-e; e escrituração ou guarda fiscal no lugar do cliente.

## 2. Ambientes

Cada empresa tem o ambiente Sandbox. Nele, a emissão de NFS-e não tem efeito fiscal, mas um documento importado no Sandbox não perde a validade que tiver: a nota emitida em produção continua sendo um documento fiscal. O ambiente Produção existe só para a empresa que ativou a captura fiscal ou liberou a emissão real e cobre apenas os documentos recebidos pela captura e as NFS-e emitidas em Produção. Nada do Sandbox aparece em Produção, e o inverso também não. Uma chave de API vale para os ambientes que a organização lhe concedeu.

## 3. Conta, organização e acesso

A conta é pessoal e exige e-mail verificado. O cliente é a organização; cada membro tem um papel (Proprietário, Administrador, Desenvolvedor, Operador ou Leitura) que limita o que ele faz. As chaves de API pertencem a um projeto e só alcançam as empresas e os escopos concedidos. O cliente guarda as próprias chaves e senhas e responde pelo que for feito com elas. A Freecorps guarda só o hash de cada chave e não consegue mostrá-la de novo.

## 4. Obrigações do cliente

- Enviar, capturar e emitir só documentos e usar só certificados de empresas que ele representa ou que o autorizaram.
- Conferir, de preferência com o contador, os dados das NFS-e que pede, como tomador, valores, alíquotas e classificação tributária, e as configurações da emissão e da conexão Stripe, que valem para cada nota emitida automaticamente.
- Ter base legal para os dados pessoais contidos nos documentos que envia ou recebe; nesses dados, o cliente é o controlador e a Freecorps a operadora, como diz a cláusula de operadora.
- Cumprir as próprias obrigações fiscais, inclusive a guarda dos documentos fiscais. A lei atribui essa guarda ao emitente e ao destinatário de cada documento, pelo prazo da legislação aplicável, por exemplo o do Código Tributário Nacional, art. 173. Contratar a Freecorps não transfere essa obrigação: a Freecorps guarda os documentos só enquanto a organização está ativa, como diz a seção 9, e cabe ao cliente exportá-los antes do fim da conta. A Freecorps também não substitui a escrituração, o contador nem a conferência no fisco.
- Respeitar os limites de uso. Uma chamada acima do limite recebe recusa e pode ser repetida depois; contornar os limites não é permitido.
- Não usar o serviço para atacar, sobrecarregar ou testar a segurança de outros clientes ou da Freecorps sem autorização. Falhas de segurança são comunicadas por seguranca@nfe.freecorps.com.br.

## 5. Plano, cotas e preço

Cada organização usa o plano que tiver: o plano Sandbox, um plano pago contratado no painel, a partir do Essencial, ou um plano atribuído pela Freecorps, como o Personalizado. O plano define as cotas mensais de importação, notas, captura, consulta de CNPJ, bytes e entregas de webhook. No plano Sandbox, o mês das cotas é o mês civil, no horário UTC; nos planos pagos, é o mês da assinatura, descrito na seção 5A. Atingida uma cota, o serviço recusa novas operações daquela unidade até o mês seguinte ou até a mudança do plano; o que já foi aceito termina, e nada é apagado.

O plano Sandbox não tem custo e serve só para testar o serviço no ambiente Sandbox: nele, a organização não importa, não captura e não emite documentos novos em Produção. Para isso, ela precisa de um plano pago, a partir do Essencial, ou de um plano atribuído pela Freecorps que inclua a Produção.

A Freecorps oferece os planos no painel aos poucos, conforme a capacidade. Enquanto um plano não estiver à venda no painel, ele não pode ser contratado. Uma organização sem plano fica em medição: usa o serviço sem cota comercial, exceto a captura em Produção, que exige plano vigente com cotas que incluam a Produção. Sem esse plano, novas consultas da captura não são feitas, e os documentos já recebidos continuam disponíveis. O preço, as cotas e as condições de cada plano são os que o painel mostra no momento da contratação.

O plano Sandbox não tem prazo de teste. O saldo não usado de um mês não acumula. Ao atingir uma cota, a organização espera o mês seguinte ou contrata mais capacidade; não há cobrança nem mudança automática para um plano pago.

O plano Sandbox não pode ser multiplicado pelo mesmo beneficiário, ou por empresas sob controle comum, para contornar limites ou substituir um plano pago. Isso inclui dividir três CNPJs próprios entre três contas ou organizações no plano Sandbox para evitar um plano que contemple as três empresas. Usar e-mails ou titulares de conta diferentes não afasta essa regra quando a finalidade é acumular franquias gratuitas para o mesmo beneficiário.

A análise de possível abuso é individual, com oportunidade de esclarecimento; compartilhar contador, prestador ou IP não basta para caracterizá-lo. A Freecorps avisa o Proprietário por e-mail, com os indícios, e ele tem 10 dias para esclarecer; a resposta da Freecorps é fundamentada e sai em até 5 dias úteis. Confirmado o fracionamento, a organização tem 30 dias para contratar um plano compatível, sem cobrança automática nem exclusão de documentos. Sem isso, o benefício gratuito das organizações envolvidas pode ser restrito às cotas de uma só, sem apagar documentos nem reduzir a guarda.

## 5A. Cobrança

Esta seção vale para os planos pagos quando estiverem à venda no painel. Os planos pagos são pré-pagos, por cartão de crédito, e podem ser mensais ou anuais, conforme o que o painel oferecer. O pagamento é processado pela Stripe; a Freecorps não recebe o número do cartão.

Mês da assinatura. O plano pago começa na data e hora da contratação, no horário UTC. Cada mês da assinatura vai dessa data e hora até o mesmo dia e hora do mês seguinte; num mês mais curto, termina no último dia dele, e o mês seguinte volta ao dia da contratação. As cotas do plano pago renovam no início de cada mês da assinatura. Por exemplo, um plano contratado em 18 de novembro às 14:30 UTC tem as cotas renovadas todo dia 18, às 14:30 UTC.

Plano mensal:

- Primeira mensalidade. É cobrada na contratação, integral, e concede as cotas do primeiro mês da assinatura.
- Renovação. A assinatura renova sozinha a cada mês da assinatura, pelo valor do plano, até ser cancelada.
- Mudança de plano. Subir de plano cobra na hora a diferença integral entre as mensalidades, sem proporção pelos dias restantes, e amplia as cotas do mês da assinatura em curso; a data de renovação não muda. Descer vale na renovação seguinte, se o uso couber no plano menor.
- Cancelamento. Cancelar impede a próxima renovação, sem multa nem permanência mínima. O mês pago continua valendo até o fim e não é reembolsado em parte.

Plano anual:

- Preço e período. O anual é pago de uma vez, pelo preço anual mostrado no painel, e vale por 12 meses da assinatura, da data e hora da contratação até a mesma data e hora do ano seguinte.
- Início. O anual é cobrado na contratação e começa na hora. Quem tem um plano mensal por cartão desliga antes a renovação dele; o mês mensal já pago não é descontado do anual.
- Renovação. O anual renova sozinho por mais 12 meses na data de aniversário da contratação, pelo preço anual do plano, até o cliente escolher não renovar.
- Mudança para um plano maior. O anual sobe para qualquer plano anual maior no meio do período: o Essencial para o Intermediário ou para o Grande, e o Intermediário para o Grande. O cliente paga a diferença entre o preço anual do plano novo e o do plano que tem no mês em curso, dividida por 12, por mês restante do período, com o mês da assinatura em curso contado inteiro. As cotas do plano novo valem desde o mês em curso, a data de renovação não muda, e a renovação passa a ser do anual do plano novo. O plano pode subir mais de uma vez no mesmo período, inclusive no mesmo mês, e cada mudança é uma cobrança própria; o Essencial que sobe para o Intermediário e depois para o Grande no mesmo mês não paga, somadas as duas cobranças, mais do que pagaria subindo direto. A mudança é recusada nas últimas 72 horas do período.
- Mudança para um plano menor. Vale só na renovação, sem reembolso.
- Não renovar. O cliente desliga a renovação no painel a qualquer momento, sem reembolso. Os meses pagos continuam valendo até o fim do período.
- Rescindir. O cliente pede a rescisão pelo suporte. A Freecorps calcula o reembolso e o devolve no cartão, pela Stripe. Com um anual em vigor, a organização só é encerrada depois da rescisão.
- Arrependimento. Até 7 dias depois de cada cobrança anual, inclusive de uma renovação, a rescisão devolve tudo o que foi pago pelo período, e o acesso ao plano termina na hora. O mesmo vale para a cobrança de cada mudança para um plano maior, contada da data em que ela foi paga: desfeita nesse prazo, ela volta inteira, e o período volta ao plano que havia antes dela, assim como a renovação, se ainda não tiver sido cobrada; uma renovação já cobrada segue as regras dela, inclusive o próprio arrependimento. Com mais de uma mudança, elas se desfazem da última para a primeira, cada uma no próprio prazo.
- Reembolso depois dos 7 dias. Primeiro voltam inteiras, da última para a primeira, as cobranças de mudança para um plano maior ainda nos 7 dias; a devolução para na mais recente que já passou do prazo, que não volta. O reembolso é então o total pago pelo período, sem as cobranças já devolvidas, menos os meses da assinatura já usados, o em curso contado inteiro, cada um pelo preço mensal cheio do plano em vigor naquele mês, nunca negativo. O acesso vai até o fim do mês da assinatura em curso. Por exemplo, com o Intermediário anual a R$ 1.490 e o mensal a R$ 149, a rescisão no 4º mês devolve R$ 894, e a partir do 10º mês não há reembolso. Quem rescinde perde o desconto do anual.

Regras comuns:

- Encerramento da organização. Sem anual em vigor, encerrar a organização cancela a assinatura na hora, sem devolver o mês pago. Cancelar o plano não encerra a organização.
- Falha de pagamento. Não há carência. Se a renovação não for paga, o plano vence no fim do período pago, e no vencimento as entradas e as operações novas são bloqueadas. A leitura, a exportação e os pedidos de titulares continuam até o 70º dia depois do vencimento. A Freecorps avisa os Proprietários e Administradores por e-mail no vencimento e de novo antes do fim desse prazo; o painel mostra a cobrança em aberto, e a Stripe tenta cobrar de novo dentro dele. Pago até o 70º dia, o plano volta, sem desconto pelos dias parados e sem mudar a data de renovação. Esgotadas as novas tentativas, a assinatura é cancelada, e até o 70º dia o uso também reabre com a contratação de um plano no painel. Sem pagamento até o 70º dia, a Freecorps encerra a organização, como diz a seção 9, e os documentos fiscais são apagados.
- Reembolso. Cobrança em duplicidade ou indevida é devolvida inteira, no cartão, em até 10 dias úteis depois de confirmada pela equipe da Freecorps. Fora disso e do que esta seção prevê para o anual, o que foi pago não é devolvido, salvo o que a lei exigir. Todo reembolso é feito por uma pessoa da equipe, nunca automaticamente.
- Contestação. O cliente contesta uma cobrança pelo suporte em até 90 dias; a resposta sai em até 10 dias úteis. Uma contestação aberta direto no cartão, sem passar pelo suporte, não muda o plano sozinha: a equipe da Freecorps a analisa e pode suspender o plano pago até ela se resolver; o valor estornado sem razão continua devido.
- Reajuste. O preço pode ser reajustado uma vez por ano, com aviso de 30 dias. Quem não aceitar cancela ou não renova antes da data, sem multa. O reajuste não muda o preço de um anual já pago.

A cobrança da Freecorps não tem relação com a conexão Stripe que os apps consumidores usam para os próprios pagamentos.

## 6. Disponibilidade e suporte

A Freecorps opera o serviço com cópia de backup cifrada a cada 12 horas e procedimento de restauração ensaiado, mas não oferece acordo de nível de serviço. O serviço depende de provedores de infraestrutura e, na captura fiscal e na emissão, do fisco: indisponibilidade, bloqueio por consumo indevido ou atraso da fonte não são falhas da Freecorps. Uma operação sem resposta não prova falha; a plataforma reconcilia antes de repetir.

O suporte atende por suporte@nfe.freecorps.com.br e responde assim que possível, sem prazo garantido, salvo os prazos destes termos. Pedidos sobre dados pessoais vão para privacidade@nfe.freecorps.com.br. Uma manutenção programada que interrompa o serviço é avisada por e-mail aos Proprietários e Administradores com pelo menos 48 horas de antecedência e feita, quando possível, fora do horário comercial. Uma manutenção de emergência é avisada assim que possível.

## 7. Dados e privacidade

O tratamento de dados pessoais segue a política de privacidade publicada em https://nfe.freecorps.com.br/privacidade, que traz os prazos de guarda de cada dado.

## 8. Suspensão

A Freecorps pode recusar operações acima dos limites e suspender a captura fiscal ou a emissão real de uma empresa, sem apagar o que já foi recebido ou emitido. A Freecorps também pode suspender uma organização, uma conta, uma chave de API, a captura fiscal ou a emissão real de uma empresa por:

- fraude, uso ilegal ou uso de documentos e certificados sem autorização;
- risco à segurança do serviço, de outros clientes ou da Freecorps, incluindo ataque, sobrecarga ou tentativa de contornar limites;
- ordem de autoridade ou bloqueio pelo fisco;
- dados cadastrais falsos;
- violação destes termos depois de aviso sem correção.

Nos três primeiros casos a suspensão pode ser imediata. Nos outros, a Freecorps avisa o Proprietário por e-mail, com o motivo, e dá 5 dias para corrigir. Em todos, o Proprietário pode contestar pelo suporte em até 10 dias; a resposta é fundamentada e sai em até 5 dias úteis. Durante a suspensão, os documentos continuam guardados e, salvo ordem de autoridade ou risco de segurança, disponíveis para leitura e exportação. A suspensão da emissão real também impede, enquanto durar, o cancelamento das notas já emitidas e novas tentativas de envio. A suspensão não conta prazo de apagamento: os documentos só são apagados no encerramento, como diz a seção 9. A falta de pagamento não é suspensão e segue a seção 5A, com o bloqueio no vencimento e o encerramento no 70º dia.

## 9. Guarda e encerramento

Enquanto a organização estiver ativa, no plano Sandbox ou num plano pago em dia, a Freecorps guarda o XML e o PDF de cada documento fiscal por 5 anos, contados da emissão. Depois do fim da conta, a Freecorps não guarda os documentos fiscais: exportá-los e guardá-los pelo prazo da lei é obrigação do cliente, como diz a seção 4.

O Proprietário encerra a organização no painel. O encerramento bloqueia novas operações e desativa os projetos, os webhooks e as conexões Stripe e revoga as chaves de API na hora. Durante 30 dias, Proprietários e Administradores podem exportar os dados. Depois, em até 7 dias, são apagados os cadastros, os membros, os certificados, os projetos, as chaves e os documentos fiscais, com os XML originais, os eventos e a auditoria das operações. A conta de cada pessoa não sai com a organização; a pessoa a exclui em Minha conta.

Depois do encerramento, a Freecorps continua guardando só o que é obrigação ou defesa dela: os registros comerciais e de cobrança, os registros do encerramento e das liberações da captura e da emissão, os registros de acesso e os pedidos de titulares. Fiscalização, processo ou pedido formal de autoridade pode exigir guardar um documento por mais tempo; enquanto durar, ele não é apagado.

A Freecorps pode encerrar a organização:

- sem motivo, com aviso de 30 dias e devolução da parte não usada do período já pago;
- por violação grave destes termos não corrigida, depois da suspensão e da contestação da seção 8;
- por falta de pagamento, no 70º dia depois do vencimento do período pago, como diz a seção 5A;
- no plano Sandbox ou sem plano, por inatividade, como diz o parágrafo seguinte.

O encerramento sem motivo, o por violação e o da organização só com Sandbox seguem as regras do encerramento pelo cliente: 30 dias para exportar e, depois, o apagamento. Na falta de pagamento e na inatividade no plano Sandbox ou sem plano, o prazo para exportar já correu antes do encerramento, que apaga os dados sem nova janela.

Plano Sandbox ou sem plano, sem atividade. O plano Sandbox não fica inadimplente, mas uma organização no plano Sandbox, ou que nunca teve plano, que tem dados de Produção e passa 12 meses sem atividade recebe aviso por e-mail aos Proprietários e Administradores e no painel. A partir do aviso, ela tem 60 dias para exportar os dados. Qualquer atividade nesse prazo cancela o aviso. Sem atividade, a Freecorps encerra a organização no fim dos 60 dias e apaga os dados; a conta de cada pessoa continua. Uma organização que só tem dados do Sandbox segue o parágrafo seguinte.

Organização só com Sandbox. Uma organização que nunca teve dados de Produção e fica 90 dias sem atividade é encerrada pela Freecorps, depois de aviso de 30 dias por e-mail aos Proprietários e Administradores e no painel, onde eles podem mantê-la ativa. Para isso, uma nota recebida conta como dado de Produção, mesmo guardada no Sandbox, salvo quando o XML dela a declara emitida em homologação. Depois do encerramento, ela tem 30 dias para exportar, e então os dados são apagados. Nenhum documento dela tem validade fiscal; a conta de cada pessoa continua.

## 10. Responsabilidade

O serviço é prestado como descrito na seção 1. A Freecorps não garante que ele funcione sem interrupção ou sem erro, nem que um documento validado foi autorizado pelo fisco. Ela não responde por falha, indisponibilidade, bloqueio ou atraso da Receita, das prefeituras, do Ambiente Nacional, da Sefin Nacional ou de outras fontes, nem por documentos, certificados e dados que o cliente envia, inclusive os dados das notas que ele pede para emitir.

A responsabilidade total da Freecorps perante o cliente, por qualquer causa ligada a estes termos, fica limitada ao que o cliente pagou à Freecorps nos 12 meses anteriores ao fato. A Freecorps não responde por lucros cessantes, perda de chance nem danos indiretos. Esses limites não valem para dolo ou culpa grave, nem onde a lei não permitir limitar.

O cliente indeniza a Freecorps pelo que ela tiver de pagar a terceiros por causa de uso ilícito do serviço pelo cliente ou de documentos, certificados e dados que ele enviou sem autorização.

## 11. Alterações

Uma mudança destes termos recebe nova versão e data de vigência, e é avisada por e-mail aos Proprietários e Administradores e no painel com pelo menos 30 dias de antecedência. Uma mudança exigida por lei ou por segurança pode valer antes, com aviso. O Proprietário aceita a versão nova no painel. Quem não aceitar pode cancelar o plano ou encerrar a organização antes da vigência, sem multa e com devolução da parte não usada do período pago. Depois da vigência, enquanto a versão nova não for aceita, a organização mantém a leitura, a exportação e os pedidos de titulares, mas não cria operações novas.

## 12. Lei e foro

Estes termos seguem a lei brasileira. Fica eleito o foro da comarca de Campinas/SP, sede da Freecorps, com renúncia a qualquer outro.

## Cláusula de operadora

Esta cláusula é parte dos termos de uso e trata dos dados pessoais que a Freecorps trata em nome do cliente.

1 · Partes e papéis. O cliente, a organização cadastrada no Freecorps Fiscal, é o controlador dos dados pessoais contidos nos documentos fiscais e nos cadastros que ele envia ou que a plataforma emite ou recebe em nome dele. A Freecorps é a operadora desses dados e os trata em nome do cliente, conforme a LGPD, arts. 37 a 40. Esta cláusula vale enquanto a Freecorps tratar esses dados, inclusive no prazo de exportação depois do encerramento e até o apagamento.

2 · Objeto. A Freecorps importa, recebe pela captura fiscal, emite e cancela a pedido do cliente, guarda, normaliza, mostra, exporta e notifica documentos fiscais (NF-e modelo 55, NFC-e modelo 65, CT-e modelos 57 e 67 e NFS-e), e guarda os certificados A1 e cadastros de empresas que o cliente envia, para prestar o serviço descrito nestes termos. Na emissão e no cancelamento, os dados da nota vão ao fisco, que os recebe como autoridade fiscal.

3 · Instruções do cliente. As instruções do cliente são este contrato e o que ele configura no produto: empresas, certificados, captura fiscal e seu intervalo, emissão real, cada nota que ele pede para emitir ou cancelar, conexão Stripe, projetos, chaves de API, concessões, webhooks, exportações e encerramento da organização. A Freecorps não usa os dados para outra finalidade, não os vende e não os entrega a outro cliente. Uma instrução que o produto não executa, por exemplo apagar uma nota avulsa, é pedida por escrito pelo suporte. A Freecorps responde em até 5 dias úteis se pode executá-la, em que prazo e a que custo, ou por que não pode. A Freecorps avisa o cliente e não executa uma instrução que entenda contrária à lei.

4 · Dados e titulares. Documentos fiscais com seus XML originais, eventos e itens; das NFS-e emitidas, também a declaração (DPS), assinada em Produção, e o PDF (DANFSe); os dados de clientes do cliente que a conta Stripe dele envia à conexão Stripe; dados das partes das notas, inclusive pessoas físicas, com nome, CPF e endereço quando declarados; cadastros de empresas; certificados A1 e suas senhas. Titulares: emitentes, destinatários, tomadores, transportadores e outras pessoas citadas nas notas, e representantes das empresas do cliente.

5 · Pessoas com acesso. Fora do produto, o banco só é acessado pelo painel de administração do Convex, restrito a quem opera a instalação, para operar, recuperar ou atender um pedido registrado. Toda pessoa da Freecorps ou de prestador que possa ver esses dados está sob dever de sigilo por contrato, que continua depois que ela deixa a função.

6 · Segurança. Autorização conferida no servidor a cada leitura e escrita, por organização, projeto, empresa e ambiente; chaves de API guardadas só como hash; certificados e senhas cifrados no cofre, fora de logs e telemetria; logs sem corpo de requisição, XML ou credenciais; cópia de backup cifrada fora do provedor do banco. O anexo técnico abaixo detalha essas medidas; uma atualização dele pode trocar uma medida por outra equivalente, mas não reduzir a proteção.

7 · Suboperadores. A Freecorps usa provedores de infraestrutura que tratam os dados em nome dela: Convex, para banco, arquivos e funções; Cloudflare, para os Workers, o e-mail e a cópia externa cifrada do backup; e GitHub, para a execução dos jobs, incluindo o processamento transitório do backup. A lista fica publicada com a política de privacidade. A Freecorps avisa os clientes por e-mail com 30 dias de antecedência antes de incluir ou trocar um suboperador. O cliente pode se opor, com motivo, em até 15 dias; se as partes não chegarem a uma solução, o cliente pode encerrar a organização sem multa, com devolução da parte não usada do período pago.

8 · Transferência internacional. Alguns suboperadores tratam os dados fora do Brasil. A transferência se apoia no art. 33 da LGPD, com as cláusulas-padrão contratuais aprovadas pela Resolução CD/ANPD nº 19/2024 ou outro mecanismo que a ANPD reconheça. O banco e os arquivos ficam nos Estados Unidos (Convex, na AWS, região us-east-1); a cópia de backup, no leste da América do Norte (Cloudflare R2); os jobs rodam fora do Brasil (GitHub, em máquinas da Microsoft Azure); e as requisições passam pela rede global da Cloudflare.

9 · Pedidos de titulares. A Freecorps encaminha ao cliente, sem copiar o dado, os pedidos que receber sobre dados que trata em nome dele, e executa a decisão do cliente pelos fluxos do produto.

10 · Incidentes. A Freecorps avisa o cliente de incidente de segurança que possa acarretar risco ou dano relevante aos titulares em até 48 horas depois de tomar conhecimento, para que ele cumpra a LGPD, art. 48. O aviso diz o que se sabe: a natureza dos dados e dos titulares afetados, as medidas de segurança usadas, os riscos e o que foi feito ou será feito para reduzi-los. O que faltar segue assim que for apurado.

11 · Guarda e fim do tratamento. Enquanto a organização estiver ativa, os documentos fiscais ficam guardados como diz a seção 9 dos termos. No encerramento, o cliente tem para exportar os 30 dias da seção 9, ou o prazo que já correu antes do encerramento por falta de pagamento ou por inatividade; depois, cadastros, certificados, projetos, chaves, documentos fiscais, originais e a auditoria das operações saem em até 7 dias. A Freecorps não guarda os documentos fiscais em favor do cliente depois do encerramento: a guarda que a lei exige é obrigação do emitente e do destinatário, como diz a seção 4 dos termos. Fiscalização, processo ou pedido formal de autoridade pode exigir guardar por mais tempo. Cópias de backup saem quando cada cópia expira. O que a Freecorps precisa guardar por obrigação própria, ou por retenção legal ativa, fica bloqueado até o fim do prazo.

12 · Registros e informação. A Freecorps mantém o registro das operações que faz em nome do cliente: a auditoria das operações, da captura, da emissão e do cofre de certificados. A exportação entrega os documentos e originais, não essa auditoria. O cliente pede esses registros pelo suporte, e a Freecorps os entrega em até 15 dias. Para comprovar o cumprimento desta cláusula, a Freecorps responde a questionários e entrega a documentação das medidas de segurança. Uma auditoria pelo cliente ou por terceiro indicado por ele, sob sigilo, cabe uma vez a cada 12 meses, ou depois de um incidente ou de pedido da ANPD, com 30 dias de aviso, em horário comercial e sem acesso a dados de outros clientes; o custo é do cliente.

13 · Responsabilidade, vigência e foro. Seguem os termos de uso. As obrigações de sigilo, segurança e apagamento continuam enquanto a Freecorps guardar os dados.

## Anexo técnico: medidas de segurança

- Acesso pelo produto: autorização no servidor por organização, projeto, empresa e ambiente, papéis por membro e verificação em duas etapas opcional para cada conta.
- Chaves de API: só o hash é guardado; cada chave tem escopo, ambiente e concessão por empresa.
- Certificados A1 e senhas: cifrados no cofre, fora de logs e telemetria.
- Criptografia em trânsito: HTTPS em todo acesso ao painel, à API e entre os provedores, com TLS 1.3 e HSTS no painel e na API; um acesso por HTTP é redirecionado para HTTPS.
- Registros: auditoria das operações, da captura, da emissão e do cofre; logs sem corpo de requisição, XML ou credenciais.
- Backup: cópia cifrada a cada 12 horas fora do provedor do banco, com restauração ensaiada.
- Acesso administrativo: painel de administração do Convex restrito a quem opera a instalação; publicação só pelo processo de integração contínua.
- Incidentes: canal de segurança, parada geral da captura e da emissão real e aviso ao cliente em 48 horas.
