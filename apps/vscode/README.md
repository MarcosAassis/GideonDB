# GideonDB para VS Code e Cursor

Painel para consultar o banco a partir do VS Code ou do Cursor.

No painel, **Origem das conexões** escolhe entre o aplicativo GideonDB e as conexões criadas na extensão. No aplicativo, a senha continua no cofre do Windows. Na extensão, **Nova conexão** grava a senha no cofre do editor. Para consultar sem a instalação, aponte `gideondb.driverHost` para uma pasta do host de drivers e `gideondb.nodePath` para o `node.exe`. Com o aplicativo instalado, o processo que fala com o banco fica em `%LOCALAPPDATA%\GideonDB\driver-host`. O painel abre schemas e tabelas. A consulta abre numa tela do editor: a barra tem Executar e a conexão, o SQL fica em cima e a grade embaixo.

O servidor MCP do agente não muda: continua só para consulta de leitura.

## Instalar para testar

Na pasta do repositório, depois de gerar `GideonDB-vscode.vsix`:

```powershell
code --install-extension .\GideonDB-vscode.vsix
cursor --install-extension .\GideonDB-vscode.vsix
```

No editor, o ícone do GideonDB fica na barra lateral. Se a origem for o aplicativo, cadastre a conexão nele. Se for a extensão, use Nova conexão. Clique numa tabela, ou no ícone de código do painel, para abrir a tela de consulta. `Ctrl+N` também abre, com o painel ou a consulta em foco. A nova conexão usa o ícone de banco. `F5` e `Ctrl+Enter` executam. Enquanto se digita, ou com Ctrl+Espaço, aparecem as mesmas sugestões do aplicativo: palavras do dialeto, schemas, tabelas e colunas. Enter ou Tab aceita a sugestão. A divisória entre o texto e a grade pode ser arrastada. A grade carrega todas as linhas. Clique e arraste, ou use Shift e as setas, para selecionar células. O número da linha seleciona a linha e `#` seleciona tudo. O nome da coluna seleciona a coluna e mostra quantidade, soma e média. A seta da coluna filtra e ordena. Botão direito, ou Exportar, copia a seleção e salva o que está visível em CSV, Excel, JSON, Markdown ou XML. `Ctrl+C` copia, `Ctrl+Shift+C` inclui os cabeçalhos e `Ctrl+K` seguido de `C`, `E`, `J`, `M` ou `X` exporta. Maximizar esconde o editor.

Uma conexão marcada como somente leitura no aplicativo recusa gravação. Nas demais, uma instrução que altera dados pede confirmação.
