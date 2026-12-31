# Plano de implementação

As tarefas marcadas abaixo têm código e cobertura local na versão experimental `0.4.0`. A criação de recursos remotos foi simulada nos testes.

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

## Validação em uma conta de testes

- [ ] Confirmar os contratos das APIs remotas, os escopos mínimos e a emissão do certificado.
- [ ] Validar `GET /health` com o administrador e o bloqueio de uma segunda identidade.
- [ ] Repetir `setup` sem novas alterações e observar uma sonda `infra.probe` na fila real.
- [ ] Enviar uma mensagem de teste ao endereço principal e confirmar D1, KV e fila sem expor o conteúdo.

## Próximas fases

O recebimento bruto já está capturado. As próximas etapas incluem leitura e anexos da caixa postal, envio conforme os recursos disponíveis no plano da Cloudflare, API HTTP e MCP. A Fase 04 pode ativar MX/SPF/DKIM gerenciados na raiz quando não há conflito, mas não altera manualmente um SPF existente nem oferece um servidor SMTP.
