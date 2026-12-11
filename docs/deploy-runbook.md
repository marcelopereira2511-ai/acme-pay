# Runbook: levar o `main` para a nuvem

Para o dono do projeto, em português. A nuvem já foi criada a 2026-12-04 e corre código de há uma semana; este runbook põe-na
ao nível do `main` (PR 87). Não substitui `infra/terraform/README.md` (os dez passos do primeiro apply).

Os passos marcados **(dono)** mexem na conta Google Cloud ou no Stripe/Supabase e são teus. **Executado a 2026-12-11** (ver "O que aconteceu a 2026-12-11" no fim); os comandos abaixo já têm as correções que essa execução obrigou a fazer.

## O que foi verificado antes (2026-12-10)

- `terraform plan -var-file=prod.tfvars` (só leitura, sem bloqueio do estado): **7 a criar, 3 a alterar, 0 a destruir**.
  - Criar: as tarefas agendadas `deliveries` e `emails` do worker, o segredo `webhook-signing-key` com as duas permissões de leitura,
    e o alerta `member_removed` (métrica e política).
  - Alterar: `api` e `worker` ganham `WEBHOOK_SIGNING_KEY` (lida desse segredo, versão `latest`); `web` perde
    `SECRETS_REFRESHED_AT` e ganha `SITE_URL`.
- Um `plan` só com os alvos do passo 3 (o segredo e os três serviços) dá **3 a criar e 3 a alterar**, e a sintaxe do PowerShell
  abaixo foi testada nesse `plan`.
- A revisão da migração `0021` correu as migrações `0001` a `0021` como dono **sem superutilizador** num Postgres descartável, sem
  erro. No Cloud SQL o `migrator` está em `cloudsqlsuperuser`, que não é igual: a primeira aplicação lá é o teste que falta para as
  migrações `0012`, `0013`, `0018` e `0019` (as políticas do dono).
- A CI do `main` está verde; os quatro contentores são construídos pelo próprio workflow `deploy`.

## A ordem importa, por duas razões

1. Um serviço do Cloud Run que lê um segredo **sem nenhuma versão** não arranca: o segredo e o seu valor vêm primeiro.
2. A imagem nova da `api` e do `worker` **exige** a variável `WEBHOOK_SIGNING_KEY` ao arrancar na nuvem
   (`requireWebhookSigningKeyInCloud`, sem valor por defeito), e a `api` exige também `SESSION_MAX_AGE_SECONDS`
   (`requireSessionMaxAgeInCloud`, ADR 0047: a duração máxima de um início de sessão, 43200 segundos por defeito no Terraform, na
   variável `session_max_age_seconds`). Os serviços atuais não as têm até o Terraform as pôr. Se o workflow
   `deploy` correr antes, `gcloud run deploy acme-pay-api` cria uma revisão que crasha, o ciclo pára aí com as migrações já aplicadas
   e os outros serviços por trocar. Por isso a variável é ligada **antes** do deploy (passo 3) e as tarefas agendadas **depois**
   (passo 5).

### 1. Criar o segredo **(dono)**

O `terraform` não está no PATH: usar o caminho completo, em `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Hashicorp.Terraform_*\terraform.exe`.

```powershell
cd infra/terraform
terraform apply "-var-file=prod.tfvars" "-target=module.secrets"
```

Deve mostrar só o segredo `webhook-signing-key` e as suas permissões a criar (3 recursos).

### 2. Dar-lhe um valor **(dono)**

A chave tem de ser **base64 canónico de pelo menos 32 bytes, sem nenhum carácter a mais**. Um `\n` no fim faz o serviço recusar
arrancar. Por isso não se cria com `echo` nem com um pipe do PowerShell: gera-se, copia-se e cola-se na consola.

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); Set-Clipboard -Value ([Convert]::ToBase64String($b)); Remove-Variable b
```

Depois: Google Cloud, Security, Secret Manager, `webhook-signing-key`, **New version**, colar (Ctrl+V), guardar, e **confirmar que a tabela de versões mostra a versão 1** (a 2026-12-11 o console não a criou e nada o avisou). O comando antigo (`GetBytes(32)` estático) não existe no PowerShell 5.1. Não colar o valor em
mais lado nenhum e não o mostrar no chat. Logo a seguir, limpar a área de transferência:

```powershell
Set-Clipboard -Value $null
```

(Se o histórico do Windows, Win+V, estiver ligado, apagar também o item dessa lista.)

**Se o console não criar a versão**, usar o `gcloud` com um ficheiro temporário **sem quebra de linha** (um pipe do PowerShell acrescenta uma, e o serviço recusa a chave). Não imprime nada:

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); $f = Join-Path $env:TEMP "wsk.tmp"; [IO.File]::WriteAllText($f, [Convert]::ToBase64String($b)); Remove-Variable b
& "$env:LOCALAPPDATA\Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd" secrets versions add webhook-signing-key --data-file=$f --project=project-72ad75dc-f22b-4415-93b
Remove-Item $f -Force; Remove-Variable f
```

Confirmar, só com leitura, que existe a versão 1 `enabled` antes do passo 3 (`gcloud secrets versions list webhook-signing-key`).

### 3. Ligar a variável aos serviços **(dono)**

```powershell
terraform plan "-var-file=prod.tfvars" '-target=module.service[\"api\"]' '-target=module.service[\"worker\"]' '-target=module.service[\"web\"]'
terraform apply "-var-file=prod.tfvars" '-target=module.service[\"api\"]' '-target=module.service[\"worker\"]' '-target=module.service[\"web\"]'
```

**Só com o segredo já com versão.** O `plan` deve mostrar **0 a criar e 3 a alterar** (`api`, `worker`, `web`). A `api` ganha duas variáveis, `WEBHOOK_SIGNING_KEY` e
`SESSION_MAX_AGE_SECONDS`. O Terraform não toca na imagem nem no tráfego destes
serviços (`ignore_changes` em `modules/cloud_run/main.tf`): só cria revisões novas da imagem antiga com a variável a mais, que
ela ignora.

Se o `apply` correu **antes** de o segredo ter versão, `api` e `worker` falham (`Secret ... versions/latest was not found`), mas o Terraform
já guardou a configuração nova: o `plan` seguinte diz "No changes" e **não cria a revisão que falta**. Os serviços continuam nas revisões
antigas (nada fica fora do ar). Depois de dar valor ao segredo, criar a revisão com a imagem atual (a imagem está em `ignore_changes`, por
isso não há desvio no Terraform), uma de cada vez, e esperar `serving 100 percent`:

```powershell
& "$env:LOCALAPPDATA\Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd" run services update acme-pay-api --region=europe-west4 --project=project-72ad75dc-f22b-4415-93b --image=<a imagem atual do serviço>
```

### 4. Correr o workflow `deploy` **(dono)**

GitHub, o repositório, Actions, `deploy`, _Run workflow_ no `main`; depois abrir a execução, _Review deployments_ e aprovar
`production`. O workflow constrói as quatro imagens, **corre as migrações** (`acme-pay-migrate`) e só depois troca os serviços.

- Se a migração falhar, **os serviços não são trocados** e ficam como estão. Ler o registo do job `acme-pay-migrate` e parar; não
  se repete às cegas.
- O `main` traz as migrações `0011` a `0021`.

### 5. Aplicar o resto do Terraform **(dono)**

```powershell
terraform plan "-var-file=prod.tfvars"   # deve mostrar 4 a criar (2 tarefas, a métrica e a política do alerta) e 0 a alterar
terraform apply "-var-file=prod.tfvars"
```

As tarefas agendadas `deliveries` e `emails` correm **todos os minutos**; só devem existir depois de o worker novo estar no ar
(passo 4), senão chamam uma rota que a versão antiga não tem.

**Custo.** O Cloud Scheduler tem um número de tarefas gratuitas por conta e cobra o resto. A nuvem já tem cinco tarefas
(`inbox`, `outbox`, `reconcile`, `retention` e o gatilho do dbt), por isso estas duas somam-se às que já são pagas. É pouco, e sai
do crédito de 90 dias, mas **o preço não foi confirmado**: vê-o na página de preços da Google antes de contar com um número, dada a
regra de custo zero.

### 6. Stripe **(dono)**

O endpoint de webhooks que criaste no Stripe foi feito com os 7 tipos de então. O worker trata agora mais cinco, e **sem isto as
disputas nunca chegam à nuvem**. Workbench, Webhooks, o destino "Acme", _Edit destination_, acrescentar:

`charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`,
`charge.dispute.funds_reinstated`.

A lista completa de eventos a receber é:

`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
`checkout.session.expired`, `refund.created`, `refund.updated`, `refund.failed` e os cinco acima.

Na nuvem `STRIPE_API_BASE_URL` **não se define** (a API usa sempre o sandbox do Stripe).

### 7. Supabase e o teu comerciante **(dono)**

- Authentication, URL Configuration: acrescentar o endereço do dashboard aos _Redirect URLs_. O CLAUDE.md regista
  `https://acme-pay-web-58049258118.europe-west4.run.app`, e o `plan` põe um endereço em `SITE_URL`: confirma que coincidem. É
  preciso para os links por e-mail (repor a palavra-passe, convites); o login por palavra-passe não depende disto.
- O registo na base da nuvem **não precisa de SQL**, mas tem passos: entrar com a tua conta; **aceitar os termos** (`/terms`, o
  `/no-merchant` leva lá primeiro e a API recusa criar o comerciante antes); se a conta ainda não tem autenticador, a aplicação
  manda configurá-lo (a tua já tem). Depois, em `/no-merchant`, criar o teu comerciante: ficas dono dele (A5). A base está vazia.

## Verificar que ficou bem

1. Os serviços respondem: `/healthz` da web (200); a API sem token dá 401; o receiver com assinatura errada dá 400.
2. No Cloud Run, a revisão mais recente de `api`, `worker` e `web` está `Ready` (se `api` ou `worker` não arrancam, ver primeiro o
   valor do segredo do passo 2 e se o passo 3 foi feito antes do deploy).
3. O job `acme-pay-migrate` terminou com sucesso e a tabela `disputes` existe.
4. O Cloud Scheduler mostra `deliveries` e `emails` com a última execução a 200.
5. Fazer login, aceitar os termos, criar o comerciante, criar um pagamento de 12,00 € e pagá-lo com o cartão de teste. Deve ficar
   `Paid` em segundos (o webhook chegou). Depois seguir `docs/guided-tour.md`.

## Se correr mal

- **Um serviço novo não arranca:** o Cloud Run mantém a revisão anterior a servir. Ver o registo da revisão que falhou; o motivo
  habitual é o segredo do passo 2 sem versão, com um carácter a mais, ou a variável do passo 3 por ligar.
- **Voltar atrás num serviço:** Cloud Run, o serviço, _Revisions_, mandar 100 % do tráfego para a anterior.
- **Migrações:** só andam para a frente. A `0021` não se desfaz depois de existirem disputas `du_`.
- **A chave de assinatura não se roda nem se desativa depois de existirem endpoints:** os segredos que o dashboard já mostrou
  derivam dela (ADR 0041), e uma chave diferente invalida-os todos; desativar a única versão impede a `api` e o `worker` de
  arrancarem na revisão seguinte. Se o valor estiver errado **antes** de haver endpoints, cria-se uma versão nova com o valor certo
  e desativa-se a errada (`gcloud secrets versions disable <versão> --secret=webhook-signing-key`).

## No fim da vida da nuvem

`terraform destroy` não apaga o segredo `redis-url-load`, que foi criado à mão na consola, nem a segunda base do Upstash: apagam-se
à mão. O README deve dizer que a nuvem foi aplicada, medida e desligada, com o lugar para a ligação do vídeo.

## O que aconteceu a 2026-12-11

Tudo executado, na ordem do runbook, com o dono a correr os comandos e o Claude a verificar só com leituras:

1. `module.secrets` aplicado (3 recursos). O valor do segredo **não** foi criado pelo console (a tabela de versões ficou vazia, sem erro visível); foi criado com o `gcloud` e um ficheiro temporário, e confirmado em memória como base64 canónico de 32 bytes.
2. O primeiro `apply` dos três serviços correu **antes** de o segredo ter versão: `web` atualizou, `api` e `worker` falharam e ficaram nas revisões antigas. Depois do valor, o `plan` dizia "No changes" e as revisões foram criadas com `gcloud run services update --image=<a atual>`.
3. Workflow `deploy` (5 min 20 s, todos os passos verdes): as cinco imagens da `3978a79`; `acme-pay-migrate` aplicou as migrações `0011` a `0021` com o `migrator` do Cloud SQL, **a primeira vez que as políticas de dono das `0012`, `0013`, `0018` e `0019` correram numa nuvem real: sem erro** (e `POST /v1/merchants` respondeu 201, a prova de `create_first_merchant`).
4. `terraform apply` completo (4 recursos): as tarefas `deliveries` e `emails` correm todos os minutos e o worker responde 200.
5. Stripe: os cinco `charge.dispute.*` acrescentados (12 eventos). Supabase: o endereço do dashboard nos _Redirect URLs_. O dono aceitou os termos e criou o comerciante.
6. Primeiro pagamento de teste na nuvem (12,00 €, cartão `4242`): ficou `Paid`; o receptor respondeu 200 ao webhook do Stripe e nenhum serviço registou erros.

**Não verificado:** disputas, reembolsos e pagamentos em falha na nuvem; o URL do receptor e do worker mostram que as tarefas correm, não que o conteúdo de `/v1/webhook-endpoints` ou das notificações funcione de ponta a ponta.
