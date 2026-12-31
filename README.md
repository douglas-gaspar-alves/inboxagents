# InboxAgents

[![CI](https://github.com/douglas-gaspar-alves/inboxagents/actions/workflows/ci.yml/badge.svg)](https://github.com/douglas-gaspar-alves/inboxagents/actions/workflows/ci.yml)
[![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-blue)](LICENSE)

CLI em TypeScript para instalar a infraestrutura de um backend de e-mail na Cloudflare. O projeto usa um Worker com domínio HTTPS protegido por Cloudflare Access, banco D1, Workers KV, uma fila de eventos, Email Routing de entrada e Email Sending pelo binding do Worker. Todo o processamento remoto roda na Cloudflare.

**Versão 0.9.0 · experimental.** As nove fases cobrem o instalador, o provisionamento, o roteamento de entrada, a caixa postal, o envio transacional, a API versionada, o MCP e os controles operacionais. O Worker expõe `GET /health`, a API `/v1` e o endpoint MCP `/mcp`. O envio usa o binding da Cloudflare. O instalador não configura SMTP.

Veja as [80 tarefas e a validação remota pendente](ROADMAP.md). Para contribuir, leia o [guia de contribuição](CONTRIBUTING.md).

## Testar sem uma conta

Use npm e uma versão atual do Node.js 22 ou 24, conforme `engines` no `package.json`. O npm instala o [Cloudflare CLI](https://developers.cloudflare.com/cf/get-started/) como dependência local, sem substituir o `cf` global.

```bash
git clone https://github.com/douglas-gaspar-alves/inboxagents.git
cd inboxagents
npm ci
npm run build
node dist/cli/index.js plan --offline --domain example.org --allow-email admin@example.org
```

Esse exemplo calcula um plano para uma instalação nova e roda `cf deploy --prebuilt --dry-run` em um diretório temporário. A simulação usa identificadores fictícios, dispensa login e não cria recursos. A existência do domínio, as permissões e os conflitos só são verificados no plano conectado.

Para disponibilizar o comando `inboxagents` no terminal durante o desenvolvimento, use `npm link` após o build. Também é possível substituir `inboxagents` por `node dist/cli/index.js` em todos os exemplos. A distribuição atual é pelo código do repositório.

### Instalar em outra máquina

Depois do build, `npm pack` gera `inboxagents-0.9.0.tgz`. Copie o arquivo para o agente de destino, com Node.js e npm disponíveis, e execute:

```bash
npm install -g ./inboxagents-0.9.0.tgz
inboxagents install-cf
inboxagents plan --offline --domain example.org --allow-email admin@example.org --json
```

No pacote, o primeiro comando conectado também prepara o `cf` automaticamente. A instalação usa `npm ci --ignore-scripts` com versões fixadas em `tools/cf/` e um diretório privado em `~/.inboxagents/tools/`. O modo `--offline` exige que essa preparação já tenha ocorrido e nunca inicia um download. O executável `cf` global permanece intacto.

## Instalar em uma conta Cloudflare

Você precisará de uma zona ativa, um subdomínio HTTPS livre, [Zero Trust configurado](https://developers.cloudflare.com/cloudflare-one/setup/) e uma forma de login no Access para o e-mail escolhido. Use primeiro um domínio de testes. A validação automatizada da versão 0.9.0 usa simulação das operações remotas.

Na Fase 04, o Email Routing é configurado no domínio raiz da zona. O endereço principal padrão é `inbox@<zona>`; altere com `--mail-address`. O plano confere MX, SPF e DKIM e para diante de registros ou regras de outro provedor ou Worker, sem substituí-los. Um SPF existente precisa ser combinado manualmente para incluir `include:_spf.mx.cloudflare.net`. Para manter apenas a infraestrutura das fases anteriores, use `--no-email-routing`.

Na Fase 06, com o roteamento ligado, o domínio raiz também é onboardado no Email Sending por padrão. Isso cria os registros em `cf-bounce.<domínio>` e o DKIM `cf-bounce._domainkey`; se não houver DMARC, a Cloudflare acrescenta `_dmarc.<domínio>` com `p=reject`. Um DMARC existente é mantido. Conflitos de MX/SPF/DKIM/DMARC bloqueiam o plano. Para não ativar o envio, use `--no-email-sending`; para trocar o remetente permitido, use `--send-address`.

```bash
inboxagents doctor
inboxagents login
inboxagents accounts
inboxagents domains --account ID_DA_CONTA
```

O login interativo é feito pelo próprio `cf`. Em um terminal remoto, use `inboxagents login --no-browser`. Para automação, use a [autenticação de CI do cf](https://developers.cloudflare.com/cf/ci/) com credenciais injetadas pelo ambiente seguro. Nunca forneça tokens como argumentos. A CLI trabalha em diretório temporário: use o perfil padrão do `cf` ou a autenticação do ambiente.

Revise antes de aplicar:

```bash
inboxagents plan --account ID_DA_CONTA --domain example.org --allow-email admin@example.org
inboxagents setup --account ID_DA_CONTA --domain example.org --allow-email admin@example.org
inboxagents status --account ID_DA_CONTA --domain example.org --allow-email admin@example.org
```

O `setup` interativo também permite escolher a conta e a zona e pede que você digite o hostname antes de realizar mudanças. O padrão é `inbox.<zona>`. Altere com `--hostname` e use `--name` para distinguir instalações na mesma conta. Repita essas opções nos comandos seguintes. Reserve um hostname exclusivo e evite alterações simultâneas por outros sistemas: a consulta de DNS e o deploy são operações separadas.

Para receber também os endereços não listados no domínio raiz, adicione `--catch-all`. Essa é uma alteração ampla e só deve ser usada em um domínio dedicado ao InboxAgents. Sem a opção, apenas o endereço principal (e suas variações com `+detalhe`) é entregue ao Worker.

| Comando ou opção            | Comportamento                                                                                              |
| --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `doctor`                    | Informa plataforma, versões, estado da autenticação e escopos ausentes quando disponíveis.                 |
| `install-cf`                | Prepara e verifica o CLI oficial no agente, sem autenticar nem alterar a conta.                            |
| `plan` ou `setup --dry-run` | Consulta recursos, confere o histórico de migrations e simula o deploy.                                    |
| `plan --offline`            | Simula uma instalação nova sem consultar a conta ou o estado local.                                        |
| `setup` ou `deploy`         | Aplica o plano e confirma os recursos na Cloudflare.                                                       |
| `status`                    | Confere o estado remoto e testa o HTTPS sem enviar credenciais.                                            |
| `--json`                    | Desativa perguntas. Sucesso em stdout, erro em stderr com código de saída diferente de zero.               |
| `--yes`                     | Autoriza `setup` ou `deploy` sem confirmação. Requer `--account`, `--domain` e `--allow-email` explícitos. |
| `--mail-address ENDEREÇO`   | Endereço principal recebido pelo Worker. O padrão é `inbox@<domínio>`.                                     |
| `--catch-all`               | Rota `*@<domínio raiz>` para o Worker; exige revisão explícita do plano.                                   |
| `--no-email-routing`        | Pula MX/SPF/DKIM, regras de e-mail e o trigger de entrada nesta instalação.                                |
| `--send-address ENDEREÇO`   | Único remetente permitido no binding de envio. O padrão é o endereço da caixa principal.                   |
| `--no-email-sending`        | Não onborda o domínio de envio e remove o binding `EMAIL` do Worker nesta instalação.                      |

## O que o instalador cria

| Recurso padrão       | Finalidade                                                                       |
| -------------------- | -------------------------------------------------------------------------------- |
| `inboxagents-db`     | D1 com metadados, busca, flags da caixa postal e registros de envio.             |
| `inboxagents-mail`   | Namespace KV para MIME bruto, corpo analisado e anexos.                          |
| `inboxagents-events` | Queue ligada ao Worker como produtor e consumidor.                               |
| `inboxagents-admin`  | Política reutilizável do Access com um único endereço autorizado.                |
| `inboxagents-access` | Aplicação self-hosted do Access para o hostname escolhido.                       |
| `inboxagents`        | Worker com domínio personalizado e certificado HTTPS gerenciado pela Cloudflare. |
| Email Routing        | Registros MX/SPF/DKIM gerenciados e regra literal para o endereço principal.     |
| Catch-all (opcional) | Regra `*@<domínio>` para o Worker, somente com `--catch-all`.                    |
| Email Sending        | Domínio de envio onboardado e binding `EMAIL` restrito ao remetente configurado. |

O instalador verifica a política antes de publicar. Os endereços `workers.dev` e as URLs de preview ficam desativados. O Worker confere o hostname e a audiência informada pelo [contexto nativo do Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).

O handler de entrada aceita somente o endereço principal, suas variações com `+detalhe` e — se o catch-all estiver ligado — endereços do domínio configurado. Mensagens de até 25 MiB são guardadas uma única vez por destinatário+Message-ID. A fila analisa o MIME com `postal-mime`: o corpo e os cabeçalhos ficam em JSON no KV, cada anexo em uma chave separada e remetente, assunto, preview, tamanhos e flags ficam no D1. Uma mensagem ainda não analisada também é lida sob demanda. Conteúdo e endereços não são registrados em log.

A API versionada (`/v1`, com os caminhos antigos mantidos por compatibilidade) aceita duas credenciais: Cloudflare Access como administrador configurado ou um token Bearer com escopos `mailbox:read`, `mailbox:write` e/ou `send`. Tokens são `ia_...`, ficam apenas com hash SHA-256 no D1 e são mostrados uma única vez na criação.

- `GET /v1/messages?folder=inbox|sent|archive|trash|all&q=&unread=&starred=&recipient=&limit=&offset=` (`mailbox:read`)
- `GET /v1/messages/:id`, `GET /v1/messages/:id/raw`, `GET /v1/messages/:id/attachments/:index` (`mailbox:read`)
- `PATCH /v1/messages/:id` com `read`, `starred`, `archived` ou `deleted`; `DELETE` para lixeira e `?permanent=true` para apagar D1+KV (`mailbox:write`)
- `POST /v1/tokens`, `GET /v1/tokens`, `DELETE /v1/tokens/:id` — somente Access administrador; revogação não apaga o registro
- `GET /v1/openapi.json` — documento OpenAPI 3.1 (`mailbox:read` para tokens)

**O Access protege o hostname inteiro antes do Worker.** O Bearer limita as permissões dentro da aplicação. Sozinho, pode receber redirecionamento para login ou 403. Os exemplos pressupõem um cliente com sessão Access autorizada. O instalador cria apenas a política de e-mail do administrador; não fornece autenticação autônoma de máquina. Não compartilhe a sessão administrativa com agentes. O instalador interrompe a execução se detectar ampliação da política gerenciada.

### Operação e atualização

Ao atualizar, revise `plan` e aplique `setup` com os mesmos parâmetros e estado da instalação. A migração `0005_operations.sql` preserva tokens existentes. O Worker exige esquema 5 ou superior. Antes de atualizar, guarde uma cópia protegida do estado local e faça backup de D1 e KV. Em caso de falha, preserve os dados e volte ao bundle anterior compatível; não apague tabelas para repetir a migração.

- Cada token tem 60 requisições por minuto de calendário, somando API, aliases e MCP, inclusive chamadas autenticadas negadas por escopo. Ao receber `429`, aguarde `Retry-After` (60 segundos). O administrador via Access não usa essa cota. Cada admissão grava no D1.
- `GET /v1/metrics` (administrador) agrupa mensagens armazenadas por direção e estado, incluindo lixeira, e mostra tokens ativos e chamadas desses tokens no minuto atual. É uma fotografia do banco; a consulta percorre as mensagens. Evite consultas frequentes.
- `POST /v1/tokens/:id/rotate` (administrador) substitui imediatamente a credencial ativa, preservando ID, escopos, validade e cota. Guarde a resposta diretamente no gerenciador de segredos. Se a resposta se perder, faça nova rotação. Para transição sem interrupção, crie outro token, teste e revogue o antigo.
- Informe `X-Request-Id` ao investigar falhas HTTP da API ou MCP. As respostas de ferramentas com `isError` podem chegar com HTTP 200. Os clientes devem enviar `Content-Type: application/json` no MCP. Quando presente, `Origin` deve coincidir com a origem do serviço.

Para enviar e responder:

- `POST /v1/send` com `to`/`cc`/`bcc` (máx. 50), `subject`, `text` e/ou `html`, `headers` permitidos ou `X-*`, anexos em base64 (máx. 32) e `Idempotency-Key` opcional. O total é limitado a 25 MiB; se só um formato de corpo vier, o outro é gerado de forma simples. (`send`)
- `POST /v1/messages/:id/reply` para uma mensagem recebida, com `In-Reply-To` e `References` quando disponíveis. (`send` + `mailbox:read`)

O remetente é restrito no binding ao endereço configurado. No plano gratuito, a Cloudflare só aceita destinatários verificados; no pago com domínio onboardado, aceita destinatários externos conforme cotas, reputação e supressões. Os erros do provedor são mapeados por código, sem ecoar o corpo da mensagem. Toda tentativa registrada fica como mensagem enviada na pasta Sent.

### MCP para agentes

`POST /mcp` (alias `/v1/mcp`) é um servidor MCP stateless em Streamable HTTP: responde `initialize`, `ping`, `tools/list` e `tools/call` em JSON, sem sessão e sem stream SSE (`GET`/`DELETE` retornam 405). As ferramentas são filtradas pelos escopos do token: `health`, `list_messages`, `get_message`, `get_raw_message`, `get_attachment`, `update_message`, `delete_message`, `send_email` e `reply_to_message`.

```json
{
	"mcpServers": {
		"inboxagents": {
			"url": "https://inbox.example.org/mcp",
			"headers": { "Authorization": "Bearer ia_EXEMPLO" }
		}
	}
}
```

Para verificar a instalação, abra `https://inbox.example.org/health` no seu domínio e autentique-se pelo Access. Com o banco migrado, KV disponível e a fila configurada, a resposta é `{"status":"ok","schema":5}`. O teste anônimo do `status` distingue login (`access-login`), acesso negado (`denied`) e certificado ou resposta ainda sem confirmação (`pending`). Uma resposta HTTP de sucesso sem autenticação é tratada como erro.

### Permissões e custos

O instalador precisa listar contas e zonas, ler DNS e administrar Workers, rotas, D1, KV, Queues, aplicações/políticas do Access, o Email Routing e o Email Sending da zona. Restrinja as permissões à conta e à zona de destino. Alguns métodos de autenticação não informam os escopos. Uma simulação bem-sucedida não garante permissão de escrita.

Os recursos escolhidos têm opções gratuitas. A CLI não contrata planos nem faz upgrades; aplicam-se as cotas e tarifas da sua conta. Uma conta com cobrança por uso pode gerar custos. O envio tem cotas diárias, limites de taxa, supressões e reputação; envios a destinatários verificados não contam para a cota diária, mas continuam sujeitos às regras do plano. Consulte os limites de [Workers](https://developers.cloudflare.com/workers/platform/limits/), [D1](https://developers.cloudflare.com/d1/platform/limits/), [KV](https://developers.cloudflare.com/kv/platform/limits/), [Queues](https://developers.cloudflare.com/queues/platform/pricing/) e [Email Service](https://developers.cloudflare.com/email-service/platform/limits/).

### Retomada

O estado fica em `~/.inboxagents/<conta>/<nome>.json`. Para usar outro diretório, defina `INBOXAGENTS_HOME`. Preserve esse arquivo entre execuções, inclusive em CI. Ele contém identificadores dos recursos, hostname e dados de versão. As credenciais são administradas pelo `cf`.

Depois de uma interrupção, revise `plan` e execute novamente `setup` com os mesmos parâmetros. O instalador reaproveita os recursos confirmados e consulta o histórico D1. Conflitos de nomes, DNS, política de acesso ou versão externa bloqueiam o processo. Se uma criação foi aceita antes de salvar o ID, confira o recurso no painel antes de tentar novamente. Em caso de arquivo `.lock` residual, confirme que não há outro processo ativo antes de removê-lo. A remoção automática de recursos e a reversão de migrations ainda não estão disponíveis.

Se o Worker for publicado antes da propagação do registro, o comando retorna `DNS_PENDING`. Aguarde a propagação e repita `setup` para confirmar o registro sem republicar o mesmo build. Se uma regra de e-mail ainda não estiver visível após o deploy, o código `EMAIL_PENDING` pede a mesma repetição; nesse caso o instalador pode republicar o mesmo build somente para reconciliar a regra declarativa. Para o domínio de envio, `SENDING_PENDING` (após o deploy) ou uma revisão `STALE` (antes do deploy) pedem a mesma repetição depois que o status de DNS ficar pronto.

## Desenvolvimento

```bash
npm run check
npm test
```

O primeiro comando gera tipos para os bindings, verifica TypeScript, lint e formatação. Os testes cobrem a CLI, a aplicação simulada do plano e o Worker no runtime local. O CI roda sem credenciais de produção.

Veja a [política de segurança](SECURITY.md) e a [licença MIT](LICENSE).
