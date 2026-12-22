# Melhorias sugeridas para o GideonDB

Escrito em 22 de dezembro de 2026, sobre a versão 1.0.19 mais as alterações locais que conectam o Claude à Gideon.

Cobre o produto inteiro: dados, segurança, editor, grade, catálogo, conexões, Gideon, extensão, qualidade e distribuição. O [MELHORIAS.md](MELHORIAS.md) continua como checklist do que foi feito, e o [PLANO_MELHORIAS.md](PLANO_MELHORIAS.md) como plano técnico. Itens que já estavam neles aparecem marcados com **(já planejado)**.

**Esforço:** P até meio dia, M de um a três dias, G mais que isso. São estimativas aproximadas, sem contar a validação em bancos reais.

**Como cada problema foi verificado:**

- **Testado:** executei o código do projeto e vi o comportamento, sem banco real.
- **Leitura:** está claro no código, mas não executei.

## Resumo: o que fazer primeiro

| Ordem | Item | Por quê | Esforço |
| --- | --- | --- | --- |
| 1 | 1.1 Datas deslocadas no PostgreSQL e no Oracle | A grade mostra e exporta valor errado | P |
| 2 | 1.2 Colunas com o mesmo nome no PostgreSQL | Um `JOIN` mostra o dado da tabela errada | P |
| 3 | 1.3 SQL reenviado após queda da conexão | Pode gravar duas vezes | P |
| 4 | 1.4 Somente leitura que aceita gravação | A proteção falha no Oracle e no SQL Server | M |
| 5 | 1.5 Confirmação que não aparece | Comandos perigosos passam direto | M |
| 6 | 7.1 Gideon recusa perguntas legítimas | Atrapalha o uso diário | P |
| 7 | 7.2 Dados enviados ao modelo sem escolha | Privacidade | M |
| 8 | 9.1 Testes completos e CI | Evita que os itens acima voltem | M |

## 1. Correções urgentes: dados e segurança

### 1.1 Datas deslocadas — P

**PostgreSQL: testado. Oracle: leitura.** O driver devolve um `Date` do JavaScript no fuso local, e `formatCell` o converte para UTC. No fuso de São Paulo:

| Valor no banco | O que o GideonDB mostra |
| --- | --- |
| `date` 2025-01-01 | `2025-01-01T03:00:00.000Z` |
| `timestamp` 2025-01-01 10:00:00 | `2025-01-01T13:00:00.000Z` |

O mesmo valor vai para cópia, exportação, filtro e respostas da Gideon. O `date` ainda ganha uma hora que não existe. Os microssegundos do PostgreSQL também se perdem, porque o `Date` só guarda milissegundos.

**Solução:** receber datas como texto do próprio banco, como o MySQL já faz com `dateStrings`. No PostgreSQL, trocar os conversores dos tipos 1082, 1114 e 1184. No Oracle, usar `fetchTypeHandler`. No SQL Server, conferir com um banco real e exibir sem o `T` e o `Z`.

### 1.2 Colunas com o mesmo nome no PostgreSQL — P

**Testado com cliente simulado.** O adaptador lê cada linha como objeto, em que um nome só pode existir uma vez. Em `SELECT a.id, b.id FROM a JOIN b ...`, as duas colunas mostram o valor de `b.id`. Não há aviso.

**Solução:** pedir as linhas como lista (`rowMode: "array"`) e ler por posição. O MySQL já funciona assim.

### 1.3 SQL reenviado após queda da conexão — P

**Leitura.** Em `commands.rs`, `execute_sql` reconecta e envia o mesmo SQL quando a sessão cai. Isso é ótimo para um `SELECT`. Mas, se a queda ocorrer durante um `INSERT` ou `UPDATE`, o banco pode já ter gravado, e o segundo envio grava de novo.

**Solução:** reenviar sozinho apenas quando a sessão já estava fechada antes do envio, ou quando o comando é de leitura. Nos outros casos, reconectar e avisar: "A conexão caiu durante a execução. Verifique se o comando foi aplicado antes de repetir."

### 1.4 Somente leitura que aceita gravação — M **(já planejado, com evidência nova)**

**Testado.** No Oracle e no SQL Server, a verificação olha só a primeira palavra do comando. Uma conexão somente leitura deixa passar:

- `WITH x AS (SELECT 1 a) DELETE FROM t`
- `SELECT * INTO nova FROM t`
- `BEGIN DELETE FROM t; END`

PostgreSQL e MySQL têm também a proteção da própria sessão no servidor.

**Solução:** usar lista de comandos permitidos, em vez de proibidos, e analisar o comando inteiro. No Oracle, somar `SET TRANSACTION READ ONLY`. Deixar claro na tela que a proteção definitiva é um login sem permissão de escrita.

### 1.5 Confirmação que não aparece — M **(já planejado, com casos novos)**

**Testado.** O diálogo de confirmação não aparece para:

- `WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d` no PostgreSQL;
- `EXPLAIN ANALYZE DELETE FROM t`, que executa a exclusão de verdade;
- `BEGIN DELETE FROM t; END` no Oracle;
- `GRANT`, `REVOKE` e `SELECT ... INTO`;
- `INSERT` fora do MySQL.

**Solução:** um único módulo de classificação para aplicativo, extensão e servidor MCP. Ele responderia: leitura, gravação, estrutura, permissão ou desconhecido. Desconhecido pede confirmação. `UPDATE` e `DELETE` sem `WHERE` merecem um aviso mais forte.

### 1.6 O agente recusa leituras comuns e aceita funções perigosas — M

**Testado.** O filtro do MCP recusa `SELECT REPLACE(nome, 'a', 'b')` e qualquer consulta com uma coluna chamada `comment`. Ao mesmo tempo, aceita `SELECT pg_terminate_backend(1)`, que derruba a sessão de outra pessoa se o login permitir.

**Solução:** diferenciar função, coluna e comando pela posição, e bloquear uma lista de funções com efeito colateral. Recomendar um login de leitura para as conexões liberadas ao agente.

### 1.7 Números grandes perdem precisão — P/M

**Leitura.** O Oracle entrega `NUMBER` como número do JavaScript, que só garante cerca de 15 dígitos. Chaves e códigos longos podem aparecer com os últimos dígitos trocados. O mesmo cuidado vale para `decimal` e `numeric` no SQL Server.

**Solução:** receber esses tipos como texto e converter apenas para soma e média.

### 1.8 Exportação CSV — P

**Testado.** Dois pontos:

- Um valor como `=1+1` sai cru e vira fórmula ao abrir no Excel. Dados de terceiros podem trazer fórmulas maliciosas. Oferecer a opção "proteger fórmulas".
- `NULL` e texto vazio saem iguais. Permitir escolher como representar `NULL`.

## 2. Execução e transações

### 2.1 Modo de transação manual — G

Hoje o Oracle confirma cada comando sozinho, e uma sessão pode ser reaproveitada por outra aba. Não há como fazer `UPDATE`, conferir e desfazer com segurança.

**Ideia:** um seletor por aba, **Automático** ou **Manual**. No manual, a aba fica com uma sessão só dela, os botões **Confirmar** e **Desfazer** aparecem, e fechar a aba com transação aberta pede uma decisão.

### 2.2 Prévia de impacto — M

Antes de um `UPDATE` ou `DELETE`, oferecer a contagem de linhas que serão atingidas. Só para comandos simples; nos demais, dizer que a prévia não está disponível.

### 2.3 Tempo limite que faz o que diz — M **(já planejado)**

O campo "timeout de comando" não vale para as consultas do usuário: PostgreSQL e SQL Server usam zero, ou seja, sem limite. Renomear, ou aplicar de verdade com opção por aba.

### 2.4 Consultas com parâmetros — M

Reconhecer `:data_inicio`, pedir o valor antes de executar e lembrar o último. Enviar como parâmetro do driver, sem montar texto.

### 2.5 Aviso de sessão parada — P

No PostgreSQL, um resultado com páginas ainda não lidas mantém uma transação aberta. Encerrar após um período sem uso e avisar na aba.

### 2.6 Plano de execução visual — G

Um botão **Ver plano** mostrando a árvore com custo e linhas estimadas. Começar por PostgreSQL e MySQL, que já têm `EXPLAIN` liberado para a Gideon.

### 2.7 Notificação ao terminar — P

Aviso do Windows quando uma consulta longa terminar com o aplicativo em segundo plano.

## 3. Catálogo

### 3.1 Mostrar views — P

**Leitura.** As consultas de catálogo do PostgreSQL, Oracle e SQL Server trazem só tabelas. Views não aparecem na árvore nem nas sugestões, exceto no MySQL. É provavelmente a maior falta do catálogo.

### 3.2 Detalhes da tabela — M

Hoje o catálogo traz só o nome da coluna. Acrescentar tipo, obrigatoriedade, valor padrão, chave primária, chaves estrangeiras, índices e comentário. Melhora também o autocomplete e as respostas da Gideon.

### 3.3 Outros objetos — M

Procedures, funções, triggers e sequences, com carregamento sob demanda.

### 3.4 Ver o script de criação — M

**Ver DDL** em tabela, view e procedure, somente leitura.

### 3.5 Busca global — M

"Onde existe `id_cliente`?" em todos os schemas, pela paleta de comandos.

### 3.6 Catálogos com mais de 4.000 tabelas — M

Hoje a lista é cortada com aviso. Carregar por schema e pesquisar no servidor.

### 3.7 Diagrama de relacionamentos — G

A partir das chaves estrangeiras de um schema ou de tabelas escolhidas. Depende do 3.2.

## 4. Editor

- **Formatar SQL por dialeto** — M **(já planejado)**. O item já aparece desativado no menu.
- **Ir para definição** — M **(já planejado)**. Depende do 3.2 e do 3.4.
- **Sugerir o `JOIN`** — M. Completar o `ON` com base nas chaves estrangeiras.
- **Expandir `SELECT *`** — P. Trocar o asterisco pela lista de colunas.
- **Marcar o erro na linha** — M. PostgreSQL, Oracle e SQL Server informam posição ou linha; sublinhar no editor.
- **Modelos de SQL** — P. Trechos com atalho, como `sel` e `ins`, editáveis pelo usuário.
- **Versões do script** — M. Guardar as últimas versões salvas e comparar duas.
- **Limite de 100 mil caracteres** — P. Um script grande com muitos `INSERT` passa disso; informar o limite antes de executar.

## 5. Grade de resultados

- **Memória em resultados grandes** — G **(já planejado)**. Interface e host guardam as mesmas linhas.
- **Exportar em fluxo** — G **(já planejado)**. Hoje o arquivo inteiro passa em base64 pela memória. Gravar direto do host.
- **Valor completo da célula** — M **(já planejado)**. O corte em 2.000 caracteres também vale para a exportação, e campos LOB aparecem como `[lob]`. Isso significa arquivo exportado incompleto; no mínimo, avisar.
- **Limite de 10.000 linhas do MySQL** — M **(já planejado)**. Paginar como nos outros bancos.
- **Redimensionar, fixar e ocultar colunas** — M (redimensionar **já planejado**).
- **Visualizar JSON e XML** — P. Painel lateral com o conteúdo formatado.
- **Copiar como `INSERT` ou lista para `IN`** — P. Muito usado no dia a dia.
- **Mais estatísticas** — P. Mínimo, máximo, distintos e nulos junto da soma e da média.
- **Comparar dois resultados** — M. Por chave, mostrando linhas novas, removidas e alteradas. Útil para ETL.
- **Gráfico rápido** — M. Barras ou linha a partir das colunas selecionadas.
- **Editar dados na grade** — G. Só com chave primária, gerando os comandos para revisão. Depende do 1.4, 2.1 e 3.2.

## 6. Conexões, histórico e dados locais

- **Ambiente por conexão** — M. Desenvolvimento, homologação ou produção, com cor na aba. Em produção, confirmação reforçada.
- **Túnel SSH** — G. Comum para chegar a bancos em redes privadas.
- **Certificados** — M. Informar a autoridade certificadora e o certificado do cliente, em vez de recorrer ao modo que não valida.
- **Conta atual do Windows** — M **(já planejado)**.
- **Exportar e importar conexões** — M. Sempre sem senha.
- **Pesquisar no histórico** — P. A tela mostra só os últimos 200 registros, sem busca. Acrescentar filtro por texto, conexão, data e situação.
- **Retenção do histórico** — P. A tabela cresce sem limite. Permitir guardar por 30, 90 ou 365 dias.
- **Senhas no histórico** — P. Um `CREATE USER ... PASSWORD '...'` fica gravado em texto puro. Mascarar ou não registrar.
- **Cópia de segurança local** — P. Copiar o SQLite antes de cada migração de versão.
- **SQLite com vários processos** — P. Aplicativo e agente abrem o mesmo arquivo. Avaliar o modo WAL.
- **Favoritos por arraste** — M **(já planejado)**.
- **Novos bancos** — G cada. Sugiro SQLite e DuckDB primeiro, pela utilidade com arquivos locais, CSV e Parquet.

## 7. Gideon

### 7.1 Recusa perguntas legítimas — P

**Testado.** O filtro por palavras em `scope.ts` recusou, com conexão ativa e conversa em andamento: "quais clientes mais compraram em 2025?", "quantos pedidos por loja?", "agrupe por mês", "deixe mais rápido" e "refaça sem o filtro".

**Solução:** havendo conexão ou conversa em andamento, deixar o modelo decidir, porque a regra de escopo já vai no prompt.

### 7.2 Dados enviados sem escolha — M

**Leitura.** O README diz que o contexto só vai "quando marcado pelo usuário". Na prática, a aba ativa sempre é enviada, com até 20 linhas do resultado.

**Solução:** marcadores para SQL, seleção, erro e resultado, com o resultado desligado por padrão. E uma opção por conexão, "nunca enviar linhas ao modelo", que valha também para as consultas do agente.

### 7.3 Falhas menores — P cada

**Leitura:**

- Etapas de uma pergunta cancelada ou com erro aparecem na resposta seguinte (`assistant_host.rs`).
- O limite de 180 segundos é igual no Rust e no host. Dar folga ao Rust e ampliar o tempo nos esforços altos.
- Uma resposta acima de 30.000 caracteres faz as próximas perguntas falharem. Cortar em vez de recusar.
- `maxToolCalls` está declarado, mas nunca é aplicado.
- A mensagem "histÃ³rico" aparece com codificação errada ao salvar um trecho.

### 7.4 Novas funções

- **Resposta formatada** — P/M. Hoje o Markdown aparece cru e o SQL se repete.
- **Ações no editor** — M. **Explicar erro**, **Otimizar**, **Explicar** e **Converter para outro banco**.
- **Comparar antes de substituir** — M. Diferença lado a lado com o SQL atual.
- **Glossário por conexão** — M. Regras de negócio escritas pelo usuário, como "cliente ativo é `status = 'A'`". É o que mais deve melhorar o SQL gerado.
- **Entrar pelo painel** — P. Botão de login do ChatGPT e do Claude, como no GideonAssistent.
- **Registrar serviço, modelo e duração** — P. Para comparar respostas.
- **Plano para Oracle e SQL Server** — G. Em sessão dedicada.
- **Licença** — M. A chave atual só confere o formato, sem assinatura, e qualquer pessoa pode montar uma. Se a Gideon for vendida, usar licença assinada, com a chave pública no aplicativo.

## 8. Extensão para VS Code e Cursor

- **Compartilhar código com o aplicativo** — G. A extensão tem grade (749 linhas) e autocomplete próprios. Cada correção precisa ser feita duas vezes.
- **Mesmas regras de confirmação** — junto do 1.5.
- **Publicar nas lojas** — M **(já planejado)**.
- **Executar um `.sql` aberto no editor normal** — M. Sem precisar da tela própria.

## 9. Qualidade e manutenção

### 9.1 Testes completos e CI — M **(CI já planejado)**

O `pnpm test` da raiz não roda os testes do `assistant-host` nem os da extensão, e não há `.github`. Incluir as suítes e criar um workflow no Windows.

### 9.2 Testes com bancos reais — M

Os itens 1.1 e 1.2 passaram porque os testes usam clientes simulados. Uma matriz de tipos (data, hora com fuso, decimal, inteiro grande, binário, JSON, nulo e nomes repetidos) em contêineres dos quatro bancos teria mostrado os dois.

### 9.3 Outros

- **Teste do `QueryWorkspace`** — P. Passa sozinho em 13 a 25 segundos, mas estourou o limite de 45 com a máquina ocupada. Dividir antes de levar ao CI.
- **Testes do painel da Gideon** — M. Não há cobertura de modelo, serviço, cancelamento e fechamento.
- **Dividir arquivos grandes** — G **(já planejado)**. `QueryWorkspace.tsx` tem 1.848 linhas; `styles.css`, 1.673; `db.rs`, 1.517.
- **Contratos gerados** — G **(já planejado)**. Rust e TypeScript repetem os mesmos tipos à mão.
- **Lint** — P. Não há comando de lint na raiz. ESLint e `cargo clippy` pegariam erros cedo.
- **Documentação** — P. O README ainda diz 1.0.18, e o `MELHORIAS.md` tem duas seções 26. Vale separar um `CHANGELOG.md`.

## 10. Desempenho e distribuição

- **Abertura mais rápida** — M **(já planejado)**. O arquivo principal tem 3,67 MB. Carregar o Monaco e telas secundárias sob demanda, medindo antes e depois.
- **Assinar o instalador** — M **(já planejado)**. Evita o alerta do Windows. Exige certificado pago.
- **Release automático** — M **(já planejado)**. A versão é alterada à mão em vários arquivos.
- **Relatório de diagnóstico** — P. Botão que reúne versão e logs, sem senha, host ou SQL, para o usuário revisar e enviar.
- **Limpeza de logs** — P. Há um arquivo por dia; manter os últimos 14.
- **Canal de testes** — M. Atualização beta opcional antes da versão estável.

## 11. Acessibilidade e uso

- **Navegação só por teclado e leitor de tela** — M. Revisar árvore, abas e grade.
- **Tamanho de fonte do editor e da grade** — P. Separado do zoom geral.
- **Primeiro uso** — P. Guiar: criar conexão, testar, consultar.
- **Mensagens de erro com próximo passo** — P. Exibir também o código original do banco, para facilitar a pesquisa.

## Plano em versões

| Versão | Foco | Itens |
| --- | --- | --- |
| 1.0.20 | Dados corretos | 1.1, 1.2, 1.3, 1.7, 7.1, 7.3 |
| 1.0.21 | Segurança e privacidade | 1.4, 1.5, 1.6, 1.8, 7.2, senhas no histórico |
| 1.1 | Base confiável | 9.1, 9.2, retenção e busca no histórico |
| 1.2 | Catálogo e editor | 3.1, 3.2, 3.4, 3.5, formatar SQL, erro na linha |
| 1.3 | Trabalho com dados | 2.1, 2.4, ambientes, exportação em fluxo, valor completo |
| 1.4 | Gideon mais útil | 7.4: respostas formatadas, ações no editor e glossário |
| 2.0 | Expansão | Edição na grade, diagrama, túnel SSH e novos bancos |

A edição na grade fica por último de propósito: ela depende de somente leitura confiável, transação manual e catálogo com chaves.
