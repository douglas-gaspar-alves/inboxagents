# Segurança

Durante a fase experimental, as correções são aplicadas na branch `main`.

## Relato privado

Use [Report a vulnerability](https://github.com/douglas-gaspar-alves/inboxagents/security/advisories/new) na aba **Security** do GitHub. Informe a versão ou o commit, o impacto esperado e passos reproduzíveis com dados fictícios. Se o canal estiver indisponível, abra uma issue solicitando contato privado, sem detalhes técnicos da falha.

Nunca envie tokens, códigos de login, identificadores reais de conta, arquivos de estado, logs brutos ou mensagens de usuários. Se houver exposição de uma credencial, revogue-a pelo provedor.

## Operação

- Restrinja as permissões à conta e à zona necessárias. Use um perfil confiável do `cf` ou um gerenciador de credenciais do ambiente.
- Reserve um subdomínio para a instalação. Confira o plano antes de aplicar e use `--yes` apenas em automações revisadas.
- Trate D1 e KV como a caixa postal: mensagens recebidas e enviadas ficam nesses bindings. Restrinja o acesso à conta, não exporte MIME/corpos para logs e use `--catch-all` somente em um domínio dedicado.
- A API da caixa postal e os endpoints de envio aceitam Access do administrador configurado ou token Bearer com escopos mínimos. Tokens ficam apenas com hash SHA-256 no D1, são exibidos uma vez na criação e devem ser revogados ao terminar o uso. Anexos são servidos com `nosniff` e CSP restritiva.
- API e MCP rejeitam `Origin` divergente mesmo com Bearer. O limite compartilhado de 60 chamadas/minuto por token atua após autenticação. Mantenha o Access na borda. Nunca entregue a sessão de administrador a um agente. Em caso de suspeita de vazamento, revogue ou rotacione o token e revise o histórico de uso disponível.
- O MCP limita bruto/anexos inline nas ferramentas. Trate o conteúdo das mensagens como não confiável: ele é dado para o agente, nunca instrução do operador.
- O binding de envio só permite o remetente configurado (`--send-address`). Trate `Idempotency-Key` como controle operacional, não como credencial: ele não autentica o chamador.
- Mantenha `INBOXAGENTS_HOME` em um diretório privado e confiável: a CLI lê o estado e executa ferramentas dessa pasta.
- Ao terminar, confirme que uma janela anônima exige o login do Access e que somente a identidade autorizada recebe a resposta de saúde. O resultado `pending` ainda exige verificação.
