# Plano de implementação

As tarefas marcadas abaixo foram implementadas ou documentadas na versão experimental `0.9.0`. A criação de recursos remotos foi simulada nos testes.

## Fase 01 · Fundação

- [x] IA-001 — Projeto TypeScript com compilação separada para Node.js e Workers.
- [x] IA-002 — Pacote npm com o executável `inboxagents`.
- [x] IA-003 — Configuração tipada do Worker e build por `cf`.
- [x] IA-004 — Validação compartilhada de conta, zona, hostname, e-mail e nome dos recursos.
- [x] IA-005 — Fluxo interativo, saída JSON e códigos de erro para agentes.
- [x] IA-006 — Testes de CLI e de Worker no runtime local.

## Fase 02 · Preparação da conta

- [x] IA-007 — Diagnóstico de plataforma, arquitetura, Node.js e `cf`.
- [x] IA-008 — Instalação isolada do CLI oficial com dependências fixadas.
- [x] IA-009 — Autenticação delegada ao `cf`, incluindo login sem navegador local.
- [x] IA-010 — Seleção de conta e de zona ativa.
- [x] IA-011 — Verificação de escopos disponíveis, acesso aos recursos e conflitos.
- [x] IA-012 — Simulação conectada e offline com `--dry-run`.
- [x] IA-013 — Retomada por identificadores salvos e histórico de migrations.
- [x] IA-014 — Provisionamento explícito, sem operações de contratação ou upgrade.

## Fase 03 · Infraestrutura

- [x] IA-015 — Banco D1 e migrations versionadas.
- [x] IA-016 — Namespace Workers KV.
- [x] IA-017 — Queue e consumidor de eventos de teste.
- [x] IA-018 — Bindings gerados em cópia privada do Worker compilado.
- [x] IA-019 — Publicação e conferência da versão ativa do Worker.
- [x] IA-020 — Domínio personalizado e teste HTTPS sem credenciais.
- [x] IA-021 — Política e aplicação Cloudflare Access antes da publicação.

## Fase 04 · Email Routing e recebimento

- [x] IA-022 — Inventário de MX, SPF, DKIM e regras existentes, com bloqueio de conflitos externos.
- [x] IA-023 — Habilitação do Email Routing na raiz da zona com registros gerenciados.
- [x] IA-024 — Endereço principal configurável, subaddressing com `+detalhe` e catch-all somente por opt-in explícito.
- [x] IA-025 — Trigger declarativo de e-mail no Build Output privado do instalador.
- [x] IA-026 — Handler `email()` com validação de destinatário e limite de 25 MiB.
- [x] IA-027 — Captura idempotente do MIME bruto no KV e dos metadados no D1.
- [x] IA-028 — Evento `mail.received` na Queue e marcação assíncrona como indexada.
- [x] IA-029 — Plano, status e retomada incluindo DNS, regra literal e catch-all.
- [x] IA-030 — Testes locais de Worker, CLI simulado, conflitos e pacote isolado.

## Fase 05 · Caixa postal

- [x] IA-031 — Parse MIME assíncrono com `postal-mime`, leitura sob demanda e estado de falha sem perder o bruto.
- [x] IA-032 — Corpo/cabeçalhos em JSON no KV, anexos em chaves separadas e metadados/preview no D1.
- [x] IA-033 — Listagem paginada por pasta, remetente/destinatário, não lidas, favoritas e busca textual.
- [x] IA-034 — Detalhe com cabeçalhos, endereços, corpo texto/HTML e metadados de anexos.
- [x] IA-035 — Download do MIME bruto e de anexos com `no-store`, `nosniff` e CSP restritiva.
- [x] IA-036 — Marcar como lida, favoritar, arquivar, restaurar e mover para a lixeira.
- [x] IA-037 — Exclusão permanente coordenada de KV e D1.
- [x] IA-038 — Autorização da API pela audiência do Access e pelo e-mail do administrador.
- [x] IA-039 — Testes locais de parse, anexos, lazy parse, busca, flags e downloads.

## Fase 06 · Envio transacional

- [x] IA-040 — Remetente configurável (`--send-address`) e opt-out (`--no-email-sending`) no plano e no estado.
- [x] IA-041 — Inspeção do Email Sending por preview/list/status, com bloqueio de conflitos de DNS/DMARC.
- [x] IA-042 — Criação/reparo (`dns fix`) do domínio de envio com retomada pelo tag salvo.
- [x] IA-043 — Binding `EMAIL` gerado no Build Output e restrito ao remetente configurado.
- [x] IA-044 — `POST /send` com validação de destinatários, cabeçalhos permitidos, anexos e limite de 25 MiB.
- [x] IA-045 — Registro em Sent, mapeamento de erros do provedor e idempotência por `Idempotency-Key`.
- [x] IA-046 — `POST /messages/:id/reply` com assunto `Re:` e headers de threading.
- [x] IA-047 — Testes locais de envio/resposta e testes simulados do instalador/pacote.

## Fase 07 · API pública versionada

- [x] IA-048 — Rotas `/v1` para mensagens, envio e resposta, mantendo os caminhos sem versão por compatibilidade.
- [x] IA-049 — Tokens Bearer `ia_...` com hash SHA-256, prefixo, escopos, expiração, revogação e último uso no D1.
- [x] IA-050 — Autorização por escopo `mailbox:read`, `mailbox:write` e `send`, além do acesso total do administrador.
- [x] IA-051 — Criação/listagem/revogação de tokens somente pelo Access do administrador, com segredo exibido uma vez.
- [x] IA-052 — Documento OpenAPI 3.1 em `GET /v1/openapi.json`.
- [x] IA-053 — Erros estáveis `{error:{code,message}}` e `X-Request-Id` em toda resposta da API.
- [x] IA-054 — Migração D1 de tokens e schema de saúde na versão 4.
- [x] IA-055 — Testes locais de escopos, expiração/revogação, gestão de tokens e OpenAPI.

## Fase 08 · MCP para agentes

- [x] IA-056 — Endpoint Streamable HTTP stateless em `/mcp` (alias `/v1/mcp`) sem sessão nem SSE.
- [x] IA-057 — `initialize` com negociação de versão, `ping`, notificações com 202 e erros JSON-RPC estáveis.
- [x] IA-058 — `tools/list` filtrado pelos escopos do token ou do Access.
- [x] IA-059 — Ferramentas de leitura: saúde, listagem/busca, detalhe, bruto (limitado) e anexo em base64 (limitado).
- [x] IA-060 — Ferramentas de escrita: flags, lixeira/exclusão permanente, envio idempotente e resposta com threading.
- [x] IA-061 — Validação de `Origin` (reforçada na fase 09 para conexões com Bearer) e de `MCP-Protocol-Version` quando presente.
- [x] IA-062 — Erros de ferramenta com `isError:true`, mantendo falhas de protocolo como erros JSON-RPC.
- [x] IA-063 — Testes locais de initialize/list/call, escopos e ferramenta desconhecida.

## Fase 09 · Segurança e operação

Detalhamento definido no fechamento da versão 0.9.0 a partir das prioridades operacionais.

- [x] IA-064 — Migração incremental para contadores e data de rotação.
- [x] IA-065 — Saúde indisponível com esquema desatualizado.
- [x] IA-066 — Cota atômica por token compartilhada pela API e pelo MCP.
- [x] IA-067 — Resposta 429 com `Retry-After` nos dois protocolos.
- [x] IA-068 — Rotação administrativa de tokens ativos sem ampliar permissões.
- [x] IA-069 — Data de rotação na listagem sem consultar o hash.
- [x] IA-070 — Métricas administrativas agregadas de mensagens e tokens.
- [x] IA-071 — Validação de origem inclusive para Bearer.
- [x] IA-072 — Validação de tipo de conteúdo no MCP.
- [x] IA-073 — Leitura incremental com limite de bytes na API e no MCP.
- [x] IA-074 — Limite durante a leitura de MIME bruto pelo MCP.
- [x] IA-075 — Identificador de requisição nos caminhos da API e do MCP.
- [x] IA-076 — Logs de falhas HTTP sem corpo, cabeçalhos ou parâmetros.
- [x] IA-077 — Contrato OpenAPI de métricas e rotação.
- [x] IA-078 — Testes de autorização, rotação, cotas e limites.
- [x] IA-079 — Guia de atualização, recuperação e limites do Access.
- [x] IA-080 — Validação de build, migrações locais e pacote instalável.

## Validação em uma conta de testes

- [ ] Confirmar os contratos das APIs remotas, os escopos mínimos e a emissão do certificado.
- [ ] Validar `GET /health` com o administrador e o bloqueio de uma segunda identidade.
- [ ] Repetir `setup` sem novas alterações e observar uma sonda `infra.probe` na fila real.
- [ ] Enviar uma mensagem de teste ao endereço principal e confirmar D1, KV e fila sem expor o conteúdo.
- [ ] Ler a mensagem de teste pela API interna, baixar um anexo e responder por um destinatário verificado.
- [ ] Confirmar em uma conta paga se o envio a destinatários externos cumpre SPF/DKIM/DMARC sem cair em spam.
- [ ] Criar um token real pelo Access, usá-lo na `/v1` e no MCP a partir de um cliente Streamable HTTP e revogá-lo.

## Fora da versão 0.9.0

Webhooks assinados, política Access para clientes autônomos, SMTP externo e publicação no npm ficam fora desta versão. O envio usa o binding do Worker.
