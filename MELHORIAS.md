# Melhorias do GideonDB

Checklist atualizado em dezembro de 2026 para a versão 1.0.20. Caixas marcadas indicam código implementado ou comportamento já existente e confirmado. A validação com uma instância descartável de SQL Server está separada da implementação do teste.

## 1. Resultado e sessões
- [x] Entregar a primeira página do SQL Server antes de receber o resultado completo. O driver executa o SQL diretamente, pausa a leitura no fim de cada página e retoma quando o cliente pede a seguinte. Não há limite total de 1000 linhas.
- [x] Reservar uma sessão para cada consulta em andamento. Outra aba da mesma conexão executa ao mesmo tempo, sem trocar o banco nem interromper a leitura da primeira. Cancelar uma aba não cancela a outra.
- [x] Manter o cancelamento associado à execução da aba, sem interromper outra conexão nem perder o controle de uma execução ao trocar de aba. Cenário coberto em Chromium com IPC simulado.
- [ ] Reduzir a memória total de resultados grandes. O React ainda agrega as páginas para a grade e a exportação; o host também retém linhas já entregues para servir páginas anteriores.

## 2. Contexto da consulta e catálogo
- [x] Gravar o banco do SQL Server no histórico e nos scripts. Reabrir no Histórico, Scripts ou Favoritos mantém o banco salvo; registros de versões anteriores continuam abrindo com o banco padrão.
- [x] Distinguir o banco selecionado na aba do banco da sessão na árvore. Clicar na árvore continua sem trocar o contexto da aba.
- [x] Atualizar o catálogo sem desconectar e avisar quando a lista atinge o limite de 4000 tabelas (recursos já existentes, preservados).
- [x] Restaurar abas não salvas após fechar e reabrir o aplicativo. O SQL, a conexão, o banco e a aba ativa voltam; o resultado da grade não é guardado.
- [x] Ao abrir a consulta, o cursor já fica no editor, sem precisar clicar no texto.
- [x] Uma nova aba repete a conexão e o banco da consulta que está aberta.
- [x] `Ctrl+W` fecha a aba atual. `Ctrl+Tab` vai para a próxima consulta aberta e `Ctrl+Shift+Tab` volta para a anterior.
- [x] Fechar sozinho aspas, parênteses, colchetes e chaves. Com texto selecionado, o par envolve a seleção.
- [x] Colorir cada nível de parêntese, colchete e chave. O par aberto e o fechado usam a mesma cor; o que ficou sem par fica vermelho.
- [x] Enter mantém o recuo da linha. Dentro de parêntese, colchete ou chave, a linha nova continua nesse nível em vez de voltar para a margem esquerda.
- [x] Desfazer e refazer ficam na aba em que a alteração foi feita. Trocar de consulta não apaga esse histórico nem altera as outras abas.

## 3. Autocomplete
- [x] Usar palavras por motor, filtrar por prefixo e limitar a lista de sugestões.
- [x] Encontrar tabela e coluna por um trecho no meio do nome. O que começa com o texto digitado continua na frente.
- [x] Usar apenas o catálogo do banco selecionado. Invalidar dados antigos ao atualizar, desconectar ou reconectar.
- [x] Sugerir tabelas qualificadas por schema e, no SQL Server, por banco e schema. Consultar colunas sob demanda para referências qualificadas e aliases de `FROM` e `JOIN`.
- [x] Testar o widget real do Monaco em Chromium: digitação, `Ctrl+Espaço` e aceitação com `Enter`.
- [x] Inferir colunas sem qualificador e as colunas expostas por CTEs ou subconsultas, inclusive `SELECT *`.

## 4. Confirmação e autenticação
- [x] Pedir confirmação também para `UPDATE`, `MERGE`, chamadas explícitas e operações reconhecidas após uma CTE. O diálogo mostra a conexão e o banco quando disponível. Continua valendo uma instrução SQL por execução.
- [x] Aceitar comentário de linha no fim da consulta, mesmo sem a quebra de linha final. Aspas e bloco `/*` abertos continuam incompletos.
- [ ] Acrescentar autenticação com a conta da sessão atual do Windows. O modo existente usa NTLM via SSPI com a conta informada e senha no cofre.

A confirmação ajuda a evitar cliques acidentais; não é controle de permissões. No Oracle e no SQL Server, a opção somente leitura filtra operações reconhecidas no cliente. As permissões do login no servidor continuam sendo a proteção contra gravação.

## 5. Grade e interface
- [x] Copiar célula por teclado ou menu de contexto e filtrar localmente as linhas carregadas, sem reexecutar SQL. Preservar a virtualização e a numeração de origem.
- [x] Mostrar na paleta de comandos e na configuração de atalhos os atalhos da execução, do editor e da grade. Executar continua em F5 e Ctrl+Enter.
- [x] Remover a repetição do nome da conexão e do banco na barra de resultados; os seletores continuam acima do editor.
- [x] Selecionar células em bloco, para o lado e para baixo, arrastando ou com Shift. Copiar, copiar com cabeçalhos e copiar os cabeçalhos usam só esse bloco.
- [x] Clicar no nome da coluna seleciona os dados dela e mostra quantidade de linhas, soma e média. O menu de filtro e ordenação abre só na seta.
- [ ] Redimensionar colunas, ordenar localmente e virtualizar colunas.
- [x] No Excel, gravar código numérico de 12 dígitos ou mais como texto, para a conta aparecer por extenso em vez de notação científica.
- [ ] Exportar em fluxo e disponibilizar valores longos completos. A exportação continua usando os dados carregados na grade, e as células preservam o limite atual de exibição.
- [ ] Separar fluxos do `QueryWorkspace` e adicionar atalhos para comentários, formatação e foco no seletor de banco.

## 6. Qualidade, host e distribuição
- [x] Adicionar suíte de integração opt-in para SQL Server descartável, cobrindo contexto, paginação, validação de uma instrução e recuperação após timeout.
- [ ] Rodar essa suíte em uma instância SQL Server descartável e incluir a verificação no fluxo de versões.
- [x] Falhar pedidos pendentes assim que o host encerrar, isolando gerações e sem reenviar SQL automaticamente.
- [x] Atualizar o README com os seletores, atalhos, autenticação, testes e instalador.
- [x] Gerar instalador NSIS x64 com Node e dependências do host incluídos. Payload extraído validado por `ping` com `PATH` vazio.
- [ ] Validar a instalação completa e ARM64; automatizar versões e assinar o instalador.
- [ ] Gerar ou comparar automaticamente os contratos JSON do Rust e TypeScript, e sinalizar em modo dev quando um host antigo ainda estiver em execução.

## 7. Integração com assistentes de IA
- [x] Criar um servidor MCP local para metadados e consulta somente leitura das conexões autorizadas, com o resultado inteiro, sem gravação e sem compartilhar credenciais.
- [x] Mostrar se o GideonDB já está registrado no Cursor, VS Code, Claude e Windsurf, e permitir atualizar ou remover só esse registro.

## 8. Versão 1.0.1
- [x] Executar várias instruções do mesmo arquivo, ou só a seleção, e mostrar os resultados empilhados, com botão para maximizar uma grade.
- [x] Abrir um arquivo `.sql` de qualquer pasta e, ao salvar, escolher a pasta em que o arquivo será gravado.
- [x] Favoritar consultas abertas de outras pastas e organizar favoritos em grupos criados pelo usuário.
- [x] No filtro da coluna, a pesquisa marca somente os valores que coincidem.
- [x] Permitir fechar todas as abas. Sem consulta aberta, a área mostra a marca translúcida do GideonDB e os atalhos de comandos, arquivo, pasta e recentes.
- [x] `Ctrl+N` abre uma nova consulta. A paleta inclui **Configurar atalhos de teclado** para gravar combinações neste computador.
- [x] O botão direito na consulta abre o menu do editor. Na área vazia, abre nova consulta, arquivo de texto ou arquivo SQL.
- [x] Atalhos do editor para cursores adicionais (`Shift+Alt+Seta`), salto de palavra (`Ctrl+Seta`) e comentário de linha (`Ctrl+K Ctrl+C` / `Ctrl+K Ctrl+U`).
- [ ] Formatar SQL e ir para definição. Os itens aparecem no menu e ficam desativados.

## 9. Versão 1.0.2
- [x] Mostrar o tempo da consulta abaixo da grade, em segundos, atualizando enquanto ela executa e permanecendo visível ao terminar.
- [x] Maximizar a janela com duplo clique na barra superior, sem voltar ao tamanho anterior no mesmo clique.
- [x] Abrir histórico, favoritos, scripts e configurações no painel lateral, no mesmo lugar de conexões e agente, sem fechar a consulta.

## 10. Versão 1.0.3
- [x] Instalar o agente no Cursor com `--preserve-symlinks-main` quando o script está em caminho `\\?\`, para o Node não encerrar com EISDIR antes de o MCP subir.

## 11. Versão 1.0.4
- [x] Ao executar com F5, restaurar a sessão caída com a senha salva e seguir a consulta. Mostrar erro só se a nova sessão ou o SQL falhar.

## 12. Versão 1.0.5
- [x] Mostrar o tempo da consulta abaixo da grade, em segundos, atualizando enquanto ela executa e permanecendo visível ao terminar.
- [x] Mostrar na paleta de comandos e na configuração de atalhos os atalhos da execução, do editor e da grade.
- [x] Restaurar as abas abertas ao reabrir o aplicativo, com o SQL, a conexão e o banco. O resultado da grade não é guardado.
- [x] Sugerir colunas da tabela em uso sem qualificador, inclusive as expostas por CTEs e subconsultas.

## 13. Versão 1.0.6
- [x] Encerrar o Node desta instalação antes de substituir os arquivos. A atualização fechava só o `GideonDB.exe` e o host continuava com `koffi.node` e os outros módulos nativos abertos. Outros `node.exe` da máquina não são encerrados.

## 14. Versão 1.0.7
- [x] Selecionar células em bloco, para o lado e para baixo, arrastando ou com Shift. Copiar, copiar com cabeçalhos e copiar os cabeçalhos usam só esse bloco.

## 15. Versão 1.0.8
- [x] No Excel, gravar código numérico de 12 dígitos ou mais como texto, para a conta aparecer por extenso em vez de notação científica.

## 16. Versão 1.0.9
- [x] Aceitar comentário de linha no fim da consulta, mesmo sem a quebra de linha final. Aspas e bloco `/*` abertos continuam incompletos.

## 17. Versão 1.0.10
- [x] Ao abrir a consulta, o cursor já fica no editor.
- [x] Uma nova aba repete a conexão e o banco da consulta que está aberta.
- [x] `Ctrl+Tab` vai para a próxima consulta aberta e `Ctrl+Shift+Tab` volta para a anterior.
- [x] Fechar sozinho aspas, parênteses, colchetes e chaves. Com texto selecionado, o par envolve a seleção.
- [x] Colorir cada nível de parêntese, colchete e chave. O par aberto e o fechado usam a mesma cor; o que ficou sem par fica vermelho.
- [x] Enter mantém o recuo da linha. Dentro de parêntese, colchete ou chave, a linha nova continua nesse nível em vez de voltar para a margem esquerda.

## 18. Versão 1.0.11
- [x] Desfazer e refazer ficam na aba em que a alteração foi feita. Trocar de consulta não apaga esse histórico nem altera as outras abas.
- [x] Clicar no nome da coluna seleciona os dados dela e mostra quantidade de linhas, soma e média. O menu de filtro e ordenação abre só na seta.
- [x] `Ctrl+W` fecha a aba atual.

## 19. Versão 1.0.12
- [x] Encontrar tabela e coluna por um trecho no meio do nome. O que começa com o texto digitado continua na frente.
- [x] Instalar um `.vsix` no Cursor e no VS Code. A consulta abre numa tela com editor, sugestões e grade. Pode usar as conexões do aplicativo ou criar conexões na própria extensão.

## 20. Versão 1.0.13
- [x] Dividir a tela para cima, para baixo, à esquerda ou à direita, pelo menu ou arrastando a aba até a borda. Cada lado tem as próprias abas, o editor e o resultado. Juntar telas volta a uma só área.
- [x] `Ctrl` com `+`, `-` ou a roda do mouse altera o zoom. `Ctrl+0` volta ao nível 0, o tamanho normal.
- [x] Ocultar a grade vale só para a aba atual. Executar a consulta abre a grade dessa aba, sem precisar de `Ctrl+R`.

## 21. Versão 1.0.14
- [x] Executar duas consultas da mesma conexão ao mesmo tempo. Cada uma fica numa sessão própria; cancelar uma não interrompe a outra.

## 22. Versão 1.0.15
- [x] A barra da consulta acompanha a largura. No lado estreito, os comandos ficam só com o ícone e a conexão encolhe.
- [x] Enter insere a linha na consulta em que o cursor está. Com a tela dividida, não passa para a outra aba.

## 23. Versão 1.0.16
- [x] A atualização encerra o Node desta instalação mesmo quando ele foi aberto com o caminho `\\?\`. Enquanto os arquivos são copiados, esse executável não volta a subir e travar o instalador.

## 24. Versão 1.0.17
- [x] No filtro da coluna, se ela já está filtrada, dá para adicionar os valores marcados à seleção ou filtrar de novo.

## 25. Versão 1.0.18
- [x] Integrar a GideonAssistent ao GideonDB com consultas de leitura, análise de falhas, otimização e licença local provisória.
- [x] Exibir conversas temporárias no histórico por 24 horas e permitir promovê-las para permanentes, além de salvar trechos importantes.

## 26. Versão 1.0.19
- [x] Permitir escolher entre ChatGPT (Codex CLI) e Claude (Claude Code), usando somente o login salvo da conta selecionada.
- [x] Descobrir automaticamente os serviços conectados, os modelos disponíveis e os níveis de esforço oferecidos por cada modelo.
- [x] Atualizar a autenticação ao voltar para a janela e oferecer uma busca manual de serviços e modelos.
- [x] Adicionar fica ao lado da classificação. Aplicar filtro filtra só pelos valores marcados e permite carregar todos os valores distintos quando a grade passa de 50.000 linhas.

## 27. Versão 1.0.20
- [x] Voltar à chave de atualização usada até a 1.0.18, para que essas instalações voltem a se atualizar sozinhas. Quem está na 1.0.19 instala esta versão manualmente uma vez.
- [ ] Verificar no processo de release se a chave que assina é a mesma da versão anterior.

## 28. Consulta entre conexões
- [ ] Fazer join somente leitura entre conexões já abertas, por exemplo SQL Server com Oracle. Cada trecho roda no próprio motor e o GideonDB junta as linhas em memória, por igualdade de chave. Filtros ficam dentro de cada trecho. Sem transação única, sem índice cruzado e sem gravar de um banco no outro.

## 29. Extensão para o Cursor e o VS Code
- [x] Instalar um `.vsix` no Cursor e no VS Code. O painel mostra as conexões e o catálogo já cadastrados. A consulta abre numa tela com editor, sugestões de palavras, schemas, tabelas e colunas, e grade. A grade carrega o resultado inteiro e segue a do aplicativo: seleção de células e linhas, filtro e ordenação na seta da coluna, soma e média, cópia e exportação. Pode usar as conexões do aplicativo ou criar conexões na própria extensão. Reaproveita o SQLite, o cofre de senhas e o host de drivers da instalação quando o aplicativo está presente. O servidor MCP do agente continua só para consulta de leitura.
- [x] `Ctrl+N` abre uma consulta nova no painel ou na tela de consulta. Nova consulta e nova conexão usam ícones diferentes.
- [x] `F5` na consulta executa o SQL e não abre a janela de seleção de depurador.
- [ ] Publicar a extensão na loja do VS Code e do Cursor.

## 30. Grupos de favoritos
- [ ] Organizar a consulta favorita no grupo arrastando-a ou selecionando-a, sem o combo que hoje fica em cada item.
