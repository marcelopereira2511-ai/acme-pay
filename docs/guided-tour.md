# Sessão guiada: percorrer o dashboard separador a separador

Este é o roteiro de uma sessão do Claude no Chrome que explica a aplicação **enquanto a testa**. É para o dono do projeto,
em português. Não é o vídeo: o vídeo tem especificações próprias, que o dono ainda vai dar.

## Como começar

1. Abrir o Claude no Chrome, com o dashboard aberto: `http://localhost:3000` (local) ou o endereço da nuvem, depois do deploy.
2. Colar isto como primeira mensagem:

> Segue o ficheiro `docs/guided-tour.md` do repositório, separador a separador, pela ordem da barra lateral. Em cada
> separador: (1) abre-o; (2) diz-me o que é suposto ver; (3) diz-me as ações disponíveis para o meu perfil; (4) faz o teste
> do roteiro; (5) mostra-me o resultado e diz-me se bateu certo com o esperado. Pára no fim de cada separador e espera que
> eu diga "seguinte". Não escrevas palavras-passe, códigos do autenticador nem dados de cartão: pede-me que os escreva.
> Se algo não bater certo, diz-o claramente em vez de contornar.

## Regras da sessão

- **Quem escreve o quê.** O dono faz o login, escreve o código do autenticador (aparece uma página de código quando uma ação
  o pede) e o cartão `4242 4242 4242 4242` (qualquer data futura e CVC). O Claude nunca escreve palavra-passe, código ou cartão.
- **Só modo de teste.** Nada aqui move dinheiro real. Os pagamentos de teste vão para o sandbox do Stripe quando a pilha está
  ligada a ele; os _payouts_ são simulados (só movem o ledger).
- **Não fazer na sessão:** apagar a conta (em `/account`; é irreversível e na nuvem está desligado), remover membros reais.
- **Se uma ação pedir segundo fator** (reembolso, _payout_, criar ou rodar um endpoint, ver os dados pessoais), o dashboard leva
  para a página do código; é normal. Depois do código, volta sozinho.
- **O perfil conta.** O dono vê tudo. Cada separador indica quem o vê.
- **O comerciante demo é só de leitura** para convites, equipa e endpoints (a API responde `demo_read_only`). Localmente a sessão
  está no "Demo Merchant", por isso nesses dois separadores só se pode **mostrar**; o teste completo faz-se na nuvem, no comerciante
  que o dono cria em `/no-merchant`.

## Antes de começar (local)

- `docker compose ps -a` mostra todos os serviços de pé, incluindo `postgres`, `redis` e `pubsub` (depois de reiniciar o Docker
  Desktop, ficam parados).
- Para pagar no Stripe a sério: o contentor `stripe-listen` tem de estar a correr e o `.env` com
  `STRIPE_API_BASE_URL=https://api.stripe.com` (CLAUDE.md, "Things found the hard way").
- Na nuvem: o comerciante demo e a ligação do utilizador à base têm de existir, e o endereço do dashboard tem de estar nos
  redirects do Supabase.

## O percurso (a ordem da barra lateral)

### 1. Payments (`/payments`) — todos os perfis

- **Deve ver:** a lista de pagamentos de teste do comerciante, do mais novo para o mais antigo, com estado (Paid, Open, Expired,
  Failed...), valor e idade.
- **Ações:** filtrar (texto, estado, de/até), limpar filtros, _Load older_, abrir um pagamento, os três ficheiros CSV
  (Payments, Reconciliation, Ledger), e **New payment** (owner, admin e developer).
- **Teste:** carregar em _New payment_, valor `12.00`, descrição `Teste da sessão guiada`, criar. O dashboard leva à página do
  pagamento (passo 2), onde está o link de checkout; o dono abre-o, escreve o cartão na página do Stripe e volta à lista.
- **Resultado esperado:** o pagamento aparece, primeiro `Open`; passados segundos, `Paid` (o webhook chega e o worker regista).
  Depois, filtrar por estado `Paid` e descarregar o Payments CSV.

### 2. Payment detail (`/payments/<id>`, ao abrir um pagamento)

- **Deve ver:** o resumo e, enquanto o pagamento está aberto, o link de checkout; a secção **Ledger** (duas linhas, débito em `provider_receivable` e crédito em `merchant_balance`,
  com o mesmo valor), **Refunds** e **Timeline** (`created`, `open`, `paid`, com a origem de cada passo: API ou webhook).
- **Ações:** **Refund** (owner e admin; pede segundo fator).
- **Teste:** reembolsar este pagamento de 12,00 € por inteiro. O dono escreve o código do autenticador quando for pedido.
- **Resultado esperado:** o reembolso passa a `Succeeded`, o ledger ganha uma transação equilibrada de reembolso, e o pagamento
  continua `Paid`. Atenção: com o Stripe real, é o **primeiro reembolso no sandbox real**; se falhar, é um achado, não se contorna.

### 3. Balance (`/balance`) — owner, admin e analyst

- **Deve ver:** _Available_ (o que o comerciante tem a receber), _Captured_, _Refunded_, _Taken by disputes_ e _Paid out_; abaixo,
  a lista de _payouts_ simulados. _Available_ é capturado menos reembolsado, menos disputas, menos _payouts_.
- **Ações:** **Pay out** (só owner e admin; pede segundo fator).
- **Teste:** _Pay out_ de `10.00`. Primeiro tentar um valor acima do _Available_: tem de ser recusado com mensagem clara.
- **Resultado esperado:** _Available_ desce 10,00 €, _Paid out_ sobe 10,00 € e o _payout_ aparece na lista.

### 4. Disputes (`/disputes`) — owner, admin, analyst e support

- **Deve ver:** as disputas que o Stripe comunicou (motivo, valor, estado, prazo para responder). Responder a uma disputa faz-se
  no Stripe, não aqui.
- **Ações:** só leitura (_Load older_).
- **Teste:** ver as disputas dos cartões de teste `4000 0000 0000 0259` feitos antes. Se não existirem, criar um pagamento com
  esse cartão (passo 1) e esperar alguns segundos.
- **Resultado esperado:** a disputa aparece como `Needs response`, e _Taken by disputes_ em `/balance` sobe pelo mesmo valor.

### 5. Notifications (`/notifications`) — todos os perfis

- **Deve ver:** avisos para este comerciante (um pagamento a verificar, eventos do Stripe ou entregas de webhook que falharam), com
  contador na barra lateral. Cada um aparece até ser lido e guarda-se 90 dias. Os e-mails ficam em fila mas **não se enviam**
  (não há fornecedor de e-mail, por decisão de custo zero).
- **Ações:** _Mark as read_, _Mark all as read_.
- **Teste:** se houver avisos, marcar um como lido e ver o contador descer. Se estiver vazio, mostra "Nothing to tell you".

### 6. Webhooks (`/inbox`) — todos os perfis

- **Deve ver:** todos os eventos do Stripe que passaram a verificação de assinatura, e o que o worker fez com cada um (estado,
  resultado, tentativas, duplicados). Os eventos do passo 1 aparecem como `processed / applied`.
- **Ações:** _Retry_ num evento falhado (owner e admin).
- **Teste:** localizar o `checkout.session.completed` do pagamento de teste; ver que está processado. Se houver um evento
  `failed`, explicar o motivo e (só se o dono quiser) carregar em _Retry_.

### 7. Endpoints (`/endpoints`) — owner e admin

- **Deve ver:** os endereços que recebem os eventos do comerciante, assinados (esquema Standard Webhooks). O segredo vê-se **uma
  só vez**, ao criar ou rodar.
- **Ações:** _Add endpoint_, _Send test_, _History_ (entregas) e _Resend_, rodar o segredo, remover. Pede segundo fator.
- **No comerciante demo (local) as ações de escrita são recusadas**; testar na nuvem.
- **Teste:** o endereço tem de ser **público e HTTPS** (a aplicação recusa endereços privados). Só com a vontade expressa do dono
  se usa um recetor de teste externo; os eventos enviados são só de teste. Criar, _Send test_, abrir a história.
- **Resultado esperado:** uma entrega aparece com o estado e o código HTTP da resposta. Remover o endpoint no fim.

### 8. Review queue (`/reviews`) — owner, admin e analyst (só owner e admin reconhecem)

- **Deve ver:** pagamentos que falharam aqui e que o Stripe diz agora estarem pagos. O sistema nunca os reabre: a pessoa verifica
  no Stripe, resolve o dinheiro lá e reconhece o achado com uma nota.
- **Teste:** normalmente está vazio ("Nothing to review"). Explicar o fluxo; não se forja um caso.

### 9. Support assistant (`/support`) e 10. Ask the data (`/reports`) — todos os perfis

- **Deve ver:** uma caixa de perguntas. O assistente lê os pagamentos **como a pessoa que pergunta** e só lê; "Ask the data" propõe
  uma consulta SQL, que o sistema valida contra uma lista permitida e corre só de leitura, com um máximo de 200 linhas, mostrando-a.
- **Requisito:** precisa do serviço de agentes com um modelo. **Localmente não há modelo** (a API responde `support_unavailable`);
  na nuvem usa o Vertex AI.
- **Teste (na nuvem):** perguntar "Quantos pagamentos pagos tenho e qual é o total?" e "Mostra os pagamentos por estado". Verificar
  a consulta mostrada e que os números batem com `/payments`. Tentar uma pergunta sobre outro comerciante: tem de recusar.

### 11. Agent evals (`/evals`) — todos os perfis

- **Deve ver:** como os dois agentes pontuam nos seus conjuntos de teste, por modelo, prompt e versão do conjunto, com o número de
  casos. Sem execuções guardadas mostra "No evaluation runs yet" (é o caso local).
- **Teste:** na nuvem, ver as execuções guardadas; ler as percentagens como "uma execução, não um número estável".

### 12. Team (`/team`) — owner e admin

- **Deve ver:** quem pode agir por este comerciante e com que perfil (ids pseudónimos, sem nomes nem e-mails), e os convites pendentes.
- **Ações:** convidar, mudar perfil, remover, revogar convite.
- **No comerciante demo (local) convidar, mudar perfil e remover são recusados**; testar na nuvem.
- **Teste:** abrir o formulário de convite. **Convidar só funciona com a chave de administração do Supabase**: na nuvem está desligada
  por decisão, por isso mostra a recusa esperada. Não remover membros reais.

### 13. Audit log (`/audit`) — owner e admin

- **Deve ver:** quem criou o comerciante, mudou a equipa, pediu um reembolso ou um _payout_. As entradas escrevem-se com a mudança e
  nunca se editam.
- **Teste:** filtrar pelo tipo de ação. Devem estar lá o reembolso do passo 2 e o _payout_ do passo 3, com a hora certa.

### 14. Menu da conta (canto inferior esquerdo)

- **Account:** _Download my data_ (pede segundo fator), _Change password_, _Manage recovery codes_. **Não carregar em _Delete your account_.**
- **Teste:** descarregar os dados e confirmar que o ficheiro abre e só tem os dados da pessoa.

## No fim

Pedir ao Claude um resumo: o que bateu certo, o que falhou, e o que ficou por testar. Qualquer falha é um achado e entra no
CLAUDE.md; não se corrige a meio da sessão.
