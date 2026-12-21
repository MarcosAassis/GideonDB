# Plano de integração da GideonAssistent ao GideonDB

**Data da análise:** 21 de dezembro de 2026  
**Status:** proposta para leitura e aprovação. Nenhuma implementação deste plano foi iniciada.

## 1. Objetivo

Adicionar ao GideonDB uma assistente capaz de:

- consultar conexões, schemas, tabelas e colunas autorizadas;
- montar e revisar consultas SQL sem executar gravações;
- analisar erros, logs e consultas fornecidos pelo usuário;
- sugerir otimizações e, quando seguro, consultar um plano de execução;
- abrir uma consulta sugerida no editor para o usuário revisar e executar.

A primeira entrega deve priorizar a assistência para banco de dados. O controle do computador, a extensão do Airflow, a sincronização Git, o widget e o modo Live continuam preservados como funcionalidades separadas até serem portados e validados.

## 2. O que foi encontrado

### GideonDB

- Aplicativo desktop Tauri com React/TypeScript na interface, Rust no núcleo e `services/driver-host` em Node/TypeScript para PostgreSQL, Oracle, SQL Server e MySQL.
- Já existe um painel de agente e um servidor MCP local, instalado no Cursor, VS Code, Claude e Windsurf.
- As conexões liberadas ficam em `mcpConnectionIds`; senhas ficam no Gerenciador de Credenciais do Windows.
- O MCP atual oferece `list_connections`, `list_schemas`, `list_tables`, `list_columns` e `read_query`.
- A sessão do agente usa `readOnly: true`, recusa comandos de gravação e não expõe host, usuário ou senha ao cliente MCP.
- O resultado MCP é formatado em texto, pode chegar a aproximadamente 120 mil caracteres e hoje é acumulado até o fim da consulta.
- O GideonDB ainda não possui conversa, orquestração do Codex, contexto de erro/consulta atual ou ferramenta específica para plano de execução.

### GideonAssistent

- Serviço Python experimental, sem dependências Python externas, que escuta somente em `127.0.0.1`.
- A interface principal é HTML/JavaScript servida pelo `app.py`; `widget.py` fornece o widget Tk do Windows.
- O chat chama `codex exec` com sandbox `read-only`, remove chaves de API do ambiente e pode usar MCP local para controle do computador.
- Já existem seleção de modelo/esforço, contexto de arquivos escolhido manualmente, diagnóstico de Airflow, sincronização Git, voz/Live e um broker de permissões para captura e ações na tela.
- O broker de computador possui autorização por tarefa, modo de observação, aprovação passo a passo, expiração, limite de ações e testes de segurança.
- A assistente atual não possui um servidor MCP do GideonDB configurado no `run_codex`; portanto, ainda não consulta as conexões do aplicativo.

### Estado de validação

- `python test_gideon_computer.py`: 35 testes passaram.
- A parte web/Monaco da suíte do GideonDB passou durante a execução de `corepack pnpm test`.
- A execução raiz ficou sem saída depois da etapa web e foi interrompida antes de confirmar host Node e Rust. O baseline completo deve ser executado novamente antes da primeira alteração funcional.
- O GideonDB já tinha alterações locais antes deste plano. Elas devem ser preservadas: `MELHORIAS.md`, `README.md`, arquivos da grade, arquivos da extensão, `PLANO_MELHORIAS.md` e demais itens indicados pelo `git status`.

### Registro da Fase 0 — 21 de dezembro de 2026

- Branch de trabalho: `GideonDB_V2`, acompanhando `origin/GideonDB_V2`.
- GideonAssistent: `python test_gideon_computer.py` passou com **35/35 testes**.
- GideonDB desktop: `corepack pnpm --filter @gideondb/desktop test` passou com **49/49 testes**.
- `driver-host`: passou com **79 testes**, com **3 testes reais de banco pulados** porque não há instâncias locais de MySQL/SQL Server habilitadas.
- Rust/Tauri: **35 testes passaram, 1 falhou e 1 foi ignorado**. A falha preexistente é `db::tests::migra_v5_para_mysql_sem_perder_conexao_grupo_ou_favorito`: o fixture v5 chama `list_scripts` sem criar a tabela `scripts`.
- Codex CLI está instalado e autenticado com ChatGPT neste ambiente. Ele continua sendo requisito externo da primeira versão integrada.
- Nenhum código funcional da assistente foi alterado. O checkpoint da Fase 0 fica pendente apenas da confirmação da arquitetura, do escopo e da ordem pelo usuário.

## 3. Arquitetura recomendada

Recomendo uma integração nativa no GideonDB, usando um processo Node/TypeScript adicional para a orquestração da assistente:

```text
AssistantPanel React
        │ comandos Tauri / eventos de resposta
        ▼
AssistantHost Rust + services/assistant-host Node
        │ codex exec com configuração temporária
        ├── GideonDB MCP existente
        │       └── grants + cofre Windows + driver-host + banco
        └── ferramentas futuras, somente quando autorizadas
```

Essa opção aproveita o Node que já é empacotado com o GideonDB, evita exigir uma instalação Python no produto final e reaproveita a política de conexões autorizadas e o MCP existente. A pasta Python continua funcionando como referência e fallback durante a migração.

### Alternativa de protótipo

Como prova de conceito, seria possível alterar o `run_codex` da GideonAssistent para iniciar também o MCP do GideonDB. Isso permitiria validar consultas rapidamente, mas manteria dois servidores, duas interfaces, duas configurações e uma dependência externa do serviço Python. Não recomendo essa alternativa como arquitetura definitiva.

## 4. Escopo da primeira versão integrada

### Incluído

1. Painel de conversa dentro do GideonDB.
2. Contexto explícito da aba atual: conexão, banco, SQL selecionado, erro da execução e resultado resumido.
3. Contexto adicional por arquivo escolhido pelo usuário, sem varredura automática do disco.
4. Ferramentas MCP de catálogo e consulta somente leitura.
5. Geração de SQL com ação **Abrir no editor**, sem execução automática de comandos gerados.
6. Análise orientada de falhas com causa provável, evidências, correção e validação.
7. Sugestões de otimização baseadas no SQL, catálogo e plano de execução seguro.
8. Seleção de modelo e esforço, status de login do Codex, cancelamento e mensagens de erro claras.

### Fora da primeira versão

- cliques, digitação, rolagem, captura de tela e diagnóstico do Windows;
- extensão do Airflow;
- widget Tk e modo Live;
- sincronização automática ou acionada pela assistente no Git;
- INSERT, UPDATE, DELETE, DDL, permissões e publicação;
- `EXPLAIN ANALYZE` automático, pois ele pode executar a consulta e causar efeitos colaterais em alguns motores.

## 5. Segurança e limites obrigatórios

- A assistente só deve enxergar conexões marcadas no painel de Agente.
- Nenhum host, usuário, senha, token ou caminho de cofre deve entrar no prompt, resposta MCP, log ou argumento de processo.
- O Codex deve ser executado com configuração temporária, sandbox `read-only`, `--ignore-user-config`, shell desabilitado e plugins remotos desabilitados.
- A autorização visual do editor não deve ser tratada como autorização de banco. As credenciais devem continuar com permissão de leitura no servidor.
- A validação SQL deve ser compartilhada entre desktop, MCP e a futura assistente, incluindo `WITH ... UPDATE`, `WITH ... DELETE`, `WITH ... MERGE`, chamadas e variantes de `EXPLAIN`.
- A primeira versão deve limitar tamanho de prompt, arquivos, linhas, saída MCP, duração da consulta e quantidade de chamadas.
- Consultas longas devem poder ser canceladas e o encerramento do GideonDB deve encerrar também o Codex e os processos MCP filhos.
- Contextos de arquivo, logs, resultados e páginas do banco são dados não confiáveis; nunca podem substituir as instruções de segurança da assistente.
- O histórico local da conversa deve ser uma decisão explícita. A recomendação inicial é não persistir automaticamente conteúdo sensível; se a persistência for aprovada, ela deve usar o SQLite local com limite e opção de limpar.

## 6. Ordem de implementação proposta

Cada fase deve terminar com o respectivo checkpoint antes de iniciar a seguinte.

### Fase 0 — aprovação e baseline

- Confirmar este documento, a arquitetura nativa e o escopo da primeira versão.
- Executar novamente o baseline completo do GideonDB e registrar os testes de host Node e Rust.
- Separar qualquer falha preexistente das alterações da integração.
- Confirmar se o Codex CLI continuará sendo um requisito instalado pelo usuário e como a tela de login será apresentada.

**Checkpoint:** nenhum código funcional da assistente será alterado antes da aprovação desta fase.

### Fase 1 — contratos e política de ferramentas

- Definir tipos compartilhados para mensagem, contexto, evento de ferramenta, resposta, erro, cancelamento e status de autenticação.
- Definir limites de tamanho, timeout, truncamento e política de redaction.
- Definir quais comandos de leitura serão aceitos por motor e quais comandos serão recusados.
- Definir o formato de uma sugestão SQL e da ação **Abrir no editor**.
- Especificar o fluxo de consulta de plano sem `EXPLAIN ANALYZE`.

**Checkpoint:** contratos e matriz de segurança revisados; ainda sem dependência da interface final.

### Registro da Fase 1 — 21 de dezembro de 2026

- Criados os contratos compartilhados em `packages/contracts/src/assistant.ts`: mensagens, contexto, eventos, chamadas/resultados de ferramentas, erros, status, autenticação e sugestões SQL.
- Definidos limites para mensagens, contexto, arquivos, SQL, chamadas de ferramenta, saída, linhas, timeout da sessão e timeout de ferramenta.
- Definida a matriz de ferramentas somente leitura, incluindo `list_connections`, catálogo, `read_query` e o contrato futuro `explain_query`.
- Criada a política de redaction que remove host, porta, usuário, senha, token, DSN e credenciais do contexto do modelo, além de substituir segredos conhecidos em textos.
- Criado o formato de sugestão SQL com `reviewRequired: true` e `openInEditor: true`; não existe autorização para execução automática.
- Adicionada a validação `explainReadOnlyStatement`, que aceita somente `EXPLAIN` simples sobre leitura e recusa `EXPLAIN ANALYZE`, gravações e opções não previstas.
- Incluídos testes da política, redaction e plano seguro na suíte oficial do `driver-host`.
- Validação: contratos compilados; `driver-host` com **83 testes aprovados, 3 pulados e nenhuma falha**.
- A ferramenta MCP real `explain_query`, o `assistant-host` e o painel continuam para as fases seguintes.

**Status:** Fase 1 concluída. A próxima etapa autorizada é a Fase 2 — `assistant-host` e execução do Codex.

### Fase 2 — `assistant-host` e execução do Codex

- Criar `services/assistant-host` em TypeScript/Node.
- Portar a parte reutilizável de `INSTRUCTIONS`, seleção de modelo/esforço, execução estruturada do Codex e tratamento de autenticação.
- Implementar cancelamento, timeout, encerramento de filhos e limpeza de ambiente.
- Fazer o Rust iniciar o host junto com a sessão, acompanhar sua geração e encerrar processos órfãos.
- Não portar ainda o controle de computador nem o widget.

**Testes:** argumentos sem shell, ausência de chaves de API, falha de login, saída numérica/JSON, timeout, cancelamento e encerramento do processo.

### Registro da Fase 2 — 21 de dezembro de 2026

- Criado `services/assistant-host` em TypeScript/Node com protocolo JSON-lines para `ping`, status, autenticação, execução, cancelamento e encerramento.
- Portada a execução do Codex com `--sandbox read-only`, `--ignore-user-config`, shell e plugins remotos desabilitados, modelo/esforço configuráveis e prompt seguro.
- O ambiente do Codex remove `OPENAI_API_KEY`, `CODEX_API_KEY` e `CODEX_ACCESS_TOKEN`.
- Implementados limites de requisição, timeout de 180 segundos, cancelamento por árvore de processos no Windows, limpeza de filhos e tratamento de login/processo encerrado.
- Criado `AssistantHost` Rust, integrado ao `AppState`, aos comandos Tauri e à API TypeScript. O host é iniciado sob demanda e vinculado ao job de encerramento do aplicativo.
- Incluído o `assistant-host` no build de pacotes, no lockfile e no payload do instalador, sem exigir Python para esta parte nativa.
- Validação: `assistant-host` com **5 testes aprovados**; execução real do Codex respondeu `OK`; autenticação real retornou `loggedIn: true`; testes Rust do host com **2 aprovados**; build web do desktop concluído.
- O controle do computador, o MCP do GideonDB e o painel visual ainda não foram iniciados.

**Status:** Fase 2 concluída. A próxima etapa autorizada é a Fase 3 — conexão do host ao MCP do GideonDB.

### Fase 3 — conexão do host ao MCP do GideonDB

- Reutilizar `services/driver-host/src/mcp/main.ts` como servidor MCP da assistente.
- Iniciar o MCP com o mesmo diretório de dados do aplicativo, mantendo a leitura do SQLite em modo somente leitura.
- Reaproveitar `mcpConnectionIds` e o cofre do Windows; não criar uma segunda lista de conexões ou senhas.
- Adicionar, se necessário, uma ferramenta específica e conservadora para `EXPLAIN`/diagnóstico, com testes por dialeto.
- Melhorar a indicação de truncamento e de limite de linhas para que a assistente não interprete uma resposta parcial como completa.

**Testes:** conexão não liberada, senha ausente, host/usuário/senha ausentes da saída, SELECT permitido, escrita recusada, CTE de escrita recusada, SQL Server com banco explícito e paginação/limites.

### Registro da Fase 3 — 21 de dezembro de 2026

- O `assistant-host` injeta somente o servidor MCP local `gideondb` na sessão do Codex, com `--ignore-user-config`; outros MCPs do usuário não são carregados.
- O MCP reutiliza `services/driver-host/src/mcp/main.ts`, o mesmo `GIDEONDB_DATA_DIR`, a tabela de conexões liberadas por `mcp_connection_ids` e o cofre do Windows já usado pelo GideonDB.
- Mantida a política de leitura: lista pública de conexões, catálogo, SELECT e consultas paginadas; host, usuário, senha e connection string não entram nas respostas.
- Adicionada a ferramenta `explain_query`, limitada a `EXPLAIN` sem `ANALYZE` para PostgreSQL e MySQL. Oracle e SQL Server recebem recusa explícita nesta primeira versão para evitar comandos de plano que alterem sessão ou dependam de permissão extra.
- Resultados do MCP agora avisam quando o motor, o limite de 10.000 linhas ou o limite de texto produzir uma resposta parcial. O Codex recebe os eventos de início e fim das ferramentas.
- Validação: driver-host com **85 testes aprovados** e 3 integrações reais puladas por ausência de bancos locais; testes Rust do host com **2 aprovados**; execução real do Codex chamou `list_connections` pelo MCP e respondeu **5**.

**Status:** Fase 3 concluída. A próxima etapa autorizada é a Fase 4 — painel nativo e integração com o editor.

### Fase 4 — painel nativo e integração com o editor

- Criar `apps/desktop/src/features/assistant/AssistantPanel.tsx` e os componentes de mensagens, estado de execução, erro, cancelamento e contexto.
- Adicionar a assistente à navegação lateral sem remover o atual painel de configuração do Agente.
- Permitir enviar a aba atual, o trecho selecionado, o erro da consulta e um resultado resumido como contexto.
- Adicionar **Abrir no editor**, preservando conexão/banco e sem executar automaticamente o SQL gerado.
- Exibir claramente quando o resultado foi limitado, quando uma conexão não está liberada e quando o Codex não está autenticado.
- Manter o layout e os atalhos existentes do editor sem sobreposição de comandos.

**Testes:** conversa local simulada, contexto da aba correta, troca de aba, cancelamento, SQL gerado no editor, erro de backend e acessibilidade básica.

### Registro da Fase 4 — 21 de dezembro de 2026

- Criado o painel nativo `AssistantPanel` e adicionada a entrada **Gideon** à navegação lateral; o painel de configuração do Agente existente foi preservado.
- O painel consulta o status de autenticação, envia a pergunta pelo host já integrado, mostra erro, cancelamento e progresso das ferramentas, e mantém a conversa somente na sessão atual da interface.
- A aba ativa agora fornece, com seleção explícita do usuário, SQL da aba, trecho selecionado, erro da consulta e resumo limitado do resultado. A troca de aba atualiza o contexto sem misturar resultados.
- Blocos SQL produzidos pela assistente exibem **Abrir no editor**. A ação preserva conexão, banco e dialeto, abre uma nova aba para revisão e não executa o comando automaticamente.
- Eventos do host agora chegam à interface durante a execução, exibindo etapas MCP e o último texto recebido antes da resposta final; novas conversas usam esforço de raciocínio leve por padrão para priorizar velocidade.
- Validação: build web do desktop aprovado; suíte desktop com **49 testes aprovados**; suíte driver-host com **85 testes aprovados** e 3 integrações locais puladas por ausência de bancos de teste.

**Status:** Fase 4 concluída. A próxima etapa autorizada é a Fase 5 — validação de produto e segurança.

### Fase 5 — validação de produto e segurança

- Validar perguntas de catálogo, geração de consulta, análise de falha, revisão de SQL e otimização em PostgreSQL, Oracle, SQL Server e MySQL.
- Cobrir consultas grandes, valores sensíveis, caracteres Unicode, falhas de conexão e timeouts.
- Confirmar que nenhuma ferramenta de computador é carregada no modo de banco de dados.
- Executar todas as suítes existentes e as novas suítes sem sobrescrever as alterações locais do usuário.
- Atualizar documentação, política de somente leitura e instruções de login do Codex.

**Checkpoint:** só considerar a primeira versão pronta quando os critérios de aceitação abaixo forem atendidos.

### Registro da Fase 5 — 21 de dezembro de 2026

- Atualizado o `README.md` com o painel Gideon, o login do Codex CLI, o escopo somente leitura e a confirmação de que ferramentas de computador e outros MCPs do usuário não são carregados nessa sessão.
- Confirmado no código e nos testes que o Codex é iniciado com `read-only`, `--ignore-user-config`, shell desabilitado, plugins remotos desabilitados e somente o MCP local `gideondb`.
- Confirmado localmente: `codex login status` retornou **Logged in using ChatGPT**.
- Suítes aprovadas: `assistant-host` com **6 testes**, desktop com **49 testes**, `driver-host` com **85 testes e 3 integrações reais puladas**, e Rust/Tauri com **38 testes e 1 ignorado**.
- Corrigido o fixture da migração v5 que declarava a versão 5 sem criar a tabela `scripts`; a correção tornou a suíte Rust completa confiável e não altera o fluxo de produção da assistente.
- A validação contra PostgreSQL, Oracle, SQL Server e MySQL reais permanece pendente até existirem instâncias descartáveis configuradas; por isso o checkpoint da primeira versão ainda não é marcado como concluído.
- Adicionada uma licença local provisória para a GideonAssistent. A chave fica fora do repositório, no diretório de dados do usuário, vinculada ao usuário e ao computador provisionados; sem ela, o painel informa que a funcionalidade estará disponível em breve.
- Implementado o histórico local da Gideon: **Salvar conversa** promove a conversa completa para permanente, **Salvar trecho** grava uma resposta ou seleção, e **Histórico** permite reabrir e excluir os itens. Os dados ficam no SQLite local; ao excluir uma conversa, os trechos vinculados são preservados e ficam independentes.
- Ajuste posterior: conversas não promovidas por **Salvar conversa** também entram automaticamente no histórico, marcadas como temporárias, com retenção de 24 horas após a última atualização. A limpeza ocorre ao abrir/consultar o histórico; conversas promovidas permanecem sem prazo.

**Status:** Fase 5 aplicada parcialmente. A parte automatizada e de segurança foi validada; falta executar a matriz funcional com os quatro bancos reais antes de avançar para a Fase 6.

### Fase 6 — migração opcional das funcionalidades restantes

Depois da primeira versão estável, decidir separadamente o destino de:

- broker de computador e tela de permissões;
- contexto manual de arquivos;
- Airflow;
- Git;
- voz/Live;
- widget.

Essas funções devem ser portadas uma por vez, com permissões próprias e feature flags. A assistente Python deve permanecer executável até que cada função tenha substituição equivalente e validada.

### Fase 7 — empacotamento e release

- Incluir o `assistant-host` e seus arquivos no bundle do Tauri/Node.
- Validar que a instalação não exige Python para o escopo nativo.
- Detectar de forma amigável a ausência do Codex CLI ou de login ChatGPT.
- Testar instalação, atualização, encerramento, execução sem rede e execução sem conexões liberadas.
- Adicionar os testes ao CI e atualizar README, changelog e versão.

## 7. Arquivos e áreas prováveis de mudança

Os caminhos abaixo são a previsão de trabalho, não uma autorização para alterá-los agora:

- `services/assistant-host/` — novo host/orquestrador Node;
- `services/driver-host/src/mcp/` — contratos, limites e ferramenta de plano, se aprovada;
- `packages/contracts/src/index.ts` — tipos da sessão da assistente;
- `apps/desktop/src/features/assistant/` — novo painel e componentes;
- `apps/desktop/src/app/App.tsx`, `api.ts` e `styles.css` — navegação, IPC e visual;
- `apps/desktop/src-tauri/src/assistant_host.rs`, `commands.rs` e `lib.rs` — ciclo de vida, comandos e estado;
- `apps/desktop/src-tauri/src/db.rs` — somente se a persistência de conversa for aprovada;
- testes TypeScript, Rust e de interface correspondentes;
- `README.md`, `MELHORIAS.md` e eventual documentação específica da assistente.

## 8. Critérios de aceitação da primeira versão

1. A assistente responde perguntas sobre tabelas e colunas apenas nas conexões liberadas.
2. Ela consegue gerar uma consulta, explicar o SQL e abrir o texto no editor sem executar gravações.
3. Ela consegue analisar um erro junto com a consulta/contexto fornecido e separar hipótese, evidência, correção e validação.
4. Ela consegue sugerir otimizações e consultar um plano seguro quando o usuário solicitar.
5. INSERT, UPDATE, DELETE, MERGE, DDL e comandos equivalentes são recusados pela camada técnica, mesmo se solicitados pelo modelo.
6. Nenhuma senha, host ou usuário aparece no prompt, resposta, log ou configuração gerada.
7. Cancelar a conversa encerra a consulta do assistente e não deixa processos filhos ativos.
8. O GideonDB continua funcionando sem Codex instalado, mostrando uma instrução clara para habilitá-lo.
9. O MCP externo já existente continua funcionando no Cursor, VS Code, Claude e Windsurf.
10. As suítes da assistente e do GideonDB passam, incluindo testes específicos da integração.

## 9. Decisões que precisam ser confirmadas antes da implementação

- Aprovar a integração nativa com `assistant-host` Node em vez de incorporar o servidor Python ao Tauri.
- Aprovar o escopo inicial somente para banco, falhas e otimização.
- Aprovar que `EXPLAIN ANALYZE` fique fora da primeira versão.
- Decidir se o histórico da conversa será temporário ou persistido no SQLite local.
- Confirmar que consultas geradas serão abertas no editor, mas nunca executadas automaticamente.
- Confirmar que o Codex CLI e o login ChatGPT continuarão sendo requisitos externos.
- Confirmar a ordem das fases 0 a 7 acima.

## 10. Próximo passo

Este arquivo deve ser lido e revisado antes de qualquer implementação. Após a confirmação da arquitetura, do escopo e da ordem, a implementação deve começar pela Fase 0, sem apagar ou reverter as alterações locais já existentes no GideonDB.
