# Contribuindo com o InboxAgents

Aceitamos issues, melhorias de documentação, testes e pull requests. Abra uma issue antes de propor mudanças no fluxo de instalação, permissões ou recursos com custo.

1. Faça um fork e crie uma branch a partir de `main`.
2. Instale uma versão atual do Node.js 22 ou 24 e execute `npm ci`.
3. Desenvolva com dados fictícios. Os testes funcionam sem uma conta Cloudflare.
4. Rode `npm run format`, `npm run check` e `npm test`.
5. Abra o PR explicando a motivação, o comportamento esperado e a verificação feita.

## Onde mexer

| Diretório     | Responsabilidade                                                                      |
| ------------- | ------------------------------------------------------------------------------------- |
| `cli/`        | Seleção de conta e zona, validação, chamadas ao `cf`, plano, aplicação e estado local |
| `src/`        | Handlers HTTP e de Queue do Worker                                                    |
| `migrations/` | Migrations SQL sequenciais do D1                                                      |
| `scripts/`    | Empacotamento do Build Output v1 da Cloudflare                                        |
| `tools/cf/`   | Manifesto e versões fixadas do Cloudflare CLI para instalação isolada                 |
| `test-cli/`   | Testes Node do instalador e simulação das operações remotas                           |
| `test/`       | Testes do Worker no runtime local da Cloudflare                                       |

## Regras para o provisionamento

- Preserve o modo de simulação sem gravações remotas. Teste desvios de configuração, conflitos e repetição após falha.
- Uma operação nova precisa indicar o recurso afetado, permissões mínimas e possível custo. Evite alterações globais de conta.
- Use o CLI oficial `cf` do projeto. Confirme os contratos com `cf schema`, `--help` e `--dry-run`. Não inclua credenciais no comando.
- Ao atualizar `cf`, mantenha as versões do projeto e de `tools/cf/` alinhadas. Atualize os dois arquivos de lock e execute `npm audit` na raiz e em `tools/cf/`.
- Mantenha os arquivos de migration publicados imutáveis. Acrescente uma nova migration em ordem crescente.
- Não inclua `.env`, `.cloudflare/`, arquivos de estado, endereços pessoais, tokens, logs brutos ou e-mails reais. Use `example.org` nos exemplos.
- Não faça deploy de PRs de terceiros com credenciais de produção. O CI executa testes locais com permissão de leitura.

Se encontrar uma falha de segurança, siga a [política de segurança](SECURITY.md).

As contribuições são distribuídas sob a [licença MIT](LICENSE).
