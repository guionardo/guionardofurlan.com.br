---
title: 'Firecrawl self-hosted en K3s: de Docker Compose a GitOps'
description: 'Migración de una stack de scraping a Kubernetes, resolución de una carrera de arranque y acceso limitado a la red local.'
date: 2026-12-03
slug: firecrawl-self-hosted-k3s
tags: [kubernetes, homelab, gitops, firecrawl, ai]
draft: false
lang: es
translationKey: homelab-firecrawl
seriesKey: homelab-k3s
seriesOrder: 8
---

Cuando empecé a utilizar herramientas de IA para investigar en la web, surgió la necesidad de transformar páginas en contenido procesable por aplicaciones sin depender de una API comercial para cada extracción.

Ya tenía Firecrawl ejecutándose en Docker Compose. En lugar de reinstalarlo desde cero, lo elegí como la primera carga de trabajo real de mi migración a K3s. El objetivo no era simplemente cambiar el runtime, sino conseguir una operación reproducible.

## Una aplicación, cinco componentes

La stack consta de cinco Deployments: API, Playwright, PostgreSQL/NuQ, Redis y RabbitMQ.

```mermaid
flowchart TB
    Client[LAN client] --> Traefik
    Traefik --> API[Firecrawl API]
    API --> PW[Playwright]
    API --> PG[PostgreSQL / NuQ]
    API --> Redis
    API --> RabbitMQ
```

Los Services internos son ClusterIP; Traefik concentra el acceso a la API. Las imágenes están fijadas por digest para evitar cambios silenciosos durante una reconstrucción.

## Estado efímero por decisión

En esta fase elegí emptyDir para PostgreSQL, Redis y RabbitMQ. Los datos de ejecución no necesitaban sobrevivir al reemplazo de un Pod, lo que eliminó la sincronización de bases de datos durante la transición.

La contrapartida es explícita: pueden perderse trabajos en curso y resultados almacenados. Las aplicaciones que necesiten conservar resultados deben persistir sus propios datos. Si cambian los requisitos de durabilidad, deberá cambiar la estrategia de almacenamiento.

## Lo que readiness no resolvió

La primera observación mostró dos reinicios históricos de la API. No fueron causados por falta de memoria: un worker NuQ intentó conectarse a RabbitMQ antes de que el broker aceptara conexiones, recibió ECONNREFUSED y terminó el proceso.

Readiness determina si un Pod puede recibir tráfico; no establece el orden de arranque entre Deployments.

Añadí un initContainer que reutiliza la imagen Firecrawl fijada por digest y espera conectividad TCP con PostgreSQL, Redis, RabbitMQ y Playwright antes de iniciar la API.

Esto mitiga la carrera observada, pero no sustituye los reintentos de la aplicación ni garantiza la salud posterior de las dependencias. Tras el redeploy, los cinco Pods estaban Ready sin nuevos reinicios en la muestra registrada.

## GitOps y secretos

La configuración no sensible reside en un ConfigMap; los secretos están cifrados con SOPS + age. Flux reconcilia dependencias explícitas: namespace, secretos y aplicación. El repositorio representa el estado deseado sin almacenar credenciales en texto plano.

## Validar antes de apagar el runtime anterior

Mantuve Compose disponible durante la transición. La validación incluyó disponibilidad de Deployments, acceso por Ingress y una solicitud real POST /v1/scrape que devolvió HTTP 200, success=true y 712 caracteres de Markdown.

El 14 de septiembre de 2026, la stack consumía aproximadamente 3,59 GiB de RAM y 207 millicores de CPU. La API era el mayor consumidor de memoria. Es una muestra histórica, no una prueba de capacidad.

Compose se detuvo después de la validación, preservando sus contenedores y volúmenes para rollback en ese momento. No fue necesario sincronizar bases de datos porque el estado de la nueva stack era desechable.

## Cambiar el perímetro de seguridad

Inicialmente utilicé Cloudflare Access con service tokens para clientes automatizados. Después restringí el acceso a la LAN. La configuración versionada bloquea la ruta pública antes del wildcard del túnel; los clientes locales usan DNS split-horizon y llegan directamente a Traefik.

Esto reduce la exposición externa, pero no equivale a autenticación por cliente en la LAN. Para atender usuarios no confiables habría que revisar autenticación, autorización, límites y controles de salida de red, especialmente porque un crawler accede a URLs proporcionadas por los clientes.

## El próximo caso de uso

Estoy considerando integrar Firecrawl con mi herramienta de búsqueda de empleo en Go. Las APIs oficiales siguen siendo la primera opción; cuando las descripciones solo estén disponibles en páginas web, Firecrawl podría extraer Markdown para normalización y clasificación posteriores.

Esta integración es una propuesta, no una funcionalidad validada. El primer experimento comparará la extracción de una fuente respetando sus condiciones y límites.

La lección principal es que instalar una aplicación en Kubernetes es solo el comienzo. Definir qué estado importa, probar el arranque, controlar la exposición y preservar una vía de rollback son las acciones que hacen operativamente útil una migración.

## Referencias

- [Migration notes](https://github.com/guionardo/guiosoft-k3s-lab/blob/main/docs/firecrawl-migration.md)
- [Kubernetes manifests](https://github.com/guionardo/guiosoft-k3s-lab/tree/main/kubernetes/apps/firecrawl)
- [Network access policy](https://github.com/guionardo/guiosoft-k3s-lab/blob/main/terraform/cloudflare/access-firecrawl.tf)
