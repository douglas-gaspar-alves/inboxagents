# Segurança

Durante a fase experimental, as correções são aplicadas na branch `main`.

## Relato privado

Use [Report a vulnerability](https://github.com/douglas-gaspar-alves/inboxagents/security/advisories/new) na aba **Security** do GitHub. Informe a versão ou o commit, o impacto esperado e passos reproduzíveis com dados fictícios. Se o canal estiver indisponível, abra uma issue solicitando contato privado, sem detalhes técnicos da falha.

Nunca envie tokens, códigos de login, identificadores reais de conta, arquivos de estado, logs brutos ou mensagens de usuários. Se houver exposição de uma credencial, revogue-a pelo provedor.

## Operação

- Restrinja as permissões à conta e à zona necessárias. Use um perfil confiável do `cf` ou um gerenciador de credenciais do ambiente.
- Reserve um subdomínio para a instalação. Confira o plano antes de aplicar e use `--yes` apenas em automações revisadas.
- Trate D1 e KV como a caixa postal: as mensagens recebidas ficam nesses bindings. Restrinja o acesso à conta, não exporte o MIME bruto para logs e use `--catch-all` somente em um domínio dedicado.
- Mantenha `INBOXAGENTS_HOME` em um diretório privado e confiável: a CLI lê o estado e executa ferramentas dessa pasta.
- Ao terminar, confirme que uma janela anônima exige o login do Access e que somente a identidade autorizada recebe a resposta de saúde. O resultado `pending` ainda exige verificação.
