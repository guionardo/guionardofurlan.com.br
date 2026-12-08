---
title: "Convertir `latin1` a `utf8mb4` en MariaDB"
description: "Qué cambia al convertir el charset de una tabla MariaDB y qué cuidados permanecen en la base de datos y el cliente."
date: "2026-12-05"
slug: "conversion-collation-mariadb"
tags: ["MariaDB", "SQL", "bases de datos"]
draft: false
lang: "es"
translationKey: "mariadb-collation-conversion"
---

## ¿Por qué convertir una base de datos antigua?

Las bases MariaDB heredadas pueden tener tablas con `latin1` y `latin1_swedish_ci`. Esta configuración almacena muchos textos en portugués, pero limita el conjunto de caracteres admitido y puede causar problemas cuando una aplicación empieza a usar `utf8mb4`.

Este artículo resume un laboratorio con MariaDB 11.4 que investigó cuatro preguntas: ¿la conversión recodifica los datos automáticamente? ¿Se conservan los caracteres acentuados? ¿Cambiar una tabla también cambia el valor predeterminado de la base de datos? ¿Y es necesario ajustar el cliente de la aplicación?

## Charset y collation cumplen funciones distintas

El charset define cómo se representan los caracteres en bytes. `latin1` y `utf8mb4` son charsets. La collation define las reglas de comparación y ordenación dentro de un charset; `latin1_swedish_ci` y `utf8mb4_unicode_ci` son collations.

Por eso no se debe pasar una collation donde se espera un charset:

```sql
-- Incorrecto: utf8mb4_unicode_ci es una collation, no un charset.
ALTER TABLE clientes CONVERT TO CHARACTER SET utf8mb4_unicode_ci;

-- Correcto: charset y collation se indican por separado.
ALTER TABLE clientes
  CONVERT TO CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
```

Esta es la sintaxis documentada de `CONVERT TO CHARACTER SET` para `ALTER TABLE` en MariaDB. La operación cambia la definición textual de la tabla y convierte las columnas de texto; no sustituye una estrategia de copias de seguridad y validación.

## El laboratorio

El entorno usa Docker Compose, MariaDB, Python y `uv`. El servidor se expone solamente en `127.0.0.1:3307` y comienza con `latin1`/`latin1_swedish_ci`:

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

Las tablas de prueba `clientes` y `produtos` usan ese charset. Sus datos incluyen nombres, ciudades y descripciones con acentos, como `João da Silva`, `Márcia Gonçalves` y `Luís Araújo`. Antes de los inserts, el cliente usa `SET NAMES utf8mb4`, para que el servidor interprete correctamente los literales enviados.

### Crear la base y las tablas

El siguiente bloque prepara un laboratorio reproducible. Eliminar las tablas es una operación destructiva; usa este procedimiento solo en una base de prueba:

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

Después, carga los datos usando una conexión configurada como UTF-8. El servidor convierte al charset de las columnas los caracteres que `latin1` puede representar:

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

Este es el punto de partida de la prueba: las tablas usan `latin1`, pero los literales enviados por la conexión usan UTF-8. El guion simple es intencional; el guion tipográfico (`–`) no forma parte del conjunto `latin1`.

## Qué ocurre con una tabla

La prueba aislada guarda un snapshot de `clientes`, comprueba la collation original, ejecuta `ALTER TABLE` y compara los valores antes y después:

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

El laboratorio registró `utf8mb4_unicode_ci` después de la conversión y `0` en `registros_com_conteudo_diferente`. En este escenario, MariaDB recodificó los datos representables y conservó los acentos.

Esto no significa que puedan recuperarse bytes ya corrompidos. La conversión trabaja con los valores que la base de datos tiene en ese momento.

## La tabla no cambia el valor predeterminado de la base

`ALTER TABLE` afecta a la tabla indicada. Después de convertir `clientes`, la base de prueba continuó en `latin1`/`latin1_swedish_ci`.

Para evitar que las tablas nuevas hereden la configuración antigua, el valor predeterminado debe cambiarse por separado:

```sql
ALTER DATABASE laboratorio_collation
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
```

Cambiar el valor predeterminado no convierte las columnas de las tablas existentes. Una migración completa debe tratar ambos niveles según el inventario y la estrategia elegida.

## El cliente también participa en la migración

El charset de la conexión controla cómo el servidor interpreta las sentencias recibidas y envía los resultados al cliente. La documentación de MariaDB describe `SET NAMES` como una forma de configurar esos valores de sesión.

El diagnóstico del laboratorio lee los bytes de la columna sin permitir que el driver los convierta y después los decodifica explícitamente:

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

Los bytes UTF-8 decodificados como UTF-8 produjeron los nombres esperados. Los mismos bytes decodificados como `latin1` produjeron textos como `JoÃ£o da Silva` y `MÃ¡rcia GonÃ§alves`. Los drivers configurados normalmente pueden hacer conversiones del protocolo y ocultar el problema; por eso conviene validar la configuración efectiva de la conexión, del driver y de los resultados después de la migración.

## Convertir varias tablas

Después de la prueba aislada, el laboratorio consulta `information_schema.TABLES`, selecciona solo tablas físicas (`BASE TABLE`) y genera las sentencias. El primer paso es revisar el plan:

```bash
uv run conversor-collation.py \
  --host 127.0.0.1 --port 3307 \
  --user lab --password lab_password \
  --database laboratorio_collation \
  --dry-run
```

La salida incluye un `ALTER DATABASE` y un `ALTER TABLE ... CONVERT TO CHARACTER SET ...` para cada tabla encontrada. Solo después de revisarla se debe quitar `--dry-run`.

El script también valida los nombres de charset y collation, escapa los identificadores SQL y excluye las views de la conversión automática. Estas protecciones reducen los riesgos del generador, pero no sustituyen la revisión de las sentencias, la copia de seguridad ni la prueba sobre una copia representativa de la base.

## Dependencias con `uv`

Los scripts Python declaran la dependencia del driver en el propio archivo mediante Inline Script Metadata, un formato definido por PEP 723:

```python
# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "mysql-connector-python>=8.0,<10",
# ]
# ///
```

`uv` puede crear un entorno aislado al ejecutar el script:

```bash
uv run conversor-collation.py --help
```

Esto evita duplicar la dependencia en un `requirements.txt`; por sí solo no convierte la migración en una operación segura.

## Qué cambia en tablas realmente grandes

Durante una conversión de charset, MariaDB debe transformar los valores textuales de cada fila. Cuando cambia el encoding, `CONVERT TO CHARACTER SET` puede reconstruir la tabla; no es solo un cambio de metadatos. La estrategia efectiva depende del engine y de la versión. ([InnoDB Online DDL — MariaDB](https://mariadb.com/docs/server/server-usage/storage-engines/innodb/innodb-online-ddl/innodb-online-ddl-overview), [InnoDB Online DDL — MySQL](https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html))

Los algoritmos tienen costes diferentes:

- `COPY` crea una estructura nueva y copia las filas; puede consumir mucho I/O y espacio en disco.
- `INPLACE` usa optimizaciones del engine, pero no significa necesariamente que no haya reconstrucción.
- `NOCOPY` e `INSTANT` no son alternativas generales para convertir un charset.

En versiones recientes de MariaDB, algunos escenarios pueden aceptar `ALGORITHM=COPY` con `LOCK=NONE`, permitiendo DML concurrente durante buena parte de la copia. Esto no elimina la reconstrucción ni el consumo de espacio: una fase final todavía necesita un lock exclusivo. Prueba la combinación de algoritmo, lock, engine y versión en un entorno equivalente a producción; no des por hecho que se aceptará `ALGORITHM=INPLACE, LOCK=NONE`.

Durante una conversión larga pueden coexistir la tabla original, la reconstrucción, los índices, archivos temporales y un log para los cambios concurrentes. Antes de comenzar, mide el tamaño real de los datos e índices y los directorios temporales:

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

Reserva un margen importante por encima del tamaño actual y monitorea tanto el filesystem de datos como los directorios temporales. Una operación larga también puede verse afectada por metadata locks, transacciones abiertas, falta de espacio, I/O, límites del log de cambios y el impacto en la replicación.

Para tablas realmente grandes, el procedimiento mínimo es:

1. hacer una copia de seguridad restaurable y probar la restauración;
2. reproducir la conversión en una copia representativa, con volumen, índices y tasa de escritura similares;
3. medir espacio, locks, transacciones largas y directorios temporales;
4. definir ventana, timeout, monitoreo y criterios de interrupción;
5. evaluar el lag de replicación y el impacto en las réplicas;
6. validar charset, collation, cantidad de filas, índices, muestras acentuadas y lectura de la aplicación después de la operación.

Ejecuta el comando de producción solo después de ese ensayo. En una tabla grande, la duración y el consumo de recursos son esperables; el objetivo operativo es controlar el espacio, la concurrencia, la observabilidad y la recuperación.

## Conclusiones y límites

En el escenario descrito, el laboratorio confirmó que:

- `ALTER TABLE ... CONVERT TO CHARACTER SET ... COLLATE ...` cambia los metadatos de la tabla y convierte sus datos textuales.
- Los textos acentuados del conjunto de prueba se conservaron.
- Convertir una tabla no cambia el valor predeterminado de la base.
- El valor predeterminado de la base debe cambiarse por separado para evitar nuevas tablas en `latin1`.
- La aplicación debe mantener correcto el charset de la conexión y la decodificación de los resultados.

El laboratorio no hace copias de seguridad, no convierte views ni repara datos ya corrompidos por una conexión mal configurada. En producción, haz una copia de seguridad, prueba una copia representativa, revisa los límites de tamaño e índices y valida la aplicación antes y después de la operación.

## Referencias

- [ALTER TABLE — MariaDB Documentation](https://mariadb.com/docs/server/reference/sql-statements/data-definition/alter/alter-table)
- [Setting Character Sets and Collations — MariaDB Documentation](https://mariadb.com/docs/server/reference/data-types/string-data-types/character-sets/setting-character-sets-and-collations)
- [SET NAMES — MariaDB Documentation](https://mariadb.com/docs/server/reference/sql-statements/administrative-sql-statements/set-commands/set-names)
- [InnoDB Online DDL — MariaDB Documentation](https://mariadb.com/docs/server/server-usage/storage-engines/innodb/innodb-online-ddl/innodb-online-ddl-overview)
- [Online DDL operations — MySQL Documentation](https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html)
- [Running scripts — uv](https://docs.astral.sh/uv/guides/scripts/)
