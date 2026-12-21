# Plano de melhorias do GideonDB

Documento criado a partir da análise do projeto em 18 de dezembro de 2026.

## Prioridade imediata

### 1. Corrigir a suíte Rust de migração

- Corrigir o fixture do teste `migra_v5_para_mysql_sem_perder_conexao_grupo_ou_favorito` em `apps/desktop/src-tauri/src/db.rs`.
- O cenário declara a versão 5 do banco, mas não cria a tabela `scripts` criada nas migrações anteriores.
- Resultado atual: o teste Rust falha ao chamar `list_scripts`.
- Critério de conclusão: `corepack pnpm test` terminar sem falhas.

### 2. Criar integração contínua

- Adicionar workflow versionado em `.github/workflows`.
- Executar no mínimo:
  - build dos pacotes compartilhados;
  - testes do desktop;
  - testes do `driver-host`;
  - testes Rust;
  - checagem e testes da extensão VS Code/Cursor;
  - build web do desktop.
- Incluir testes reais de SQL Server e MySQL em ambientes descartáveis quando possível.
- Fazer o CI falhar em warnings importantes de compilação ou contratos incompatíveis.

### 3. Unificar as regras de segurança SQL

- Centralizar a detecção de comandos destrutivos em um único módulo compartilhado.
- Garantir confirmação para comandos escritos depois de CTEs em:
  - aplicativo desktop;
  - extensão VS Code/Cursor;
  - futuras interfaces.
- Reforçar a validação de conexões somente leitura para não depender apenas da primeira palavra da consulta.
- Adicionar testes para `WITH ... UPDATE`, `WITH ... DELETE`, `WITH ... MERGE` e chamadas aninhadas.
- Manter a regra de que confirmação visual não substitui permissões do banco.

## Prioridade alta

### 4. Reduzir o uso de memória em resultados grandes

- Evitar que frontend e host mantenham todas as páginas simultaneamente.
- Manter apenas uma janela de linhas na grade quando possível.
- Criar exportação em fluxo, diretamente do host para o arquivo.
- Permitir valores completos na exportação, sem depender do limite de exibição da célula.
- Avaliar armazenamento temporário em disco para consultas muito grandes.
- Substituir o limite fixo de 10.000 linhas do MySQL por paginação real ou deixar o limite explícito na interface.

### 5. Definir o comportamento do timeout de comando

- Atualmente o valor é salvo, enviado ao host e usado principalmente em operações de conexão/metadados.
- As consultas do usuário ficam sem timeout automático e continuam até terminar, serem canceladas ou perderem a conexão.
- Escolher uma das alternativas:
  - renomear para algo como “timeout de catálogo/metadados”; ou
  - implementar timeout real por adaptador, com cancelamento seguro.
- Documentar as diferenças de comportamento entre PostgreSQL, Oracle, SQL Server e MySQL.

### 6. Validar e gerar contratos automaticamente

- Reduzir a duplicação entre:
  - `packages/contracts/src/index.ts`;
  - `apps/desktop/src-tauri/src/models.rs`;
  - payloads do `driver-host`;
  - host da extensão.
- Gerar JSON Schema ou contratos versionados.
- Validar requisições e respostas em modo de desenvolvimento.
- Detectar quando um host antigo estiver sendo usado pelo aplicativo.
- Adicionar teste de compatibilidade entre Rust, TypeScript, Node e extensão.

### 7. Modularizar os arquivos maiores

Dividir responsabilidades dos módulos mais concentrados:

- `QueryWorkspace.tsx`:
  - estado das abas;
  - execução e cancelamento;
  - divisão de tela;
  - scripts e favoritos;
  - exportação;
  - menus e diálogos.
- `ResultGrid.tsx`:
  - seleção;
  - filtro e ordenação;
  - virtualização;
  - estatísticas;
  - menu contextual.
- `db.rs` e `commands.rs`:
  - conexões;
  - histórico;
  - scripts;
  - configurações;
  - arquivos;
  - atualizações.

## Prioridade média

### 8. Melhorar o bundle inicial

- O build web gera um bundle JavaScript principal de aproximadamente 3,65 MB.
- Usar `dynamic import()` para telas e funcionalidades pouco usadas.
- Carregar Monaco sob demanda quando o editor for aberto.
- Separar dependências pesadas em chunks previsíveis.
- Medir o impacto no tempo de inicialização do aplicativo.

### 9. Tornar o MCP mais previsível para respostas grandes

- O MCP acumula o resultado em memória antes de formatá-lo.
- A resposta final é limitada a aproximadamente 120 mil caracteres.
- Documentar esse limite ou implementar paginação no protocolo da ferramenta.
- Informar claramente quando a resposta foi truncada por tamanho.
- Evitar conectar novamente sem necessidade e liberar sessões quando o cliente ficar inativo.

### 10. Melhorar a grade de resultados

- Redimensionar colunas.
- Virtualizar também as colunas, além das linhas.
- Permitir ordenação local explícita e indicar que ela não reexecuta o SQL.
- Mostrar valores longos completos em uma visualização secundária.
- Melhorar a navegação por teclado e leitores de tela.

### 11. Completar recursos do editor

- Formatação SQL por dialeto.
- Ir para definição de tabela, coluna e schema.
- Foco rápido no seletor de banco.
- Atalhos para comentar e descomentar já existentes, mas documentar e testar todos os conflitos com o Monaco.

## Prioridade de produto

### 12. Consulta entre conexões

Implementar join somente leitura entre conexões já abertas:

- executar cada parte no banco de origem;
- trazer somente as colunas necessárias;
- juntar os resultados no aplicativo;
- deixar claro que não existe transação única entre bancos;
- impor limites de memória e quantidade de linhas;
- impedir qualquer gravação cruzada.

### 13. Melhorar grupos de favoritos

- Permitir arrastar uma consulta para um grupo.
- Permitir selecionar o grupo diretamente na lista.
- Evitar depender de um combo dentro de cada item.
- Permitir reorganização da ordem dos grupos.

### 14. Publicar a extensão

- Automatizar a geração do `.vsix`.
- Validar o pacote em VS Code e Cursor.
- Publicar na loja do VS Code.
- Avaliar publicação no marketplace do Cursor.
- Manter a versão da extensão independente, mas compatível com a versão mínima do host.

## Distribuição e segurança

### 15. Fortalecer o processo de release

- Automatizar incremento e validação de versões.
- Validar instalação completa em Windows x64.
- Validar instalação em ARM64.
- Assinar o instalador com Authenticode.
- Manter assinatura do updater com a mesma chave.
- Publicar instalador, assinatura e `latest.json` como uma unidade.
- Testar atualização cancelada, interrompida e repetida.

### 16. Melhorar a política de somente leitura

- Preferir credenciais de banco sem permissão de escrita.
- Quando suportado, usar configuração nativa de sessão somente leitura em todos os drivers.
- Cobrir Oracle e SQL Server com testes específicos para CTEs que escrevem.
- Não tratar a confirmação do editor como mecanismo de autorização.

## Ordem recomendada de execução

1. Corrigir o teste Rust de migração.
2. Criar CI e incluir a extensão na validação raiz.
3. Unificar e testar as regras de segurança SQL.
4. Resolver a decisão sobre timeout de comando.
5. Reduzir memória e implementar exportação em fluxo.
6. Modularizar `QueryWorkspace`, `ResultGrid`, `db.rs` e `commands.rs`.
7. Automatizar contratos e releases.
8. Implementar melhorias de produto: grade, editor, favoritos, MCP e consulta entre conexões.
