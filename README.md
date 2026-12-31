# InboxAgents

[![CI](https://github.com/douglas-gaspar-alves/inboxagents/actions/workflows/ci.yml/badge.svg)](https://github.com/douglas-gaspar-alves/inboxagents/actions/workflows/ci.yml)
[![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-blue)](LICENSE)

CLI em TypeScript para instalar a infraestrutura de um backend de e-mail na Cloudflare. O projeto usa um Worker com domínio HTTPS protegido por Cloudflare Access, banco D1, Workers KV e uma fila de eventos. Todo o processamento remoto roda na Cloudflare.

**Versão 0.3.0 · experimental.** As fases 1 a 3 cobrem o instalador e o provisionamento. O Worker expõe `GET /health` e processa eventos de teste `infra.probe`. Recebimento de mensagens, SMTP, caixa postal, API de e-mail e MCP fazem parte das próximas fases. Esta versão preserva os registros de e-mail existentes.

Veja as [21 tarefas implementadas e o que falta validar](ROADMAP.md). Para contribuir, leia o [guia de contribuição](CONTRIBUTING.md).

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

Depois do build, `npm pack` gera `inboxagents-0.3.0.tgz`. Copie o arquivo para o agente de destino, com Node.js e npm disponíveis, e execute:

```bash
npm install -g ./inboxagents-0.3.0.tgz
inboxagents install-cf
inboxagents plan --offline --domain example.org --allow-email admin@example.org --json
```

No pacote, o primeiro comando conectado também prepara o `cf` automaticamente. A instalação usa `npm ci --ignore-scripts` com versões fixadas em `tools/cf/` e um diretório privado em `~/.inboxagents/tools/`. O modo `--offline` exige que essa preparação já tenha ocorrido e nunca inicia um download. O executável `cf` global permanece intacto.

## Instalar em uma conta Cloudflare

Você precisará de uma zona ativa, um subdomínio livre, [Zero Trust configurado](https://developers.cloudflare.com/cloudflare-one/setup/) e uma forma de login no Access para o e-mail escolhido. Use primeiro um domínio de testes. A validação automatizada da versão 0.3.0 usa simulação das operações remotas.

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

## O que o instalador cria

| Recurso padrão       | Finalidade                                                                       |
| -------------------- | -------------------------------------------------------------------------------- |
| `inboxagents-db`     | D1 com versão do esquema e recibos de eventos sem duplicação por ID.             |
| `inboxagents-mail`   | Namespace KV, reservado para o armazenamento de mensagens.                       |
| `inboxagents-events` | Queue ligada ao Worker como produtor e consumidor.                               |
| `inboxagents-admin`  | Política reutilizável do Access com um único endereço autorizado.                |
| `inboxagents-access` | Aplicação self-hosted do Access para o hostname escolhido.                       |
| `inboxagents`        | Worker com domínio personalizado e certificado HTTPS gerenciado pela Cloudflare. |

O instalador verifica a política antes de publicar. Os endereços `workers.dev` e as URLs de preview ficam desativados. O Worker confere o hostname e a audiência informada pelo [contexto nativo do Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).

Para verificar a instalação, abra `https://inbox.example.org/health` no seu domínio e autentique-se pelo Access. Com o banco migrado, KV disponível e a fila configurada, a resposta é `{"status":"ok","schema":1}`. O teste anônimo do `status` distingue login (`access-login`), acesso negado (`denied`) e certificado ou resposta ainda sem confirmação (`pending`). Uma resposta HTTP de sucesso sem autenticação é tratada como erro.

### Permissões e custos

O instalador precisa listar contas e zonas, ler DNS e administrar Workers, rotas, D1, KV, Queues e aplicações/políticas do Access. Restrinja as permissões à conta e à zona de destino. Alguns métodos de autenticação não informam os escopos. Uma simulação bem-sucedida não garante permissão de escrita.

Os recursos escolhidos têm opções gratuitas. A CLI não contrata planos nem faz upgrades; aplicam-se as cotas e tarifas da sua conta. Uma conta com cobrança por uso pode gerar custos. Consulte os limites de [Workers](https://developers.cloudflare.com/workers/platform/limits/), [D1](https://developers.cloudflare.com/d1/platform/limits/), [KV](https://developers.cloudflare.com/kv/platform/limits/) e [Queues](https://developers.cloudflare.com/queues/platform/pricing/).

### Retomada

O estado fica em `~/.inboxagents/<conta>/<nome>.json`. Para usar outro diretório, defina `INBOXAGENTS_HOME`. Preserve esse arquivo entre execuções, inclusive em CI. Ele contém identificadores dos recursos, hostname e dados de versão. As credenciais são administradas pelo `cf`.

Depois de uma interrupção, revise `plan` e execute novamente `setup` com os mesmos parâmetros. O instalador reaproveita os recursos confirmados e consulta o histórico D1. Conflitos de nomes, DNS, política de acesso ou versão externa bloqueiam o processo. Se uma criação foi aceita antes de salvar o ID, confira o recurso no painel antes de tentar novamente. Em caso de arquivo `.lock` residual, confirme que não há outro processo ativo antes de removê-lo. A remoção automática de recursos e a reversão de migrations ainda não estão disponíveis.

Se o Worker for publicado antes da propagação do registro, o comando retorna `DNS_PENDING`. Aguarde a propagação e repita `setup` para confirmar o registro sem republicar o mesmo build.

## Desenvolvimento

```bash
npm run check
npm test
```

O primeiro comando gera tipos para os bindings, verifica TypeScript, lint e formatação. Os testes cobrem a CLI, a aplicação simulada do plano e o Worker no runtime local. O CI roda sem credenciais de produção.

Veja a [política de segurança](SECURITY.md) e a [licença MIT](LICENSE).
