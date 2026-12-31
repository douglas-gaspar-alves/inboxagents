# Plano de implementação

As tarefas marcadas abaixo têm código e cobertura local na versão experimental `0.3.0`. A criação de recursos remotos foi simulada nos testes.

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

## Validação em uma conta de testes

- [ ] Confirmar os contratos das APIs remotas, os escopos mínimos e a emissão do certificado.
- [ ] Validar `GET /health` com o administrador e o bloqueio de uma segunda identidade.
- [ ] Repetir `setup` sem novas alterações e observar uma sonda `infra.probe` na fila real.

## Próximas fases

O trabalho de e-mail inclui roteamento, recebimento, armazenamento da caixa postal, envio conforme os recursos disponíveis no plano da Cloudflare, API HTTP e MCP. A versão atual não altera MX, SPF, DKIM ou DMARC e não oferece um servidor SMTP.
