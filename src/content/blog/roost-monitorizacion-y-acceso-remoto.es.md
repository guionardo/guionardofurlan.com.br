---
title: 'Roost: monitorización y acceso remoto sin abrir puertos'
description: 'Un servidor Go de bajo consumo, agentes que inician la conexión hacia fuera y capacidades potentes que nacen desactivadas: las decisiones detrás de Roost.'
date: 2026-12-20
slug: roost-monitorizacion-y-acceso-remoto-sin-abrir-puertos
tags: [roost, go, homelab, infraestructura]
draft: false
lang: es
translationKey: roost-monitoramento-acesso-remoto
heroImage: /images/roost-monitoring-remote-access/dashboard-machines.png
heroImageAlt: 'Panel de Roost con cinco máquinas de demostración y sus indicadores de actividad, CPU, memoria y disco'
---

## El panel que no debe convertirse en una puerta abierta

En un homelab, el problema rara vez es solo instalar un panel más. Es seguir viendo y operando máquinas que están detrás de NAT, CGNAT o firewalls sin abrir un puerto de entrada en cada una de ellas — y sin convertir el panel de monitorización en una puerta de acceso permanente a toda la red.

**Roost** es un sistema autoalojado de monitorización y acceso remoto escrito en Go. Un servidor ligero sirve el panel y coordina agentes que se ejecutan en Linux, macOS y Windows. El agente recoge métricas, atiende peticiones bajo demanda y mantiene una conexión saliente con el servidor; el servidor nunca inicia conexiones hacia las máquinas. El [código, las decisiones de arquitectura y el roadmap son públicos](https://github.com/guionardo/roost).

Este artículo presenta el problema que resuelve Roost, las decisiones que moldearon su diseño y lo que ya está implementado y validado — separando eso de las ideas que siguen siendo propuestas.

## El problema: visibilidad sin exposición permanente

Una herramienta de monitorización y acceso remoto debe responder a dos preguntas distintas: «¿qué está pasando en esta máquina?» y «necesito actuar ahora». La primera pide métricas, procesos, discos y registros. La segunda pide terminal, archivos y, en ocasiones, ver la pantalla. Ambas conviven con restricciones que tiran en direcciones opuestas:

- **Las máquinas domésticas y remotas no tienen dirección pública.** Abrir puertos en cada host amplía la superficie de ataque y depende de la configuración del router, del proveedor y del firewall.
- **El servidor debe caber en hardware pequeño.** Un ordenador de placa única con 512 MB de RAM no debería necesitar una base de datos, un runtime de JavaScript y cientos de megabytes solo para mostrar métricas y abrir un terminal.
- **Cuanto más potente es la acción, mayor es el riesgo.** El terminal, los archivos y la pantalla pueden exponer credenciales, datos personales y sistemas internos. En lugar de tratar todo como un único paquete de administración remota, cada capacidad necesita una decisión explícita para ser habilitada.

Esas tres tensiones explican buena parte del diseño de Roost.

## La arquitectura en una imagen

```mermaid
flowchart LR
    subgraph Client["Operador"]
        Browser["Navegador (LAN o HTTPS)"]
        Observability["Prometheus y Grafana"]
    end

    subgraph Server["Servidor Roost (Linux)"]
        HTTP["API HTTP y autenticacion"]
        UI["Panel HTML/JS embebido"]
        Store[("control.json atomico 0600")]
        Hub["Hub en memoria (ultima muestra y ring)"]
        Relay["Relay de terminal y archivos"]
        Metrics["/metrics"]
    end

    subgraph Host["Maquina monitorizada"]
        Agent["roost-agent (servicio no root)"]
        PTY["PTY o ConPTY"]
        Files["Operaciones confinadas con os.Root"]
        Helpers["Helpers de sesion (inactividad y foreground)"]
    end

    Browser -->|HTTP o HTTPS| HTTP
    Browser -.->|Cloudflare Tunnel| HTTP
    HTTP --> UI
    HTTP --> Store
    HTTP --> Hub
    HTTP --> Relay
    Metrics --> Observability
    Agent -->|WSS saliente con bearer token| HTTP
    Relay <-->|WSS| Agent
    Agent --> PTY
    Agent --> Files
    Agent --> Helpers
```

El diseño tiene una consecuencia práctica: **el navegador nunca habla directamente con el agente**. Habla con el servidor; el servidor usa la conexión WSS (WebSocket Secure) que el agente ya abrió para pedir una métrica, abrir un terminal o mover un archivo. Como la conexión parte del agente, la máquina monitorizada puede estar detrás de NAT o de una red doméstica sin puertos de entrada. Para acceso externo por HTTPS, el servidor puede ejecutarse detrás de un Cloudflare Tunnel; en la LAN, HTTP simple sigue siendo una opción de despliegue.

En el lado del servidor, el hub mantiene en memoria la última muestra y un anillo corto de muestras para las gráficas. `/metrics` expone los gauges para Prometheus, mientras que el historial duradero queda en Grafana. El único estado de control — usuarios, máquinas y hashes de tokens — vive en un `control.json` atómico con permisos `0600`. El panel son archivos estáticos HTML, CSS y JavaScript embebidos en el binario; no hay etapa de build con Node en el camino de release.

![Página de detalle de la máquina edge-nas con tarjetas de estado, actividad, CPU, memoria, almacenamiento, host y agente, además de la tabla de sistemas de archivos montados](/images/roost-monitoring-remote-access/machine-detail.png)

*Ejemplo de página de detalle en un entorno de demostración con datos sintéticos: nombres, direcciones `.home.arpa` y métricas son ilustrativos.*

## Decisiones que moldearon el producto

### 1. El agente inicia la conexión hacia fuera y el servidor nunca llama al agente

Es la decisión de transporte base ([ADR-0002](https://github.com/guionardo/roost/blob/main/docs/adr/0002-agent-initiated-wss.md)). Cada máquina recibe su propio token, almacenado en el servidor solo como hash SHA-256. El agente abre una conexión WSS saliente con ese token y reconecta con backoff exponencial. El servidor no necesita puerto de entrada ni VPN para alcanzar la máquina monitorizada.

La dirección del servidor tampoco queda congelada en la instalación. Operadores y administradores pueden alternar un agente en línea entre la URL de la LAN y la URL del túnel desde la página de la máquina. Antes de guardar la nueva dirección en `server-url.json`, el agente consulta `/agent/probe` en el destino con su propio token; si el objetivo no es un servidor Roost que acepte ese token, la conexión actual queda intacta.

### 2. El servidor es pequeño a propósito

Roost es un módulo Go con dos binarios: `roost`, el servidor, y `roost-agent`. El servidor compila para Linux ARMv7 sin cgo, y el agente cubre Linux, macOS y Windows. Las dependencias se mantienen bajo un presupuesto y la biblioteca estándar es la primera opción.

En la práctica, eso significa renunciar a comodidades conocidas. No hay SQLite ni ORM: el plano de control es un único archivo JSON actualizado atómicamente. Las métricas son efímeras: el hub guarda la última muestra y un anillo de corta duración en memoria, sin escribir series históricas en la tarjeta SD. El historial duradero es responsabilidad de Prometheus y Grafana. El panel es un conjunto de archivos estáticos embebidos con `go:embed`, sin bundler en el servidor.

Esas decisiones se reflejan en las mediciones del entorno de pruebas del proyecto ([ROADMAP](https://github.com/guionardo/roost/blob/main/ROADMAP.md)): unos 6,5 MB de RSS en reposo y 7,9 MB con 20 máquinas conectadas durante una prueba de carga, en diciembre de 2026. Son observaciones del entorno de pruebas, no una garantía para cualquier carga o versión futura.

### 3. Las capacidades potentes nacen desactivadas

Roost parte de un principio sencillo: una capacidad solo existe para una máquina después de que alguien con el rol adecuado la habilite. La autenticación admite el modo `local` — un único administrador en `control.json` — o `oidc`, con Keycloak u otro proveedor OpenID Connect. Los roles son `admin`, `operator` y `viewer`; `viewer` puede mirar, pero no controlar máquinas.

El terminal está desactivado por máquina y se libera explícitamente. Se ejecuta como el usuario de servicio del agente, sin elevación automática: en Linux, un agente instalado bajo un usuario normal hereda los derechos de ese usuario; la instalación de respaldo usa el usuario `roost-agent` endurecido. En Windows, el instalador acepta `-User` para una cuenta existente no administradora o `-CreateUser` para crear una cuenta local `roost-agent` con contraseña aleatoria no almacenada; la tarea se ejecuta con un token limitado y el helper de sesión interactiva permanece en la sesión del usuario.

La transferencia de archivos también nace desactivada y sin raíces por defecto. Las raíces son directorios absolutos ya existentes en el host, editables desde la página de la máquina, la API o la CLI del agente, y todas las operaciones pasan por la API `os.Root` de Go para impedir escapes mediante `..` o symlinks. Las subidas escriben un archivo temporal `0600` en el directorio de destino, verifican tamaño y SHA-256 en ambos extremos y solo entonces confirman la escritura de forma atómica. El servidor nunca almacena los bytes del archivo en disco.

### 4. Bajo demanda, en memoria y con límites explícitos

Roost intenta no convertir el diagnóstico en vigilancia. La lista de procesos se consulta bajo demanda, con filtrado y paginación hechos en el agente. El terminal mantiene una sesión activa por máquina, con una ventana de gracia de 2 minutos y hasta 128 KiB de replay en memoria para la reconexión; no hay grabación de sesiones. Las transferencias usan bloques de hasta 64 KiB, con un flujo activo por máquina y cuatro en el servidor, 100 MiB por archivo por defecto y cancelación cuando se desactiva la transferencia, se activa el mantenimiento, el token caduca o el agente se desconecta.

| Capacidad | Configuración por defecto | Límite principal |
|---|---|---|
| Terminal | desactivado por máquina | una sesión activa por máquina; replay de 2 min y 128 KiB |
| Transferencia de archivos | desactivada, sin raíces por defecto | bloques de 64 KiB; 100 MiB por archivo por defecto; 1 por máquina y 4 globales |
| Métricas | última muestra y anillo en memoria | historial duradero en Prometheus/Grafana; sin escrituras del servidor en disco |

El mismo cuidado aparece en la actividad del usuario. Roost intenta detectar la inactividad y el nombre de la aplicación en primer plano de forma best-effort, con un timeout de 2 segundos y sin bloquear la recogida. El valor informado es solo el nombre del proceso o de la aplicación — nunca el título de la ventana, el documento abierto ni los argumentos de la línea de comandos. En Linux sin X11, Wayland nativo, sesiones headless o RDP, el valor puede quedar vacío o desconocido.

### 5. Actualizaciones con confianza verificable

Los agentes se actualizan desde el propio servidor. El manifiesto de actualización está firmado con Ed25519, el SHA-256 de cada binario se verifica y una secuencia monotónica firmada se persiste en el agente para rechazar manifiestos antiguos o reproducidos. El servidor también publica los canales `stable` y `beta`, y el panel muestra versiones desactualizadas o fallos de actualización.

```mermaid
sequenceDiagram
    participant A as Agente
    participant S as Servidor
    A->>S: consulta manifiesto del canal
    S-->>A: manifiesto firmado (version, secuencia, SHA-256)
    A->>A: verifica Ed25519 y secuencia persistida
    A->>S: descarga binario
    A->>A: verifica SHA-256
    A->>A: reemplaza binario y reinicia
```

Hay una limitación conocida en ese camino: la firma del manifiesto protege el canal de actualización de Roost, pero no es una firma Authenticode. En Windows, políticas como Device Guard, AppLocker o Smart App Control todavía pueden bloquear un ejecutable sin firma de editor; el [issue #2](https://github.com/guionardo/roost/issues/2) hace seguimiento a esa pendencia. El artículo separa claramente lo que está implementado de lo que aún depende de un certificado y de la política de la máquina.

### 6. Diagnóstico útil sin contenido sensible en los registros

El agente escribe eventos JSONL con rotación de 2 MiB × 3 en el directorio de estado local. El panel consulta un fragmento bajo demanda; los registros anotan metadatos de conexión, actualización, comandos, terminal y errores, pero no el contenido del terminal, de los archivos ni los tokens. El estado SMART también se recoge con un `smartctl` externo (smartmontools 7.0+), sin embeber ni instalar la herramienta: cuando falta el binario o el permiso de lectura en los dispositivos, el panel muestra el estado y la orientación de corrección en lugar de fingir normalidad.

## Lo que funciona hoy y lo que sigue siendo un límite

En el estado actual del proyecto, Roost ya ofrece métricas en vivo y por sistema de archivos, búsqueda de procesos bajo demanda, terminal PTY/ConPTY con reconexión limitada, transferencia de archivos opt-in, estado SMART, registros del agente, actualización firmada con protección contra replay, autenticación local u OIDC, roles, modo mantenimiento, cambio remoto de la dirección del servidor y una página de ayuda en el panel. Las decisiones están registradas en los [ADRs](https://github.com/guionardo/roost/tree/main/docs/adr) y el [roadmap](https://github.com/guionardo/roost/blob/main/ROADMAP.md) mantiene el estado de cada entrega.

La validación combina `make check` (formato, `go fix`, `go vet`, pruebas, `golangci-lint` y `govulncheck`), builds cruzados para Linux ARMv7/amd64, Windows amd64 y macOS amd64/arm64, y una comprobación visual headless del panel. En el entorno de pruebas del proyecto, un NanoPi NEO Air ejecuta el servidor con cinco agentes en línea en Linux, macOS y Windows informando métricas y eventos.

Los límites también son explícitos: la detección de actividad depende del sistema gráfico y puede quedar desconocida; el terminal aún admite una sesión por máquina; la transferencia de archivos no se reanuda tras una desconexión o un reinicio; TLS directo en el binario del servidor no está implementado y el camino recomendado para WAN es Cloudflare Tunnel; no hay ACL por usuario y por máquina; y la firma Authenticode del agente de Windows sigue pendiente. Funciones como captura de pantalla bajo demanda, grabación de sesiones y agente Android siguen siendo propuestas o elementos fuera del alcance actual, no funcionalidades disponibles.

![Página de ayuda de Roost con temas de solución de problemas para agentes, terminal, archivos, SMART, dirección del servidor, cuentas de Windows y roles](/images/roost-monitoring-remote-access/help-topics.png)

*La página de ayuda embebida en el panel reúne orientación operativa; la captura usa el mismo entorno de demostración con datos sintéticos.*

## Por qué importa

Roost no intenta reemplazar una plataforma corporativa de observabilidad ni un bastion completo. Ocupa un espacio más pequeño y deliberado: el de quien quiere un único servidor ligero para ver máquinas detrás de NAT, abrir un terminal cuando hace falta y mover un archivo concreto sin convertir cada host en una exposición permanente.

La ganancia no está en acumular funciones. Está en elegir con cuidado qué mantiene estado, qué queda solo en memoria, qué necesita autorización explícita y qué nunca debe salir del host. Ese es el tipo de infraestructura que vale la pena tener en casa: lo bastante pequeña para entenderla entera, lo bastante útil para depender de ella.

## Referencias

- [Repositorio de Roost](https://github.com/guionardo/roost)
- [Registros de decisión de arquitectura (ADRs)](https://github.com/guionardo/roost/tree/main/docs/adr)
- [Roadmap y estado de validación](https://github.com/guionardo/roost/blob/main/ROADMAP.md)
- [Guía de transferencia de archivos](https://github.com/guionardo/roost/blob/main/docs/file-transfer.md)
- [Issue #2: firma de código y Device Guard en Windows](https://github.com/guionardo/roost/issues/2)
