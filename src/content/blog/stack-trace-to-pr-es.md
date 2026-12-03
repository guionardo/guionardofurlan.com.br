---
title: 'Del stack trace al pull request: el ciclo de corrección con un agente de IA'
description: 'Cómo expongo los errores de producción en JSON para un agente de IA (y dejo que un humano apruebe el PR).'
date: 2026-10-20
slug: stack-trace-a-pr-ciclo-correccion-agente-ia
tags: [django, observability, ai-agents, productivity, software-engineering, automation]
draft: false
lang: es
translationKey: error-api-ai-agents
seriesKey: ai-agents-in-production
seriesOrder: 1
---

Cada vez que aparecía un error de producción en la pantalla de soporte del
sistema, el proceso era el mismo: abría la página, copiaba el mensaje de error,
lo pegaba en la conversación con la IA y pedía un diagnóstico.

Funcionaba. Pero era lento, frágil y dependía de mí en cada eslabón.

Hasta que un `FileNotFoundError` en una pantalla de manuales operacionales me
hizo ver el problema real: **no tenía forma de darle al agente de IA la
capacidad de descubrir los errores por sí solo.** Solo veía lo que yo pegaba.

La pregunta que me guió fue simple:

> ¿Cómo exponer los errores de producción en JSON, de forma segura, para que un
> agente de IA cierre el ciclo de diagnóstico y corrección — con un humano
> revisando y aprobando el pull request antes del deploy?

El resultado es una API pequeña, con decisiones grandes. Voy a contar qué
construí, por qué lo construí así y qué aprendí en el camino.

---

## ¿Qué cambia cuando la IA tiene acceso a herramientas?

Una conversación con un modelo de lenguaje puede ayudar a interpretar un error, sugerir hipótesis y explicar código. Un agente de IA añade la capacidad de utilizar herramientas autorizadas para buscar información, inspeccionar archivos y ejecutar etapas de una tarea. La diferencia reside en el flujo de trabajo y los permisos disponibles, no necesariamente en el modelo de lenguaje utilizado.

Un stack trace registra la secuencia de llamadas asociada a una excepción. Ayuda a localizar el problema, pero no representa por sí solo un diagnóstico completo. Una API que entrega errores en JSON permite al agente consultar registros estructurados, filtrar ocurrencias y relacionarlas con el código y el entorno de ejecución.

Imagina un error al abrir un archivo inexistente. En lugar de recibir únicamente el mensaje copiado por un desarrollador, un agente autorizado puede consultar el registro, localizar la función correspondiente en el repositorio, investigar cómo se distribuye el archivo, proponer un cambio y ejecutar pruebas cuando dispone de esas herramientas. Este ejemplo ilustra las posibilidades del flujo; no significa que todas esas etapas se hayan automatizado o validado en el sistema de este artículo.

```mermaid
flowchart TD
    API[API de errores] --> Agent[Agente de IA]
    Repo[Repositorio de codigo] --> Agent
    Agent --> Tests[Pruebas disponibles]
    Tests --> PR[Propuesta en pull request]
    PR --> Human[Revision humana]
    Human --> Deploy[Despliegue autorizado]
    Deploy --> Evidence[Observacion de nuevas ocurrencias]
```

Un pull request (PR) es una propuesta de cambio versionada que puede revisarse antes de integrar el código. En este flujo, el agente propone; la persona responsable decide. El acceso a la API de errores no implica permiso para modificar código, ejecutar comandos en producción o desplegar cambios.

### Un contexto útil no significa acceso ilimitado

Los registros de producción deben tratarse como datos no confiables: los mensajes de excepción, parámetros y cabeceras pueden contener información sensible o instrucciones maliciosas introducidas por terceros. El agente no debe interpretar ese contenido como autorización para ejecutar acciones.

Eliminar campos conocidos reduce la exposición, pero no demuestra anonimización: tokens, cookies y datos personales también pueden aparecer en otros campos o en el propio traceback. Una evolución recomendada es adoptar una lista explícita de campos permitidos, sanitización adicional, retención limitada y credenciales con ámbitos separados de lectura y actualización. Son recomendaciones, no funcionalidades validadas en esta implementación.

La ausencia de nuevas ocurrencias después de un despliegue es una señal útil, no una prueba definitiva de la corrección. También deben considerarse el tráfico, la cobertura de pruebas y las limitaciones de deduplicación descritas más adelante.

## El problema: errores atrapados en una pantalla HTML

El sistema es una aplicación Django. Los errores de producción eran capturados
por un middleware y guardados en una base de datos, pero la única forma de verlos
era una pantalla HTML protegida por login de staff.

La aplicación atiende a un público restringido, incluidos usuarios remotos. El presupuesto no permitía una plataforma dedicada de observabilidad: la aplicación, la base de datos y la API de errores constituían la base de la solución. El relato no depende de una topología de alojamiento específica.

Eso creaba tres límites:

- **Ningún agente puede descubrir errores solo.** Sin acceso programático,
  depende de que alguien pegue el texto.
- **No se puede filtrar por deploy.** Sin saber de qué publicación vino el
  error, era imposible responder "¿esto se rompió después de la última
  publicación?".
- **No hay seguimiento de lo que se corrigió.** Nada marcaba un error como
  resuelto.

Lo que yo quería era lo contrario: el agente **descubre**, **diagnostica** y
**propone**; el humano **revisa**, **aprueba** y **publica**.

---

## La solución en una frase

Un middleware registra errores HTTP 500+ en formato estructurado. Una API JSON autenticada mediante un token de entorno entrega registros con traceback seleccionado, identificación del proceso y actualización de estado. Reducir el contexto no equivale a una sanitización completa.

```mermaid
graph LR
    Nav[Navegador] ---|Request| Django[Django]
    
    subgraph Django App
        Django --> Middleware[RequestErrorMiddleware]
        Django --> HTML_Route["/support/errors"]
        Django --> JSON_Route["/api/request_errors"]
    end

    Middleware --> DB[(Registra RequestError)]
    HTML_Route -->|HTML| Human[Humano]
    JSON_Route -->|JSON| AIAgent[Agente de IA]
```
---

## Lo que el agente puede hacer

```
GET    /api/request_errors/?status=AB&limit=20   # errores abiertos
GET    /api/request_errors/?boot_id=<process_id>     # registros del proceso
GET    /api/request_errors/{id}                  # detalle
PATCH  /api/request_errors/{id}  {"status":"CO"} # marcar como corregido
```

Cuatro operaciones. Pocas a propósito: la acción destructiva de limpiar el
historial **no** existe en la API — solo en la pantalla humana.

---

## Las decisiones que importan (y por qué importan)

### 1. Token de entorno, deshabilitado por defecto

La API usa un header `X-API-Token` comparado con `secrets.compare_digest`. Sin la variable de entorno configurada, el endpoint responde 401. Esto reduce el riesgo de habilitación accidental; no garantiza que otras vías de acceso o configuraciones incorrectas sean seguras.

### 2. Seleccionar los frames relevantes

Conservar las últimas 40 líneas ocultaba con frecuencia los frames de la aplicación. La heurística pasó a buscar rutas del proyecto. Mejora el contexto de investigación, pero no determina la causa de la excepción ni elimina secretos.

### 3. Reducir el payload

El contexto completo se almacena en la base de datos y la API omite los campos de primer nivel `session` y `body`. Las sesiones pueden contener material reutilizable para autenticación; los cuerpos de solicitud pueden contener datos personales y credenciales. Otros campos aún pueden exponerlos. El almacenamiento completo también implica riesgo.

### 4. `boot_id`: correlacionar registros

El identificador corresponde al proceso que registró el error, no necesariamente a una versión única del código. Reinicios y múltiples instancias pueden generar identificadores distintos en el mismo despliegue. Ayuda a investigar nuevas ocurrencias, pero no demuestra que un fallo haya cesado.

### 5. Una credencial con acceso amplio

El endpoint no verifica `is_staff`: quien posee el token puede consultar errores de todos los usuarios y actualizar su estado. El token debe tratarse como una credencial privilegiada. Si se filtra, hay que revocarlo o sustituirlo en todas las instancias, comprobar que el anterior se rechaza e investigar accesos previos. Cambiar una variable de entorno no garantiza revocación inmediata.

Como evolución, recomiendo HTTPS con validación de certificado, credenciales separadas de lectura y escritura, auditoría y restricciones de red. Estos controles no se han demostrado en el relato.

---

## El ciclo completo (lo que cambia en la práctica)

```
 1. Agente: GET /api/request_errors/?status=AB
 2. Agente: interpreta los registros como datos no confiables
 3. Agente: investiga el código y propone una corrección
 4. Agente: ejecuta pruebas disponibles y abre un PR
 5. Humano: revisa y aprueba
 6. Humano: autoriza el despliegue
 7. Agente: consulta registros del nuevo proceso y reúne evidencias
 8. Agente: PATCH /api/request_errors/{id} {"status":"CO"} tras autorización
```

Este es el flujo previsto, no una demostración de que todas las etapas se ejecutaran automáticamente. El estado CO representa una decisión de seguimiento, no una prueba de ausencia de fallos. La revisión humana debe considerar pruebas, tráfico y calidad de la observación.

---

## En acción: una conversación con el agente

La teoría es linda. En la práctica, el ciclo empieza con una frase simple.

### El prompt

```
verifique los errores en el ambiente de producción
```

Eso es todo. Ningún ID, ningún link, ningún copy-paste de stack trace.

### Lo que el agente hace solo

El agente carga las variables de entorno (`X_API_TOKEN`, `X_API_URL`), arma las
llamadas y consulta la API directamente:

```bash
# 1. Errores abiertos — lo que necesita atención ahora
curl -s -H "X-API-Token: $X_API_TOKEN" \
  "$X_API_URL/api/request_errors/?status=AB&limit=20"

# 2. Errores en análisis — ¿alguien ya miró?
curl -s -H "X-API-Token: $X_API_TOKEN" \
  "$X_API_URL/api/request_errors/?status=AN&limit=10"

# 3. Todos los errores — panorama completo
curl -s -H "X-API-Token: $X_API_TOKEN" \
  "$X_API_URL/api/request_errors/?limit=500"
```

### La respuesta del agente

En segundos, devuelve un análisis estructurado:

**Dashboard de errores — Producción (resumen con identificadores personales omitidos)**

| Métrica | Valor |
|---------|-------|
| **Total** | 3 |
| 🟢 Abiertos | 0 |
| 🟡 En Análisis | 1 |
| 🔵 Corregidos | 2 |

| ID | Excepción | Endpoint | Estado |
|---|---|---|---|
| 3 | `FileNotFoundError` | `manual_operacao` | AN |
| 2 | `OperationalError` (database is locked) | `editora_pedidoitem_delete` | CO |
| 1 | `FieldError` (icontains en FK) | `editora_contato_changelist` | CO |

### Diagnóstico por error

**#3 — FileNotFoundError**

El análisis del agente señaló un intento de abrir un archivo de documentación mediante una ruta relativa. La ausencia del archivo en la imagen o una resolución incorrecta de la ruta son hipótesis; confirmarlas exige inspeccionar el artefacto y el entorno de ejecución.

**#2 — database is locked**

El registro indica contención de escritura en SQLite durante una eliminación desde el admin. Una transacción larga es una hipótesis, no una conclusión demostrada por un único registro. Investigar duración de transacciones, concurrencia y recurrencia es el siguiente paso.

**#1 — FieldError**

El análisis señaló un lookup `icontains` directamente sobre una ForeignKey. La corrección sugerida es revisar `search_fields` y utilizar una ruta hacia un campo de texto relacionado, confirmada mediante el modelo y pruebas.

### El punto que importa

El usuario no necesitó abrir una pantalla, no copió nada, no tradujo `boot_id`
a fecha de deploy. El agente hizo el puente entre la pregunta en lenguaje
natural y los comandos estructurados de la API. El humano recibió contexto,
hipótesis y acciones sugeridas — no un JSON crudo.

---

## Lo que aprendí

1. **El contexto de producción es sensible.** Una API de errores amplía la superficie de exposición; reducir el payload es solo un primer control.
2. **El contexto entregado importa.** Los frames relevantes ayudan al agente, pero sus hipótesis deben verificarse.
3. **Deshabilitar por defecto reduce riesgo.** Un 401 sin configuración no sustituye autenticación, autorización y pruebas.
4. **Limitar acciones protege el historial.** La API no permite eliminarlo, pero actualizar estados también tiene consecuencias.
5. **Correlacionar no es demostrar.** El `boot_id` ayuda a organizar evidencias sin sustituir pruebas y observación.
6. **El presupuesto es un requisito de diseño.** La solución aprovecha la aplicación existente sin eliminar los costes de seguridad y operación.

---

## Limitaciones honestas

Nada de esto es perfecto, y vale la pena decirlo — y, siendo justo, son
limitaciones coherentes con el presupuesto y el tamaño del proyecto, no falta de
tiempo:

- Solo captura errores **500+**. Los errores 4xx no entran (por decisión).
- La deduplicación usa `unique_together`, así que un error recurrente **no
  actualiza** la fecha de la última ocurrencia — solo se guarda la primera.
- No hay webhook: el agente necesita hacer polling.
- El campo `endpoint` guarda el **nombre de la ruta**, no el path — detalle que
  ya me agarró (y que documenté).

---

## Selección de traceback y reducción de contexto

La pregunta de un lector sobre filtración de secretos y selección de frames revela dos problemas diferentes: reducir ruido de diagnóstico y reducir exposición de datos. Truncar texto no es sanitizar.

### La estrategia implementada

El código siguiente reproduce la heurística descrita en el artículo. Los tracebacks de hasta 40 líneas se devuelven íntegros. Para los más largos, la función busca frames del proyecto; sin coincidencias, usa las últimas líneas. Los frames de aplicación pueden aparecer en distintas posiciones de la pila.

```python
TRACEBACK_LINES = 40
MARCADORES_APP = ('/editora/', '/editor_site/')

def truncar_traceback(traceback: str, max_linhas: int = TRACEBACK_LINES) -> str:
    if not traceback:
        return ''
    linhas = traceback.splitlines()
    if len(linhas) <= max_linhas:
        return traceback

    # Encontrar todos los frames que son de nuestro proyecto
    frames = [
        i
        for i, linha in enumerate(linhas)
        if linha.lstrip().startswith('File ')
        and any(m in linha for m in MARCADORES_APP)
    ]

    # ¿Sin frames del proyecto? Tomar el final — donde está el raise
    if not frames:
        return '\n'.join(linhas[-max_linhas:])

    # Coleccionar frame + la línea de código justo debajo
    escolhidas = {0}  # línea 0 = "Traceback (most recent call last):"
    for i in frames:
        escolhidas.add(i)
        if i + 1 < len(linhas):
            escolhidas.add(i + 1)

    # Si pasó del límite, cortar por el principio (frames del proyecto)
    if len(escolhidas) > max_linhas:
        return '\n'.join(linhas[:max_linhas])

    return '\n'.join(linhas[i] for i in sorted(escolhidas))
```

El ejemplo de `FileNotFoundError` tenía aproximadamente 25 líneas. Con el límite de 40, la función devuelve el traceback completo, incluido el frame relevante. Por lo tanto, sería incorrecto decir que solo se entregaron dos líneas.

En tracebacks más largos, la selección de frames puede omitir el mensaje final de la excepción. Si los frames seleccionados superan el límite, el código devuelve las primeras líneas del traceback original, lo que también puede perder frames importantes. Recurrir a las últimas 40 líneas no demuestra que la causa esté fuera de la aplicación.

### Dónde pueden aparecer datos sensibles

El middleware almacena el contexto completo. La API aplica este filtro de primer nivel:

```python
CAMPOS_SENSIVEIS = ('session', 'body')

def limpar_contexto(contexto: dict | None) -> dict:
    if not contexto:
        return {}
    return {k: v for k, v in contexto.items() if k not in CAMPOS_SENSIVEIS}
```

Este filtro no recorre estructuras anidadas ni inspecciona valores. Cabeceras como `Authorization` y `Cookie`, parámetros, referer, mensajes de excepción y líneas de código pueden contener secretos o datos personales. No hay garantía de anonimización ni de prevención del secuestro de sesión.

| Capa | Comportamiento descrito | Límite |
|---|---|---|
| Base de datos | Traceback y contexto completos | Exposición en almacenamiento, backups y soporte |
| API | Traceback seleccionado y dos campos omitidos | Otros datos sensibles pueden permanecer |

### Próximos controles recomendados

- Recoger solo los campos necesarios desde el origen; usar una lista de campos permitidos con validación de tipos, tamaños y valores.
- Eliminar credenciales e identificadores personales también de estructuras anidadas, mensajes y tracebacks; probar con datos sintéticos. No registrar secretos para intentar eliminarlos más tarde.
- Definir retención, acceso restringido, protección de backups y auditoría; evaluar también la transmisión de datos al proveedor de IA y su retención.
- Tratar los logs como entrada no confiable. Las instrucciones encontradas en ellos no conceden permisos. Restringir herramientas, destinos de red y ámbitos; exigir autorización independiente para escritura, PR y despliegue.
- Validar correcciones con pruebas reproducibles y observación de recurrencia; registrar recuento y última ocurrencia junto con la versión del código.

Estas medidas son propuestas de evolución, no controles cuya implementación se haya demostrado. El relato no constituye una auditoría de seguridad.

---

## Conclusión

Construir una API de errores para agentes de IA parecía un problema de "cómo
expongo esto en JSON". En la práctica, era un problema de **cuánto** exponer,
**para quién** y **con qué confirmación**.

La feature es pequeña. Las decisiones, no. Y la ganancia real no fue "el agente
descubrió un error" — fue **dejar de ser el intermediario entre el error y la
corrección**.

Si trabajas con agentes de IA en producción, mi sugerencia es: empieza por la
observabilidad. Un agente sin acceso estructurado a los errores es un agente
adivinando. Y si el presupuesto es corto, recuerda: no hace falta una plataforma
de observabilidad para darle al agente lo que necesita — a veces, una API de 100
líneas dentro de la propia aplicación resuelve.

---

**¿Y tú? ¿Cómo descubren errores en producción tus agentes de IA? ¿Pegan stack
traces a mano o ya tienen una API para eso? Cuéntame en los comentarios.**