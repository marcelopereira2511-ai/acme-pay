# Runbook: levar o `main` para a nuvem

Para o dono do projeto, em português. A nuvem já foi criada a 2026-12-04 e corre código de há uma semana; este runbook põe-na
ao nível do `main` (PR 87). Não substitui `infra/terraform/README.md` (os dez passos do primeiro apply).

Os passos marcados **(dono)** mexem na conta Google Cloud ou no Stripe/Supabase e são teus. Nada aqui foi executado.

## O que foi verificado antes (2026-12-10)

- `terraform plan -var-file=prod.tfvars` (só leitura, sem bloqueio do estado): **7 a criar, 3 a alterar, 0 a destruir**.
  - Criar: as tarefas agendadas `deliveries` e `emails` do worker, o segredo `webhook-signing-key` com as duas permissões de leitura,
    e o alerta `member_removed` (métrica e política).
  - Alterar: `api` e `worker` ganham `WEBHOOK_SIGNING_KEY` (lida desse segredo, versão `latest`); `web` perde
    `SECRETS_REFRESHED_AT` e ganha `SITE_URL`.
- As migrações `0001` a `0020` correram sem erro como dono **sem superutilizador** num Postgres descartável (revisão da 0021); a
  `0021` também. No Cloud SQL o `migrator` está em `cloudsqlsuperuser`, que não é igual: a primeira aplicação lá é o teste que falta
  para as migrações `0012`, `0013`, `0018` e `0019` (as políticas do dono).
- A CI do `main` está verde; os quatro contentores são construídos pelo próprio workflow `deploy`.

## A ordem importa

Um serviço do Cloud Run que lê um segredo **sem nenhuma versão** não arranca. Por isso o segredo e o seu valor vêm primeiro.

### 1. Criar o segredo **(dono)**

O `terraform` não está no PATH: usar o caminho completo, em `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Hashicorp.Terraform_*\terraform.exe`.

```powershell
cd infra/terraform
terraform apply "-var-file=prod.tfvars" -target=module.secrets
```

Deve mostrar só o segredo `webhook-signing-key` e as suas permissões a criar (3 recursos).

### 2. Dar-lhe um valor **(dono)**

A chave tem de ser **base64 canónico de pelo menos 32 bytes, sem nenhum carácter a mais**. Um `\n` no fim faz o serviço recusar
arrancar (`requireWebhookSigningKeyInCloud`). Por isso não se cria com `echo` nem com um pipe do PowerShell: gera-se, copia-se e cola-se
na consola.

```powershell
Set-Clipboard -Value ([Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)))
```

Depois: Google Cloud, Security, Secret Manager, `webhook-signing-key`, **New version**, colar (Ctrl+V), guardar. Não colar o valor em
mais lado nenhum e não o mostrar no chat.

### 3. Correr o workflow `deploy` **(dono)**

GitHub, o repositório, Actions, `deploy`, _Run workflow_ no `main`; depois abrir a execução, _Review deployments_ e aprovar
`production`. O workflow constrói as quatro imagens, **corre as migrações** (`acme-pay-migrate`) e só depois troca os serviços.

- Se a migração falhar, **os serviços não são trocados** e ficam como estão. Ler o registo do job `acme-pay-migrate` e parar; não
  se repete às cegas.
- O `main` já traz as migrações `0011` a `0021`.

### 4. Aplicar o resto do Terraform **(dono)**

```powershell
terraform plan "-var-file=prod.tfvars"   # deve mostrar 4 a criar (2 tarefas, a métrica e a política do alerta) e 3 a alterar (api, web, worker)
terraform apply "-var-file=prod.tfvars"
```

As tarefas agendadas `deliveries` e `emails` correm **todos os minutos**; só devem existir depois de o worker novo estar no ar
(passo 3), senão chamam uma rota que a versão antiga não tem. O custo é de poucos cêntimos por mês (o Cloud Scheduler cobra
pouco por cada tarefa acima das gratuitas; confirmar na página de preços da Google antes de contar com um número).

### 5. Stripe **(dono)**

O endpoint de webhooks que criaste no Stripe foi feito com os 7 tipos de então. O worker trata agora mais cinco, e **sem isto as
disputas nunca chegam à nuvem**. Workbench, Webhooks, o destino "Acme", _Edit destination_, acrescentar:

`charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`,
`charge.dispute.funds_reinstated`.

A lista completa de eventos a receber é:

`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
`checkout.session.expired`, `refund.created`, `refund.updated`, `refund.failed` e os cinco acima.

Na nuvem `STRIPE_API_BASE_URL` **não se define** (a API usa sempre o sandbox do Stripe).

### 6. Supabase **(dono)**

- Authentication, URL Configuration: acrescentar o endereço do dashboard aos _Redirect URLs_
  (o endereço do dashboard; o CLAUDE.md regista `https://acme-pay-web-58049258118.europe-west4.run.app`, e o `plan` põe o mesmo
  endereço em `SITE_URL`: confirma que coincidem). É preciso para os links por e-mail
  (repor a palavra-passe, convites); o login por palavra-passe não depende disto.
- O registo na base da nuvem **não precisa de SQL**: depois de entrares, a página `/no-merchant` deixa criar o teu comerciante e
  ficas dono dele (A5). A base está vazia.

## Verificar que ficou bem

1. Os serviços respondem: `/healthz` da web (200); a API sem token dá 401; o receiver com assinatura errada dá 400.
2. No Cloud Run, a revisão mais recente de `api`, `worker` e `web` está `Ready` (se `api` ou `worker` não arrancam, ver primeiro o
   valor do segredo do passo 2).
3. O job `acme-pay-migrate` terminou com sucesso e a tabela `disputes` existe.
4. O Cloud Scheduler mostra `deliveries` e `emails` com a última execução a 200.
5. Fazer login, criar o comerciante, criar um pagamento de 12,00 € e pagá-lo com o cartão de teste. Deve ficar `Paid` em segundos
   (o webhook chegou). Depois seguir `docs/guided-tour.md`.

## Se correr mal

- **Um serviço novo não arranca:** o Cloud Run mantém a revisão anterior a servir. Ver o registo da revisão que falhou; o motivo
  habitual é o segredo do passo 2 sem versão ou com um carácter a mais.
- **Voltar atrás num serviço:** Cloud Run, o serviço, _Revisions_, mandar 100 % do tráfego para a anterior.
- **Migrações:** só andam para a frente. A `0021` não se desfaz depois de existirem disputas `du_`.
- **Desfazer o segredo:** desativar a versão no Secret Manager (`gcloud secrets versions disable`); não a apagar.

## No fim da vida da nuvem

`terraform destroy` não apaga o segredo `redis-url-load`, que foi criado à mão na consola, nem a segunda base do Upstash: apagam-se
à mão. O README deve dizer que a nuvem foi aplicada, medida e desligada, com o lugar para a ligação do vídeo.
