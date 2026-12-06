---
title: "Conversão de `latin1` para `utf8mb4` no MariaDB"
description: "O que uma conversão de charset altera em uma tabela MariaDB e quais cuidados permanecem no database e no cliente."
date: "2026-12-05"
slug: "conversao-collation-mariadb"
tags: ["MariaDB", "SQL", "bancos de dados"]
draft: false
lang: "pt"
translationKey: "mariadb-collation-conversion"
---

## Por que converter uma base antiga?

Bases MariaDB legadas podem ter tabelas em `latin1` e `latin1_swedish_ci`. Essa configuração armazena muitos textos em português, mas limita o conjunto de caracteres e pode causar problemas quando a aplicação passa a trabalhar com `utf8mb4`.

Este artigo resume um laboratório com MariaDB 11.4 que investigou quatro perguntas: a conversão recodifica os dados automaticamente? Os acentos permanecem? Alterar uma tabela também altera o default do database? E o cliente da aplicação precisa ser ajustado?

## Charset e collation têm funções diferentes

O charset define como os caracteres são representados em bytes. `latin1` e `utf8mb4` são charsets. A collation define as regras de comparação e ordenação dentro de um charset; `latin1_swedish_ci` e `utf8mb4_unicode_ci` são collations.

Por isso, a collation não deve ser passada no lugar do charset:

```sql
-- Incorreto: utf8mb4_unicode_ci é uma collation, não um charset.
ALTER TABLE clientes CONVERT TO CHARACTER SET utf8mb4_unicode_ci;

-- Correto: charset e collation são informados separadamente.
ALTER TABLE clientes
  CONVERT TO CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
```

Essa é a sintaxe documentada para `CONVERT TO CHARACTER SET` no `ALTER TABLE` do MariaDB. A operação altera a definição textual da tabela e converte as colunas de texto; ela não substitui uma estratégia de backup ou validação.

## O laboratório

O ambiente usa Docker Compose, MariaDB, Python e `uv`. O servidor é exposto somente em `127.0.0.1:3307` e começa com `latin1`/`latin1_swedish_ci`:

```yaml
services:
  mariadb:
    image: mariadb:11.4
    environment:
      MARIADB_ROOT_PASSWORD: root_password
      MARIADB_DATABASE: laboratorio_collation
      MARIADB_USER: lab
      MARIADB_PASSWORD: lab_password
    ports:
      - "127.0.0.1:3307:3306"
    command: ["--character-set-server=latin1", "--collation-server=latin1_swedish_ci"]
```

As tabelas de teste `clientes` e `produtos` são criadas com esse charset. Os dados incluem nomes, cidades e descrições com acentos, como `João da Silva`, `Márcia Gonçalves` e `Luís Araújo`. Antes dos inserts, o cliente usa `SET NAMES utf8mb4`, para que o servidor interprete corretamente os literais enviados.

### Criar o database e as tabelas

O bloco abaixo prepara um laboratório reproduzível. A remoção das tabelas é destrutiva; use este roteiro somente em um database de teste:

```sql
CREATE DATABASE IF NOT EXISTS laboratorio_collation
  CHARACTER SET latin1 COLLATE latin1_swedish_ci;

ALTER DATABASE laboratorio_collation
  CHARACTER SET latin1 COLLATE latin1_swedish_ci;

USE laboratorio_collation;

DROP TABLE IF EXISTS clientes;
DROP TABLE IF EXISTS produtos;

CREATE TABLE clientes (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  nome VARCHAR(120) NOT NULL,
  cidade CHAR(40) NOT NULL,
  observacao TEXT,
  PRIMARY KEY (id)
) CHARACTER SET latin1 COLLATE latin1_swedish_ci;

CREATE TABLE produtos (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  descricao CHAR(100) NOT NULL,
  categoria VARCHAR(60) NOT NULL,
  PRIMARY KEY (id)
) CHARACTER SET latin1 COLLATE latin1_swedish_ci;
```

Em seguida, carregue os dados usando uma conexão configurada como UTF-8. O servidor converte para o charset das colunas os caracteres que `latin1` consegue representar:

```sql
SET NAMES utf8mb4;

INSERT INTO clientes (nome, cidade, observacao) VALUES
  ('João da Silva', 'São Paulo', 'Cliente ativo; comunicação por e-mail.'),
  ('Márcia Gonçalves', 'Belo Horizonte', 'Prefere atendimento no período da manhã.'),
  ('Luís Araújo', 'Foz do Iguaçu', 'Endereço confirmado na última atualização.');

INSERT INTO produtos (descricao, categoria) VALUES
  ('Café torrado e moído - 500 g', 'Alimentos'),
  ('Açúcar cristal - pacote econômico', 'Alimentos'),
  ('Pão de queijo congelado', 'Alimentos');
```

Esse é o ponto de partida do teste: as tabelas estão em `latin1`, mas os literais enviados pela conexão estão em UTF-8. O hífen simples é intencional; o travessão tipográfico (`–`) não pertence ao conjunto `latin1`.

## O que acontece com uma tabela

O teste isolado salva um snapshot de `clientes`, consulta a collation original, executa o `ALTER TABLE` e compara os valores antes e depois:

```sql
DROP TEMPORARY TABLE IF EXISTS clientes_antes;
CREATE TEMPORARY TABLE clientes_antes AS
SELECT id, nome, cidade, observacao FROM clientes;

ALTER TABLE clientes
  CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

SELECT COUNT(*) AS registros_com_conteudo_diferente
FROM clientes depois
JOIN clientes_antes antes ON antes.id = depois.id
WHERE NOT (
  (CONVERT(depois.nome USING utf8mb4) COLLATE utf8mb4_bin)
    <=> (CONVERT(antes.nome USING utf8mb4) COLLATE utf8mb4_bin)
  AND (CONVERT(depois.cidade USING utf8mb4) COLLATE utf8mb4_bin)
    <=> (CONVERT(antes.cidade USING utf8mb4) COLLATE utf8mb4_bin)
  AND (CONVERT(depois.observacao USING utf8mb4) COLLATE utf8mb4_bin)
    <=> (CONVERT(antes.observacao USING utf8mb4) COLLATE utf8mb4_bin)
);
```

O laboratório registrou `utf8mb4_unicode_ci` depois da conversão e `0` em `registros_com_conteudo_diferente`. Dentro desse cenário, o MariaDB recodificou os dados representáveis e os acentos permaneceram intactos.

Isso não significa que qualquer byte já corrompido será recuperado. A conversão trabalha sobre os valores que o banco tem naquele momento.

## A tabela não muda o default do database

`ALTER TABLE` afeta a tabela indicada. O teste manteve o database em `latin1`/`latin1_swedish_ci` depois da conversão de `clientes`.

Para que novas tabelas não continuem herdando a configuração antiga, o default precisa ser alterado separadamente:

```sql
ALTER DATABASE laboratorio_collation
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
```

Alterar o default não converte as colunas das tabelas existentes. Uma migração completa precisa tratar os dois níveis, conforme o inventário e a estratégia escolhida.

## O cliente também participa da migração

O charset da conexão controla como o servidor interpreta comandos recebidos e como envia resultados ao cliente. A documentação do MariaDB descreve `SET NAMES` como uma forma de configurar esses valores da sessão.

O diagnóstico do laboratório lê os bytes da coluna sem deixar o driver convertê-los e aplica a decodificação explicitamente:

```bash
uv run cliente-diagnostico.py \
  --user lab --password lab_password \
  --database laboratorio_collation --encoding utf-8
```

```python
connection = mysql.connector.connect(
    host="127.0.0.1",
    port=3307,
    user="lab",
    password="lab_password",
    database="laboratorio_collation",
    charset="utf8mb4",
    use_unicode=False,
)

cursor.execute("SELECT id, CAST(nome AS BINARY) FROM clientes ORDER BY id")
for identifier, raw_name in cursor.fetchall():
    print(raw_name.decode("utf-8"))
```

Os bytes UTF-8 decodificados como UTF-8 produziram os nomes esperados. Os mesmos bytes decodificados como `latin1` produziram textos como `JoÃ£o da Silva` e `MÃ¡rcia GonÃ§alves`. Em drivers configurados normalmente, conversões do protocolo podem esconder esse problema; por isso a configuração efetiva da aplicação, do driver e dos resultados deve ser validada após a migração.

## Convertendo várias tabelas

Depois do teste isolado, o laboratório consulta `information_schema.TABLES`, seleciona apenas tabelas físicas (`BASE TABLE`) e gera os comandos. O primeiro passo é revisar o plano:

```bash
uv run conversor-collation.py \
  --host 127.0.0.1 --port 3307 \
  --user lab --password lab_password \
  --database laboratorio_collation \
  --dry-run
```

O resultado inclui um `ALTER DATABASE` e um `ALTER TABLE ... CONVERT TO CHARACTER SET ...` para cada tabela encontrada. Só depois da revisão o `--dry-run` deve ser removido.

O script também valida os nomes de charset e collation, escapa identificadores SQL e não inclui views na conversão automática. Essas proteções reduzem riscos do gerador, mas não substituem a revisão dos comandos, o backup e o teste em uma cópia representativa da base.

## Dependências com `uv`

Os scripts Python declaram a dependência do driver no próprio arquivo usando Inline Script Metadata, formato definido pelo PEP 723:

```python
# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "mysql-connector-python>=8.0,<10",
# ]
# ///
```

O `uv` pode criar um ambiente isolado ao executar o script:

```bash
uv run conversor-collation.py --help
```

Esse recurso evita duplicar a dependência em um `requirements.txt`; ele não transforma o script em uma migração segura por si só.

## Conclusões e limites

O laboratório confirmou, no cenário descrito, que:

- `ALTER TABLE ... CONVERT TO CHARACTER SET ... COLLATE ...` altera o metadata e converte os dados textuais da tabela.
- Os textos acentuados do conjunto de teste foram preservados.
- Converter uma tabela não altera o default do database.
- O default do database deve ser ajustado separadamente para evitar novas tabelas em `latin1`.
- A aplicação precisa manter charset correto na conexão e na leitura dos resultados.

O laboratório não faz backup, não converte views e não corrige dados já corrompidos por uma conexão configurada incorretamente. Em produção, faça backup, teste em uma cópia representativa, revise limites de tamanho e índices e valide a aplicação antes e depois da operação.

## Referências

- [ALTER TABLE — MariaDB Documentation](https://mariadb.com/docs/server/reference/sql-statements/data-definition/alter/alter-table)
- [Setting Character Sets and Collations — MariaDB Documentation](https://mariadb.com/docs/server/reference/data-types/string-data-types/character-sets/setting-character-sets-and-collations)
- [SET NAMES — MariaDB Documentation](https://mariadb.com/docs/server/reference/sql-statements/administrative-sql-statements/set-commands/set-names)
- [Running scripts — uv](https://docs.astral.sh/uv/guides/scripts/)
