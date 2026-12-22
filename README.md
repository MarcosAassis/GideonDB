# GideonDB

Cliente SQL desktop para Windows, versão 1.0.20, com suporte a **PostgreSQL, Oracle Database, Microsoft SQL Server e MySQL**. Gerencie conexões, explore o catálogo e execute consultas no mesmo editor, com histórico e scripts salvos localmente.

## Funcionalidades

- **Conexões:** cadastro, teste, grupos, favoritos e navegação por schemas e tabelas. No SQL Server, a árvore também lista os bancos disponíveis.
- **Editor SQL:** abas com conexão própria e seleção de banco no SQL Server. Ao abrir a consulta, o cursor já fica no editor. Uma nova aba repete a conexão e o banco da consulta que está aberta. Dá para fechar todas as abas. Ao fechar e abrir o aplicativo de novo, as abas voltam com o SQL, a conexão e o banco; o resultado da grade não é guardado. Autocomplete de palavras por dialeto, tabelas do catálogo e colunas da tabela em uso, mesmo sem qualificador, inclusive as que vêm de CTE ou subconsulta. Um trecho no meio do nome também entra na lista; o que começa com o texto digitado continua na frente. `Shift+Alt+Seta` adiciona cursores, `Ctrl+Seta` pula palavras e `Ctrl+K Ctrl+C` / `Ctrl+K Ctrl+U` comenta e descomenta. Aspas, parênteses, colchetes e chaves fecham sozinhos; com texto selecionado, o par envolve a seleção. Enter mantém o recuo da linha e, dentro de um parêntese, colchete ou chave, a linha nova continua nesse nível. Com a tela dividida, o Enter fica na consulta em que o cursor está. Desfazer e refazer valem só para a aba atual, mesmo depois de trocar de consulta. O botão direito divide a tela para cima, para baixo, à esquerda ou à direita, com uma consulta em cada lado. Arrastar uma aba até a borda também divide, e soltá-la no centro do outro lado move a aba para lá. O botão ao lado de nova aba divide à direita. A barra da consulta acompanha a largura: no lado estreito, os comandos ficam só com o ícone e a conexão encolhe. Cada nível de parêntese, colchete e chave tem uma cor: o que abre e o que fecha usam a mesma, e o que ficou sem par fica vermelho.
- **Arquivos:** abra um `.sql` de qualquer pasta e, ao salvar, escolha também a pasta do arquivo. Com nenhuma consulta aberta, a área mostra a marca do GideonDB e os atalhos para comandos, arquivo, pasta e recentes.
- **Execução:** o editor separa e executa várias instruções do mesmo arquivo, ou só o trecho selecionado, com cancelamento e confirmação para operações que podem alterar dados. Duas abas da mesma conexão podem executar ao mesmo tempo; cancelar uma não interrompe a outra. Um comentário `--` no fim da consulta, mesmo sem quebra de linha depois, não aparece como instrução incompleta. Clicar numa tabela prepara um `SELECT` no editor sem executá-lo.
- **Resultados:** grade virtualizada. Várias consultas aparecem empilhadas e cada grade pode ser maximizada. Clicar no nome da coluna seleciona os dados dela e mostra a quantidade de linhas, a soma e a média. A seta ao lado abre o menu para filtrar e ordenar. O filtro pesquisa valores e marca só os que coincidem. Se a coluna já está filtrada, Adicionar fica ao lado da classificação e soma os valores marcados. Aplicar filtro filtra só pelos valores marcados. Em resultados com mais de 50.000 linhas, é possível carregar todos os valores distintos antes de filtrar. Abaixo da grade, o tempo da consulta corre enquanto ela executa e permanece visível ao terminar, em segundos. Arraste o mouse ou segure Shift e use o clique ou as setas para marcar várias células, na horizontal e na vertical. Clique em `#` ou use `Ctrl+A` para selecionar todas as linhas carregadas que passam pelo filtro. Copiar, com ou sem cabeçalhos, leva só o bloco marcado. O menu do botão direito também copia os cabeçalhos desse bloco e exporta a grade para CSV, Excel, JSON, Markdown ou XML. No Excel, um código numérico com 12 dígitos ou mais, como uma conta, sai por extenso, sem notação científica.
- **Histórico, scripts e favoritos:** registre consultas, favorite scripts — inclusive os abertos de outra pasta — e organize os favoritos em grupos criados por você. Histórico, favoritos, scripts e configurações abrem no painel lateral, como conexões e agente, e a consulta continua aberta. Reabra consultas do SQL Server no banco salvo, quando registrado.
- **Atalhos e visual:** `Ctrl+N` abre uma nova consulta, `Ctrl+W` fecha a aba atual, `Ctrl+Tab` passa para a próxima consulta aberta, `Ctrl+Shift+Tab` volta para a anterior, `F5` e `Ctrl+Enter` executam, `Ctrl+Espaço` abre sugestões e `Ctrl+R` alterna a grade só da aba atual. Executar abre a grade dessa aba. `Ctrl` com `+` ou `-`, ou com a roda do mouse, muda o zoom. `Ctrl+0` volta ao zoom normal, o nível 0. A paleta de comandos e **Configurar atalhos de teclado** listam os atalhos da execução, do editor e da grade. Os comandos do aplicativo podem ser trocados; executar, o editor e a grade continuam com a combinação original. A divisória entre editor e resultados é redimensionável. Temas claro, escuro e do sistema.
- **Menu superior:** Arquivo, Editar, Ver e Ajuda reúnem os comandos do aplicativo em português. Use `Ctrl+Shift+P` para pesquisar ações pelo nome e `Ctrl+S` para salvar o script da aba atual. O botão direito na consulta abre o menu do editor. Um duplo clique na barra superior maximiza a janela.
- **Agente:** em Configurações, seção Agente, marque as conexões liberadas e adicione o GideonDB ao Cursor, VS Code, Claude ou Windsurf. O servidor local lista schemas, tabelas e colunas e executa uma consulta de leitura por vez. INSERT, UPDATE, DELETE e outros comandos de gravação são recusados. Senha, host e usuário não são enviados ao agente.
- **Gideon:** o painel lateral conversa com o ChatGPT (Codex CLI) ou o Claude (Claude Code) sobre catálogo, consultas, falhas e otimização. Ele pode receber, somente quando marcado pelo usuário, o SQL da aba, o trecho selecionado, o erro e um resumo limitado do resultado. As ferramentas do banco são somente leitura: conexões não liberadas, gravações, DDL e comandos de sistema são recusados. SQL sugerido pode ser aberto no editor para revisão, mas nunca é executado automaticamente. O painel usa apenas o MCP local `gideondb`; não carrega ferramentas de computador nem os outros MCPs configurados pelo usuário.
- **Histórico da Gideon:** toda conversa aparece no histórico local automaticamente e fica temporária por 24 horas após a última atualização. Use **Salvar conversa** para torná-la permanente ou **Salvar trecho** para preservar uma resposta/seleção; o botão **Histórico** permite abrir e excluir os itens.
- Nesta versão, a GideonAssistent exige uma licença local provisória, guardada no diretório de dados do usuário e vinculada ao usuário/computador que a recebeu. Instalações sem essa licença exibem que a funcionalidade estará disponível em breve; a emissão e a validação online de licenças ficam para uma etapa posterior.
- **Extensão:** `GideonDB-vscode.vsix` instala no VS Code e no Cursor. O painel usa as conexões do aplicativo ou conexões criadas na própria extensão, com a senha no cofre do editor. Uma consulta abre numa tela com o editor em cima e a grade embaixo. `Ctrl+N` abre outra consulta. `F5` na tela de consulta executa o SQL e não abre a escolha de depurador. O editor sugere palavras, schemas, tabelas e colunas como no aplicativo, enquanto se digita ou com Ctrl+Espaço. A grade traz o resultado inteiro, com seleção, filtro, ordenação, soma e média, e copia ou exporta em CSV, Excel, JSON, Markdown e XML. A senha continua no cofre do Windows e a consulta usa o host de drivers da instalação. O agente MCP continua só para leitura.
- **Atualizações:** o instalador de release verifica novas versões em segundo plano ao abrir. Você também pode verificar em **Configurações → Atualizações**. O app só instala depois da sua confirmação. Antes de substituir os arquivos, o instalador encerra o GideonDB e o Node desta instalação, inclusive quando esse Node foi aberto com o caminho estendido do Windows. Enquanto a cópia ocorre, esse executável não volta a subir.

## Instalação no Windows

Baixe o instalador de [Releases](https://github.com/MarcosAassis/GideonDB/releases) e execute-o em Windows 10 ou 11 com [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/). O pacote inclui o Node e os drivers; não é necessário instalar o Node separadamente. A assinatura de atualização do Tauri é independente da assinatura de código do Windows (Authenticode).

O arquivo `GideonDB-vscode.vsix` da página de Releases instala a extensão no VS Code e no Cursor. Para gerar o pacote a partir do código:

```powershell
corepack pnpm install
corepack pnpm --filter gideondb-vscode package
code --install-extension .\GideonDB-vscode.vsix
cursor --install-extension .\GideonDB-vscode.vsix
```

A instalação não inclui perfis, senhas, histórico nem dados dos bancos. No mesmo perfil do Windows, o aplicativo reaproveita os dados locais que já existirem. Em um perfil novo, cadastre uma conexão, selecione **Testar conexão** e, se o teste passar, clique em **Conectar**.

No SQL Server, o modo **Conta do Windows** usa NTLM com a conta informada (`DOMINIO\usuario`, `dominio/usuario` ou `usuario@dominio`). Ele não usa automaticamente a conta da sessão do Windows. No Oracle, o aplicativo começa no modo Thin e pode recorrer ao Instant Client se o servidor exigir criptografia nativa. Nesse caso, indique a pasta da `oci.dll` em `GIDEON_ORACLE_CLIENT` ou instale-a em `%USERPROFILE%\.gideondb\instantclient`.

No MySQL, a porta padrão é `3306`, o database inicial é opcional e o SSL valida o certificado por padrão. O explorador mostra os bancos acessíveis como schemas. O editor apresenta até 10.000 linhas do primeiro conjunto de resultados e avisa quando o resultado é limitado.

Quem instalou a 1.0.19 precisa baixar e instalar a 1.0.20 manualmente uma vez: aquela versão saiu com outra chave de atualização. Da 1.0.18 para trás, a atualização automática funciona.

## Desenvolvimento

Requisitos: Windows com WebView2, [Node.js 22 ou superior](https://nodejs.org/), Corepack/pnpm 10, [Rust](https://rustup.rs/) com toolchain MSVC e Visual Studio Build Tools com a carga **Desenvolvimento para desktop com C++**.

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm dev
corepack pnpm test
```

Os testes padrão usam bancos simulados e SQLite temporário. Os testes de interface usam Chrome ou Edge local; defina `CHROME_BIN` para indicar o executável. Se nenhum estiver disponível, esses testes são pulados.

Para testar o painel Gideon localmente, instale o Codex CLI (`codex login`) e/ou o Claude Code (`claude auth login`) e execute `corepack pnpm dev`. No aplicativo, libere uma conexão em **Configurações → Agente**, abra uma consulta e selecione **Gideon** na barra lateral. A integração remove chaves de API do ambiente do processo e usa o login salvo em cada CLI. Os serviços conectados e os modelos de cada conta são buscados automaticamente ao abrir o painel e ao voltar para a janela; sem CLI ou sem login, o painel mostra como habilitá-los.

Para a integração real do SQL Server, prepare uma instância descartável em `127.0.0.1` com os bancos `gideondb_test` e `gideondb_test_tab` e um login `gideondb_test` que possa acessá-los. Defina `GIDEONDB_SQLSERVER_TEST=1`, `GIDEONDB_SQLSERVER_TEST_PORT` e `GIDEONDB_SQLSERVER_TEST_PASSWORD` no ambiente de teste e rode `corepack pnpm --filter @gideondb/driver-host test:integration:sqlserver`.

Para a integração real do MySQL, prepare uma instância descartável em `127.0.0.1` com TLS ativo, o database `gideondb_mysql_test` e o usuário `gideondb_test` com permissões para criar tabelas e ler/gravar nesse database. O teste usa SSL obrigatório sem validar o certificado para aceitar o certificado autogerado da instância local. Defina `GIDEONDB_MYSQL_TEST=1`, `GIDEONDB_MYSQL_TEST_PORT` (padrão `3306`) e `GIDEONDB_MYSQL_TEST_PASSWORD`, e execute `corepack pnpm --filter @gideondb/driver-host test:integration:mysql`.

### Gerar e publicar o instalador

Para gerar o instalador de teste local, sem a assinatura de atualização:

```powershell
corepack pnpm build
corepack pnpm installer:root
```

O build gera um pacote NSIS em `apps/desktop/src-tauri/target/release/bundle/nsis/`. O segundo comando copia o pacote para a raiz.

Para uma release, use a chave privada que corresponde à chave pública de `tauri.conf.json`. Defina `TAURI_SIGNING_PRIVATE_KEY` (caminho ou conteúdo da chave) e `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. No computador em que a chave foi criada, o exemplo abaixo carrega a senha protegida pelo Windows:

```powershell
$signing = Join-Path $env:LOCALAPPDATA 'GideonDB\updater-signing'
$env:TAURI_SIGNING_PRIVATE_KEY = Join-Path $signing 'gideondb.key'
$password = Import-Clixml -LiteralPath (Join-Path $signing 'password.clixml')
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [System.Net.NetworkCredential]::new('', $password).Password
try {
    corepack pnpm build:release
} finally {
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY, Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
}
```

O comando gera o `.exe`, o `.exe.sig` e o `latest.json` em `apps/desktop/src-tauri/target/gideondb-release/v<versão>/`. Depois de enviar ao GitHub o commit correspondente ao build, crie a tag `v<versão>` nesse commit e publique **os três arquivos juntos** como a última release estável em [GitHub Releases](https://github.com/MarcosAassis/GideonDB/releases). Em cada release futura, incremente a versão em `apps/desktop/src-tauri/tauri.conf.json` e assine com **a mesma chave**. Guarde um backup seguro da chave privada e da senha fora do repositório: a cópia da senha protegida pelo Windows não pode ser aberta em outra conta ou máquina.

## Arquitetura e dados locais

- [`apps/desktop`](apps/desktop): interface React, TypeScript e Monaco, executada no Tauri.
- [`apps/desktop/src-tauri`](apps/desktop/src-tauri): núcleo Rust, SQLite, cofre do sistema e supervisão do processo de drivers.
- [`services/driver-host`](services/driver-host): processo Node que se comunica com PostgreSQL, Oracle, SQL Server e MySQL.
- [`packages/contracts`](packages/contracts) e [`packages/dialects`](packages/dialects): tipos internos e regras por dialeto.
- [`apps/vscode`](apps/vscode): extensão para o VS Code e o Cursor.

No Windows, conexões, histórico e scripts ficam em `%APPDATA%\com.gideondb.desktop\gideondb.sqlite`. As senhas de conexão ficam no Gerenciador de Credenciais do Windows, não no SQLite. O histórico guarda o texto SQL das execuções. Para impedir gravações no banco, use um login sem esse privilégio; a confirmação do editor não substitui permissões do servidor.

## O que pode vir a seguir

- **Editor e grade:** redimensionar colunas. Formatar SQL ainda não está disponível.
- **Consulta entre conexões:** join somente leitura entre conexões já abertas, como SQL Server e Oracle. Cada trecho roda no próprio banco e o resultado é juntado no aplicativo.
- **Extensão:** publicar o pacote na loja do VS Code e do Cursor.
- **Favoritos:** colocar a consulta no grupo arrastando ou selecionando, sem o combo de cada item.
- **Resultados grandes:** reduzir o uso de memória e exportar por fluxo.
- **Distribuição:** validar ARM64, assinar o instalador com Authenticode e automatizar a publicação de releases e os testes com bancos descartáveis.

O [checklist de melhorias](MELHORIAS.md) detalha o que já foi feito e o que está pendente.
