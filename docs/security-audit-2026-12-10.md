# Auditoria de segurança final (2026-12-10)

Auditoria pedida pelo dono, com os cinco pontos de uma checklist que ele escolheu: **segredos, autenticação, base de dados,
inputs, rate limiting**. Em português porque é um documento para o dono; o modelo de ameaças (`docs/threat-model.md`) continua a ser
a referência técnica e fica por atualizar nos pontos que cada achado indica.

Tudo foi feito **só em leitura**, contra o código do `main` (`5276996`), a pilha local (as imagens foram reconstruídas a partir do `main` de 2026-12-10, com a PR 87) e o GitHub. **Nenhum pedido tocou na nuvem**: as sondas e os testes de base de dados são da pilha local, onde o dono da base de dados é superutilizador. Não se aplicou nada na nuvem e
não se mudou nenhuma configuração.

## Resumo

| Ponto            | Resultado                                                                                    | Achados                   |
| ---------------- | -------------------------------------------------------------------------------------------- | ------------------------- |
| 1. Segredos      | Código, histórico e ficheiros rastreados **limpos**. Lacuna só de configuração do GitHub.    | S1                        |
| 2. Autenticação  | Nenhuma rota acessível sem login. Lacunas: política de palavras-passe e duração das sessões. | A1, A2, A3                |
| 3. Base de dados | **Nenhuma fuga** entre inquilinos nem entre pessoas, nos testes ao vivo **na base local**.   | D1, D2, D3 (informativos) |
| 4. Inputs        | Sem SQL injection, XSS, upload nem SSRF encontrados.                                         | I1, I2 (informativos)     |
| 5. Rate limiting | A rota de IA custa dinheiro sem teto diário.                                                 | R1, R2, R3                |

**Os dois achados que mais importam**, ambos de severidade média: **R1** (a IA pode gastar dinheiro depressa, sem teto diário, se alguém usar uma conta com sessão válida) e **A1** (uma sessão roubada vale até alguém terminar a sessão, o que agrava o R1). Corrigir os dois **reduz** muito esse cenário, mas não o fecha: um teto diário limita o gasto por conta e por comerciante, não o total de quem convida várias contas, e depende do Redis.

## O que foi verificado e como

### 1. Segredos

Objetivos do ponto: chaves escondidas no código, `.env` em commits, segredos no histórico do Git.

- **Histórico completo:** 266 commits em todas as branches, procurados 14 padrões em todas as linhas adicionadas (chaves do Stripe
  de teste e reais, segredos de webhook, chaves secretas do Supabase, JWT, blocos de chave privada, chaves da AWS, da Google e do
  GitHub, tokens do Slack, URLs com palavra-passe, JSON de contas de serviço, atribuições genéricas `password=`/`token=`).
  **Zero chaves reais.** Os acertos são todos fictícios e foram lidos um a um: constantes de testes (`sb_secret_unit_test_key_…`,
  `whsec_unit_test_secret`), um JWT de uma versão antiga de um teste (decodificado: `{"role":"service_role"}` com a "assinatura" a
  ser a palavra literal `signature`, logo nunca foi uma chave) e palavras-passe de um Postgres descartável num script local
  (`load-tests/cloud/check-seed-local.sh`), que não aparecem no Terraform nem nos workflows.
- **Ficheiros que nunca deviam entrar:** nenhum `.env`, `.tfvars`, `.tfstate`, `.tfplan`, `.pem` ou `.key` foi alguma vez adicionado
  em qualquer commit. Rastreados hoje: `.env.example` (valores vazios) e `example.tfvars` (marcadores como `000000-000000-000000`).
- **Regras de exclusão:** `.gitignore` cobre `.env*`, `*.tfvars`, `*.tfstate*`, `*.tfplan`; o `.dockerignore` exclui `.env`, `.git`,
  `infra` e `docs`; nenhum Dockerfile tem `ARG`/`ENV` com aspeto de segredo.
- **O que chega ao browser:** só `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, que são públicos por desenho;
  nenhum _client component_ lê variáveis de segredo e os módulos sensíveis usam `server-only`.
- **CI:** o gitleaks corre com histórico completo (`fetch-depth: 0`).

### 2. Autenticação

- **Rotas sem login (o que o vídeo pede):** as **51 rotas** da API (contadas no código e sondadas todas ao vivo) respondem **401** sem
  token, com um token inventado e com um token `alg: none` sem assinatura. Só o `/healthz` é público. O worker responde 401 nas
  6 tarefas; o receiver do Stripe responde 400 a assinaturas em falta ou falsas; o serviço de agentes responde 401 a um corpo
  válido sem token; as 24 páginas e rotas protegidas do dashboard e os três CSV redirecionam para `/login`.
- **Estrutura:** a verificação do token é um hook sobre todo o grupo `/v1`, por isso uma rota nova não a pode esquecer.
- **Validação do token:** só `ES256` e `RS256` (contra _algorithm confusion_), emissor e audiência fixos, `exp` e `sub` obrigatórios,
  tolerância de 5 s.
- **Cookies da sessão:** `httpOnly`, `SameSite=Lax`, `Secure` em produção, nos dois sítios que os escrevem (o ajudante em
  `lib/supabase/server.ts` e `lib/supabase/middleware.ts`, que renova a sessão).
- **Autorização:** o modelo de permissões é um `Record<Permission, Role[]>` e o `withMerchantContext` **não compila sem uma
  `Permission`**; as 51 rotas usam esse ajudante ou o `withUserContext` (contagem por ficheiro). As ações perigosas pedem um segundo
  fator verificado há menos de 5 minutos.

### 3. Base de dados

Inventário real da base local (28 tabelas, 3 vistas), depois testes de comportamento como o papel `acme_app`, dentro de transações
desfeitas no fim.

- **RLS:** ligada e **forçada** em 25 das 28 tabelas. As três exceções têm razão: `payment_status_transitions` (tabela fixa de
  transições, só `SELECT`), `schema_migrations` (nenhum papel de serviço lhe acede) e `unlinked_proofs` (RLS ligada mas não
  forçada, escrita só por triggers do dono; o papel da API não tem privilégios).
- **Papéis:** nenhum é superutilizador nem tem `BYPASSRLS`; nenhum tem `TRUNCATE`, `TRIGGER` ou `REFERENCES`; `PUBLIC` não tem nada
  nas tabelas; os privilégios por coluna são mínimos (a API não pode mudar o valor de um pagamento nem o `merchant_id`; o
  `audit_log` só aceita inserções; o receiver só insere 4 colunas e incrementa um contador).
- **Funções `SECURITY DEFINER`:** 14, todas com `search_path = pg_catalog, pg_temp`; as que a API chama diretamente só são
  executáveis pelo dono e pelo `app`.
- **Isolamento, leitura:** como `acme_app`, com o contexto de um comerciante que não é o dono dos dados, e sem comerciante, vê **0
  linhas** em 17 tabelas com `merchant_id` (a 18.ª, `outbox_events`, nem tem privilégio de leitura). Nas tabelas por pessoa
  (consentimentos, termos, códigos de recuperação, convites, membros) vê 0. As vistas de relatórios dão 0 a outro comerciante e o
  papel `acme_reports` não lê as tabelas base.
- **Isolamento, escrita:** 19 tentativas de alterar, apagar ou inserir em nome de outro comerciante (pagamentos, membros, endpoints,
  convites, notificações, revisões, reembolsos, caixa de entrada, chaves de idempotência, registo de auditoria): **todas afetaram 0
  linhas ou foram recusadas**.

### 4. Inputs

- **SQL injection:** das construções de SQL com `${}`, todas interpolam constantes de módulo, um tipo literal de duas opções
  (`send_test_webhook` ou `resend_webhook_delivery`) ou um papel literal; a única com texto vindo de fora é a do Text2SQL, que passa
  pelo guard. **44 em 44** leituras de `body`, `params` e `query` passam por esquema (`parseInput`); o cabeçalho do comerciante é
  validado como UUID e só escolhe entre as pertenças da própria pessoa; o corpo tem um máximo de 64 KiB.
- **Text2SQL:** 41 casos novos contra o guard real (`pg_sleep`, `pg_read_file`, `dblink`, `COPY PROGRAM`, `set_config` para trocar de
  comerciante, CTE recursiva, `query_to_xml`, várias instruções, tabelas fora das vistas...): **35 ataques recusados**; os 6 aceites
  são 2 consultas legítimas e 4 textos que são uma só consulta inofensiva, que se confirmaram inertes embrulhados como o código os
  embrulha. A execução é só de leitura, com um papel que só vê vistas, e limite de 2 s.
- **XSS:** zero `dangerouslySetInnerHTML`, `innerHTML`, `eval` ou `document.write`. O CSP real tem `nonce` e `strict-dynamic`, sem
  `unsafe-inline` nem `unsafe-eval` nos scripts, `object-src 'none'`, `frame-ancestors 'none'`, `form-action 'self'`; mais HSTS,
  `nosniff` e nenhuma pista de `Server` ou `X-Powered-By`. O único link com dados da API (o URL do checkout) só aceita `http(s)` e
  tem `rel="noopener noreferrer"`.
- **Redirecionamento aberto:** o filtro do `next` recusou os 20 truques externos testados (`//`, `/\`, `https://`, `javascript:`,
  `data:`, tabs, quebras de linha, tipos errados).
- **Upload de ficheiros:** não existe nenhum.
- **SSRF (webhooks de saída):** 66 casos contra o validador e o filtro de endereços (metadados `169.254.169.254`, `127.0.0.1` em
  decimal, hexadecimal e octal, IPv4 em IPv6, NAT64, credenciais no URL, portas, protocolos). A verificação do endereço é feita no
  próprio `lookup` da ligação (o _DNS rebinding_ não funciona), não segue redirecionamentos e não guarda a resposta.
- **Server actions do dashboard:** nos 18 ficheiros de _server actions_, os que recebem dados validam-nos (os dois que a heurística
  não reconheceu usam `parseMerchantName` e `confirmsDeletion`).

### 5. Rate limiting

- **Tabela por rota** em `api/rate-limits.ts` (120 pedidos por minuto por utilizador por defeito; 5 a 60 nas rotas sensíveis), e um
  teste que falha se uma rota nova que escreve não tiver orçamento. Receiver: 300 por minuto por endereço, fecha-se com 503 se o
  Redis cair. Webhooks de saída: no máximo 5 endpoints por comerciante (no código e num trigger). Convites: com teto por comerciante
  e por dia.
- **Rotas de IA:** `POST /v1/support/questions` e `/v1/reports/questions`, 10 por minuto por utilizador (ver R1). A rota de suporte só aceita uma pergunta em curso por pessoa **e por instância** da API (um `Set` em memória), cada passo do modelo tem 30 s de prazo e a pergunta pode fazer até 6 passos. **A rota de relatórios não tem essa guarda**: só tem os 10 por minuto.
- **Floods anónimos:** `/altcha/challenge` não tem limite próprio (o modelo de ameaças já o regista, W12); o travão é o teto de **2
  instâncias por serviço** no Cloud Run (o valor por defeito; o `prod.tfvars` não o altera, e a nuvem implantada não foi relida hoje), que limita o custo e transforma um flood em indisponibilidade do login.

### Proteções do GitHub, lidas de volta

Proteção do `main`: os 7 checks obrigatórios, administradores incluídos, sem _force push_, sem apagar o branch, 0 aprovações
exigidas (como o dono decidiu). Ambiente `production`: o dono como revisor e só branches protegidos. `GITHUB_TOKEN` por defeito só de
leitura.

## Achados

Severidade: **média** = deve corrigir-se antes de deixar a nuvem ligada; **baixa** = melhoria; **info** = decisão registada ou
observação.

| ID     | Sev.    | Achado                                                                                                                                                                                                                                                                                                                                                                                                                          | Estado / correção proposta                                                                                                                                                                                                                                                                                                                                         |
| ------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **R1** | Média   | **A IA não tem teto diário** por utilizador nem por comerciante, e a chamada ao modelo não limita os tokens de saída (`generationConfig` só tem `temperature`; o raciocínio do modelo também se paga como saída). O único travão de custo é um alerta de orçamento (50 por mês na moeda do `prod.tfvars`, que é `EUR`; o valor é o por defeito, e só avisa, não corta). Estimativa abaixo.                                      | **Aberto.** Teto diário por utilizador e por comerciante (contadores no Redis, a recusar se o Redis falhar), `maxOutputTokens`, registo de `usageMetadata` para medir; e, do lado do dono, baixar a quota do Vertex AI na consola.                                                                                                                                 |
| **A1** | Média   | **Sem validade máxima nem por inatividade da sessão** na aplicação. Segundo o que sei da documentação do Supabase (não o li nesta auditoria), o plano gratuito não tem _time-box_ nem tempo de inatividade, e o dono tem de confirmar o seu plano; se for assim, um cookie de sessão roubado serve até alguém terminar a sessão. O _step-up_ de 5 minutos protege as ações perigosas, mas não a leitura nem as perguntas de IA. | **Aberto.** Idade máxima da sessão imposta pela aplicação (o token traz a hora do login em `amr`, que já se usa no step-up), com ADR e testes. **Cuidado:** a entrada `password` pode não existir numa sessão iniciada por um link de e-mail (convite, recuperação), e um token renovado mantém o `amr` original; a regra tem de decidir o que fazer nesses casos. |
| **A2** | Média   | **A política de palavras-passe do projeto Supabase nunca foi lida.** O dashboard exige 12 caracteres, mas a chave publicável é pública e quem tem sessão pode chamar o Supabase diretamente; o mínimo efetivo é o do projeto. O modelo de ameaças já admite que não foi examinado.                                                                                                                                              | **Do dono:** ler e fixar o mínimo (12 ou mais) e os requisitos de caracteres em Authentication; ler também a duração do JWT e se há _time-box_.                                                                                                                                                                                                                    |
| **S1** | Média   | **O GitHub tem desligados o secret scanning, a push protection e as atualizações de segurança do Dependabot**, num repositório público. A CI deteta segredos depois do push; a push protection bloqueia-os antes.                                                                                                                                                                                                               | **Aberto, precisa de autorização do dono** (é uma definição de segurança do repositório).                                                                                                                                                                                                                                                                          |
| R2     | Baixa   | O limite por utilizador **falha aberto** quando o Redis cai (decisão registada), o que inclui as rotas de IA; "uma pergunta de cada vez" é um `Set` em memória por instância e **só existe na rota de suporte**, não na de relatórios.                                                                                                                                                                                          | Aberto. Fazer as rotas de IA falharem fechadas, no mesmo trabalho do R1.                                                                                                                                                                                                                                                                                           |
| R3     | Info    | `/altcha/challenge` e o receiver estão expostos a floods anónimos; o travão é `max_instances = 2`. Um flood esgota capacidade, não gasta a fatura. O Redis gratuito (500 000 comandos por mês) é partilhado com o login, que se recusa se o Redis falhar.                                                                                                                                                                       | Aceite (W12, H4).                                                                                                                                                                                                                                                                                                                                                  |
| A3     | Baixa   | O serviço de agentes só exige o seu token fora da nuvem; na nuvem a proteção é o IAM do Cloud Run (que o modelo de ameaças leu a 2026-12-06 e que não reli hoje). Além disso a validação do corpo corre antes da do token (422 em vez de 401).                                                                                                                                                                                  | Aberto, defesa em profundidade: exigir o token também na nuvem.                                                                                                                                                                                                                                                                                                    |
| D1     | Info    | Todos os papéis têm o privilégio `TEMP` por defeito. Não verifiquei se algum serviço usa tabelas temporárias.                                                                                                                                                                                                                                                                                                                   | Opcional: `REVOKE TEMP`.                                                                                                                                                                                                                                                                                                                                           |
| D2     | Info    | A política de `INSERT` de `payouts` é uma segunda barreira atrás do trigger do saldo, e nenhum teste a mostra a funcionar sozinha (já registado em TB14).                                                                                                                                                                                                                                                                       | Aceite.                                                                                                                                                                                                                                                                                                                                                            |
| D3     | Info    | Na base local o dono (`acme`) é superutilizador; no Cloud SQL o `migrator` está em `cloudsqlsuperuser`, sem `BYPASSRLS`. A primeira migração lá ainda não correu.                                                                                                                                                                                                                                                               | Ver o runbook.                                                                                                                                                                                                                                                                                                                                                     |
| I1     | Info    | O validador de URLs aceita qualquer porta a partir de 1024 (e a 443), como desenho; o servidor só liga a endereços públicos.                                                                                                                                                                                                                                                                                                    | Aceite.                                                                                                                                                                                                                                                                                                                                                            |
| I2     | Info    | `harden()` (opções dos cookies) está duplicada em dois módulos.                                                                                                                                                                                                                                                                                                                                                                 | Opcional (DRY).                                                                                                                                                                                                                                                                                                                                                    |
| O1     | Do dono | A palavra-passe da conta de teste foi escrita num chat a 2026-12-05.                                                                                                                                                                                                                                                                                                                                                            | **Não verificável por mim.** Mudar, se ainda não mudaste.                                                                                                                                                                                                                                                                                                          |
| X1     | Info    | O contentor `stripe-listen` guarda a chave de teste do Stripe no seu ambiente, na máquina local.                                                                                                                                                                                                                                                                                                                                | Aceite (só modo de teste).                                                                                                                                                                                                                                                                                                                                         |

## Estado dos achados em 2026-12-11

| ID         | Estado                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Onde                      |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| R1         | **Corrigido.** Teto diário por pessoa e por comerciante no Redis, a recusar se o Redis cair, uma pergunta de cada vez nas duas rotas, `maxOutputTokens` e registo das contagens. Não foi corrido contra o Vertex real.                                                                                                                                                                                                                                                                                                            | PR 95, ADR 0046           |
| A1         | **Corrigido e visto com um login real** (uma renovação do token manteve a hora do login).                                                                                                                                                                                                                                                                                                                                                                                                                                         | PR 97, ADR 0047           |
| A2         | **Lido pelo dono e fixado.** Mínimo de 12 e requisitos completos; as definições de sessão são do plano Pro e estão desligadas (o limite da API cobre); magic links e OTP por e-mail desligados.                                                                                                                                                                                                                                                                                                                                   | `docs/threat-model.md` S1 |
| S1         | **Corrigido.** Secret scanning, push protection, alertas e atualizações de segurança do Dependabot ligados e lidos de volta.                                                                                                                                                                                                                                                                                                                                                                                                      | repositório               |
| R2         | **Corrigido para as rotas de IA** pelo R1 (recusam se o Redis cair). O limite geral por minuto continua a falhar aberto nas outras rotas, por decisão (ADR 0014).                                                                                                                                                                                                                                                                                                                                                                 | ADR 0046                  |
| R3         | Aceite.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | W12, H4                   |
| A3         | **Corrigido na parte do token:** o serviço de agentes confere o token **antes** de validar o corpo contra o esquema (401, não 422, para um corpo bem formado e de formato errado; JSON malformado continua a dar 422, porque o FastAPI lê o JSON primeiro). Na nuvem o token não existe e só o IAM protege o serviço. Exigir também o token do Google dentro do serviço, na nuvem, **não foi feito**: pediria uma biblioteca nova, e a proteção é o IAM do Cloud Run, que foi lido a 2026-12-11 e só deixa a conta da API chamar. | `threat-model.md` G3      |
| D1         | **Aceite.** Nenhum código cria tabelas temporárias, e a migração correria no Cloud SQL real para um ganho pequeno.                                                                                                                                                                                                                                                                                                                                                                                                                |                           |
| D2, D3, I1 | Aceites ou tratados no runbook; D3 foi visto: a primeira migração no Cloud SQL correu a 2026-12-11 sem erro.                                                                                                                                                                                                                                                                                                                                                                                                                      | `docs/deploy-runbook.md`  |

## Estimativa de custo da IA (R1) — não medida

Preços lidos hoje na página oficial do Vertex AI para o **Gemini 3.5 Flash** fora da região `global` (o projeto chama o modelo em
`europe-west3`): entrada **1,65 USD** e saída (resposta **e raciocínio**) **9,90 USD**, por milhão de tokens. Os números que se seguem
usam **hipóteses minhas, que não foram medidas**: 3 000 tokens de entrada e 1 000 de saída por chamada ao modelo, o que dá cerca de
0,015 USD por chamada.

- Uma pergunta ao **Ask the data** é 1 chamada: cerca de 0,015 USD. A 10 por minuto, 24 horas: **cerca de 215 USD por dia**.
- Uma pergunta ao **assistente de suporte** faz de 1 a 6 chamadas: com 3, cerca de 0,045 USD. Só chega aos 10 por minuto (cerca de 640 USD por dia) se cada pergunta, de ponta a ponta, demorar uns 6 segundos ou menos, porque a rota só aceita uma em curso por pessoa e por instância; com respostas mais lentas fica abaixo disso, e com 6 chamadas por pergunta o gasto por pergunta dobra.
- Isto é por **conta**, e o limite por conta falha aberto se o Redis cair (R2). Para acontecer é preciso uma conta com sessão válida: não há registo aberto, mas qualquer dono ou administrador pode convidar até 20 pessoas por dia, e cada convidada pode criar o seu comerciante (A5), por isso o caminho não é só um _insider_ ou uma sessão roubada (A1). O tamanho do crédito da Google não foi lido, e por isso este relatório não diz em quanto tempo ele se esgotaria.

A ordem de grandeza (centenas de dólares por dia por conta, se o limite de 10 por minuto for atingido) é o que importa, e o número exato depende de tokens por chamada que o código ainda não regista. **Isto não é um pior caso**: o passo do suporte reenvia um contexto que cresce a cada passo, e o raciocínio do modelo não tem teto, por isso os tokens reais podem ser mais do que as hipóteses. **Registar o `usageMetadata` do Vertex é parte da correção**, para trocar a hipótese por uma
medida.

## O que não foi examinado

- **Definições do projeto Supabase** (política de palavras-passe, duração dos tokens, _time-box_, MFA, plano): precisam do login do
  dono. O modelo de ameaças regista as que foram lidas a 2026-12-03.
- **A nuvem tal como está implantada** (IAM real, Secret Manager, Pub/Sub, BigQuery). O `terraform plan` de hoje mostra apenas a
  diferença para o código.
- **Os cookies numa sessão real do navegador** (as _flags_ lidas no DevTools): foram lidas no código e nos cabeçalhos do servidor,
  não numa sessão iniciada.
- **A matriz de papéis com tokens reais.** Está coberta pelos testes do projeto, que não voltei a correr com credenciais.
- **Dependências com vulnerabilidades conhecidas:** o gate de auditoria da CI cobre-as; não o voltei a correr.
- **Carga e negação de serviço** para além das medições de 2026-12-07.
- **Ataques com uma sessão válida** (escalada de papel, contornar o segundo fator): fora do âmbito desta auditoria só em leitura.
- **CSRF e origem das _server actions_ do Next.js**, e a configuração de CORS: não os examinei.
- **Fuga por mensagens de erro e por registos** (um URL do Redis ou um segredo num log): só olhei para o ajudante de erros do projeto, não fiz uma varredura dos registos.
- **Controlos específicos do Stripe** (a recusa de chaves reais e de eventos em modo real, a guarda e a rotação do segredo do webhook) e **a assinatura e a guarda do segredo dos webhooks de saída**: não os reexaminei.
- **O resultado da análise de imagens** da CI e uma **revisão do IAM** do Terraform.
- **Privacidade dos dados enviados ao Vertex** (G6 e G7 do modelo de ameaças): tem a ver com a IA e não foi reexaminada.

## Como repetir

Os _scripts_ foram descartáveis. Em resumo: um _scan_ de padrões sobre `git log --all -p`; uma sonda HTTP a cada rota; consultas
a `pg_class`, `pg_policy`, `information_schema.column_privileges` e `pg_proc`; um bloco `DO` como `acme_app` dentro de uma transação
desfeita; e os módulos `sql-guard`, `redirect`, `endpoint-url` e `address-guard` importados diretamente pelo Node 24.
