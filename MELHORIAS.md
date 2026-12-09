# Melhorias do GideonDB

Checklist atualizado em dezembro de 2026. Caixas marcadas indicam código implementado ou comportamento já existente e confirmado. A validação com uma instância descartável de SQL Server está separada da implementação do teste.

## 1. Resultado e sessões
- [x] Entregar a primeira página do SQL Server antes de receber o resultado completo. O driver executa o SQL diretamente, pausa a leitura no fim de cada página e retoma quando o cliente pede a seguinte. Não há limite total de 1000 linhas.
- [x] Reservar a sessão SQL Server durante a paginação. Outro request não pode trocar o banco nem interromper a leitura em andamento. Na interface, abas da mesma conexão aguardam a liberação; abas de conexões diferentes podem executar de forma independente.
- [x] Manter o cancelamento associado à execução da aba, sem interromper outra conexão nem perder o controle de uma execução ao trocar de aba. Cenário coberto em Chromium com IPC simulado.
- [ ] Reduzir a memória total de resultados grandes. O React ainda agrega as páginas para a grade e a exportação; o host também retém linhas já entregues para servir páginas anteriores.

## 2. Contexto da consulta e catálogo
- [x] Gravar o banco do SQL Server no histórico e nos scripts. Reabrir no Histórico, Scripts ou Favoritos mantém o banco salvo; registros de versões anteriores continuam abrindo com o banco padrão.
- [x] Distinguir o banco selecionado na aba do banco da sessão na árvore. Clicar na árvore continua sem trocar o contexto da aba.
- [x] Atualizar o catálogo sem desconectar e avisar quando a lista atinge o limite de 4000 tabelas (recursos já existentes, preservados).
- [ ] Restaurar abas não salvas após fechar e reabrir o aplicativo.

## 3. Autocomplete
- [x] Usar palavras por motor, filtrar por prefixo e limitar a lista de sugestões.
- [x] Usar apenas o catálogo do banco selecionado. Invalidar dados antigos ao atualizar, desconectar ou reconectar.
- [x] Sugerir tabelas qualificadas por schema e, no SQL Server, por banco e schema. Consultar colunas sob demanda para referências qualificadas e aliases simples de `FROM` e `JOIN`.
- [x] Testar o widget real do Monaco em Chromium: digitação, `Ctrl+Espaço` e aceitação com `Enter`.
- [ ] Inferir colunas sem qualificador e de CTEs ou subconsultas.

## 4. Confirmação e autenticação
- [x] Pedir confirmação também para `UPDATE`, `MERGE`, chamadas explícitas e operações reconhecidas após uma CTE. O diálogo mostra a conexão e o banco quando disponível. Continua valendo uma instrução SQL por execução.
- [ ] Acrescentar autenticação com a conta da sessão atual do Windows. O modo existente usa NTLM via SSPI com a conta informada e senha no cofre.

A confirmação ajuda a evitar cliques acidentais; não é controle de permissões. No Oracle e no SQL Server, a opção somente leitura filtra operações reconhecidas no cliente. As permissões do login no servidor continuam sendo a proteção contra gravação.

## 5. Grade e interface
- [x] Copiar célula por teclado ou menu de contexto e filtrar localmente as linhas carregadas, sem reexecutar SQL. Preservar a virtualização e a numeração de origem.
- [x] Remover a repetição do nome da conexão e do banco na barra de resultados; os seletores continuam acima do editor.
- [ ] Selecionar células em bloco, redimensionar colunas, ordenar localmente e virtualizar colunas.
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
- [ ] Criar um servidor MCP local para expor metadados de conexões autorizadas e ajudar a montar consultas no editor, sem executar SQL ou compartilhar credenciais na primeira versão.
