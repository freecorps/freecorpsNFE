- Com a captura de NF-e retirada, a API volta a aceitar desligar e excluir um
  webhook de Produção que já existe, e repetir a criação com a mesma
  `Idempotency-Key` responde o mesmo destino. Pausar e remover um monitor e
  repetir "Aceitar a perda e continuar" também deixam de responder que o recurso
  não existe. Criar, religar e editar seguem exigindo a captura liberada (#1040).
