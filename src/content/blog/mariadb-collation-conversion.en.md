---
title: "Converting `latin1` to `utf8mb4` in MariaDB"
description: "What a charset conversion changes in a MariaDB table and which concerns remain at the database and client levels."
date: "2026-12-05"
slug: "mariadb-collation-conversion"
tags: ["MariaDB", "SQL", "databases"]
draft: false
lang: "en"
translationKey: "mariadb-collation-conversion"
---

## Why convert a legacy database?

Legacy MariaDB databases may contain tables using `latin1` and `latin1_swedish_ci`. This configuration stores many Portuguese texts, but it limits the supported character set and can cause problems when an application starts using `utf8mb4`.

This article summarizes a MariaDB 11.4 lab that investigated four questions: does the conversion recode data automatically? Are accented characters preserved? Does changing a table also change the database default? And does the application client need to be adjusted?

## Charset and collation have different roles

A charset defines how characters are represented as bytes. `latin1` and `utf8mb4` are charsets. A collation defines comparison and sorting rules within a charset; `latin1_swedish_ci` and `utf8mb4_unicode_ci` are collations.

Therefore, a collation must not be passed where a charset is expected:

```sql
-- Incorrect: utf8mb4_unicode_ci is a collation, not a charset.
ALTER TABLE clientes CONVERT TO CHARACTER SET utf8mb4_unicode_ci;

-- Correct: charset and collation are specified separately.
ALTER TABLE clientes
  CONVERT TO CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
```

This is the documented `CONVERT TO CHARACTER SET` syntax for MariaDB `ALTER TABLE`. The operation changes the table's text definition and converts text columns; it does not replace a backup or validation strategy.

## The lab

The environment uses Docker Compose, MariaDB, Python and `uv`. The server is exposed only on `127.0.0.1:3307` and starts with `latin1`/`latin1_swedish_ci`:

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

The test tables `clientes` and `produtos` use that charset. Their data includes accented names, cities and descriptions such as `João da Silva`, `Márcia Gonçalves` and `Luís Araújo`. Before the inserts, the client uses `SET NAMES utf8mb4`, so the server interprets the submitted literals correctly.

### Creating the database and tables

The following block prepares a reproducible lab. Dropping the tables is destructive; use this procedure only in a test database:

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

Then load the data using a connection configured as UTF-8. The server converts characters that `latin1` can represent to the charset of the columns:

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

This is the starting point for the test: the tables use `latin1`, while the literals sent by the connection use UTF-8. The plain hyphen is intentional; the typographic dash (`–`) is not part of the `latin1` character set.

## What happens to a table

The isolated test saves a snapshot of `clientes`, checks the original collation, runs `ALTER TABLE`, and compares the values before and after:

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

The lab recorded `utf8mb4_unicode_ci` after the conversion and `0` for `registros_com_conteudo_diferente`. In this scenario, MariaDB recoded representable data and preserved the accents.

This does not mean that already corrupted bytes can be recovered. The conversion works on the values the database has at that point.

## The table does not change the database default

`ALTER TABLE` affects the specified table. After converting `clientes`, the test database remained `latin1`/`latin1_swedish_ci`.

To prevent new tables from inheriting the old configuration, the default must be changed separately:

```sql
ALTER DATABASE laboratorio_collation
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
```

Changing the default does not convert columns in existing tables. A complete migration must address both levels according to the inventory and chosen strategy.

## The client is part of the migration too

The connection charset controls how the server interprets incoming statements and sends results back to the client. MariaDB documents `SET NAMES` as one way to configure these session values.

The lab diagnostic reads column bytes without letting the driver convert them, then decodes them explicitly:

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

UTF-8 bytes decoded as UTF-8 produced the expected names. The same bytes decoded as `latin1` produced strings such as `JoÃ£o da Silva` and `MÃ¡rcia GonÃ§alves`. Normally configured drivers may perform protocol conversions and hide the issue, so the effective connection, driver and result configuration should be validated after migration.

## Converting multiple tables

After the isolated test, the lab queries `information_schema.TABLES`, selects only physical tables (`BASE TABLE`), and generates the statements. The first step is to review the plan:

```bash
uv run conversor-collation.py \
  --host 127.0.0.1 --port 3307 \
  --user lab --password lab_password \
  --database laboratorio_collation \
  --dry-run
```

The output includes one `ALTER DATABASE` and one `ALTER TABLE ... CONVERT TO CHARACTER SET ...` for each table found. Only after reviewing it should `--dry-run` be removed.

The script also validates charset and collation names, quotes SQL identifiers, and excludes views from automatic conversion. These safeguards reduce risks in the generator, but they do not replace reviewing the statements, taking a backup, and testing a representative copy of the database.

## Dependencies with `uv`

The Python scripts declare the driver dependency in the file itself using Inline Script Metadata, a format defined by PEP 723:

```python
# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "mysql-connector-python>=8.0,<10",
# ]
# ///
```

`uv` can create an isolated environment when running the script:

```bash
uv run conversor-collation.py --help
```

This avoids duplicating the dependency in a `requirements.txt`; it does not make the migration safe by itself.

## What changes for very large tables

During a charset conversion, MariaDB must transform the text values in every row. When the encoding changes, `CONVERT TO CHARACTER SET` may rebuild the table; it is not only a metadata change. The effective strategy depends on the storage engine and version. ([InnoDB Online DDL — MariaDB](https://mariadb.com/docs/server/server-usage/storage-engines/innodb/innodb-online-ddl/innodb-online-ddl-overview), [InnoDB Online DDL — MySQL](https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html))

The algorithms have different costs:

- `COPY` creates a new structure and copies the rows; it can consume substantial I/O and disk space.
- `INPLACE` uses storage-engine optimizations, but does not necessarily mean that no rebuild occurs.
- `NOCOPY` and `INSTANT` are not general alternatives for a charset conversion.

In recent MariaDB versions, some scenarios may accept `ALGORITHM=COPY` with `LOCK=NONE`, allowing concurrent DML during much of the copy. This does not eliminate the rebuild or disk usage: a final phase still needs an exclusive lock. Test the algorithm, lock, engine and version combination in an environment matching production; do not assume that `ALGORITHM=INPLACE, LOCK=NONE` will be accepted.

During a long conversion, the original table, the rebuild, indexes, temporary files and a log for concurrent changes may coexist. Before starting, measure the actual data and index sizes and the temporary directories:

```sql
SELECT
  TABLE_NAME,
  ENGINE,
  DATA_LENGTH,
  INDEX_LENGTH,
  DATA_LENGTH + INDEX_LENGTH AS TOTAL_BYTES
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = 'laboratorio_collation'
ORDER BY TOTAL_BYTES DESC;

SHOW VARIABLES WHERE Variable_name IN (
  'datadir',
  'tmpdir',
  'innodb_tmpdir',
  'innodb_online_alter_log_max_size'
);
```

Reserve a substantial margin beyond the current size and monitor both the data filesystem and temporary directories. A long operation can also be affected by metadata locks, open transactions, lack of space, I/O, change-log limits and replication impact.

For very large tables, the minimum runbook is:

1. take a restorable backup and test the restore;
2. reproduce the conversion on a representative copy with similar volume, indexes and write rate;
3. measure space, locks, long-running transactions and temporary directories;
4. define a window, timeout, monitoring and abort criteria;
5. assess replication lag and the impact on replicas;
6. validate charset, collation, row counts, indexes, accented samples and application reads after the operation.

Run the production command only after that rehearsal. With a large table, long execution and resource consumption are expected; the operational goal is to control space, concurrency, observability and recovery.

## Conclusions and limits

In the described scenario, the lab confirmed that:

- `ALTER TABLE ... CONVERT TO CHARACTER SET ... COLLATE ...` changes table metadata and converts its text data.
- Accented text from the test set was preserved.
- Converting a table does not change the database default.
- The database default must be changed separately to prevent new tables from using `latin1`.
- The application must keep the connection charset and result decoding correct.

The lab does not take backups, convert views, or repair data already corrupted by a wrongly configured connection. In production, take a backup, test a representative copy, review size and index limits, and validate the application before and after the operation.

## References

- [ALTER TABLE — MariaDB Documentation](https://mariadb.com/docs/server/reference/sql-statements/data-definition/alter/alter-table)
- [Setting Character Sets and Collations — MariaDB Documentation](https://mariadb.com/docs/server/reference/data-types/string-data-types/character-sets/setting-character-sets-and-collations)
- [SET NAMES — MariaDB Documentation](https://mariadb.com/docs/server/reference/sql-statements/administrative-sql-statements/set-commands/set-names)
- [InnoDB Online DDL — MariaDB Documentation](https://mariadb.com/docs/server/server-usage/storage-engines/innodb/innodb-online-ddl/innodb-online-ddl-overview)
- [Online DDL operations — MySQL Documentation](https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html)
- [Running scripts — uv](https://docs.astral.sh/uv/guides/scripts/)
