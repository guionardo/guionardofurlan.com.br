---
title: 'Self-hosted Firecrawl on K3s: from Docker Compose to GitOps'
description: 'Migrating a scraping stack to Kubernetes, resolving a startup race, and restricting access to the local network.'
date: 2026-12-03
slug: firecrawl-self-hosted-k3s
tags: [kubernetes, homelab, gitops, firecrawl, ai]
draft: false
lang: en
translationKey: homelab-firecrawl
seriesKey: homelab-k3s
seriesOrder: 8
---

When I started using AI tools for web research, I needed a way to turn pages into content that applications could process without relying on a commercial API for every extraction.

I already had Firecrawl running in Docker Compose. Rather than reinstalling it from scratch, I selected it as the first real workload for my K3s migration. The goal was not simply to change runtimes, but to make operations reproducible.

## One application, five components

The stack consists of five Deployments: the API, Playwright, PostgreSQL/NuQ, Redis, and RabbitMQ.

```mermaid
flowchart TB
    Client[LAN client] --> Traefik
    Traefik --> API[Firecrawl API]
    API --> PW[Playwright]
    API --> PG[PostgreSQL / NuQ]
    API --> Redis
    API --> RabbitMQ
```

Internal Services use ClusterIP, while Traefik provides access to the API. Images are pinned by digest so that mutable tags cannot silently change a reconstructed environment.

## Ephemeral state by design

For this phase, I chose emptyDir for PostgreSQL, Redis, and RabbitMQ. Execution data did not need to survive Pod replacement, eliminating database synchronization during cutover.

The trade-off is explicit: ongoing jobs and stored results may be lost. Applications that need to retain results must persist their own data. A different durability requirement would call for a different storage strategy.

## What readiness could not solve

The initial observation showed two historical API restarts. They were not OOM kills: a NuQ worker connected to RabbitMQ before the broker accepted connections, received ECONNREFUSED, and the process exited.

Readiness controls whether a Pod can receive traffic; it does not establish startup ordering across Deployments.

I added an initContainer using the same digest-pinned Firecrawl image to wait for TCP connectivity to PostgreSQL, Redis, RabbitMQ, and Playwright before starting the API.

This mitigates the observed race but does not replace application retries or guarantee dependency health after startup. After redeployment, all five Pods were Ready with no new restarts in the recorded sample.

## GitOps and secrets

Non-sensitive configuration lives in a ConfigMap; secrets are encrypted with SOPS + age. Flux reconciliation follows explicit dependencies: namespace, secrets, and application. The repository represents the desired state without storing plaintext credentials.

## Validate before switching off the legacy runtime

I kept Compose available during cutover. Validation included Deployment availability, Ingress access, and a real POST /v1/scrape request that returned HTTP 200, success=true, and 712 characters of Markdown.

On September 14, 2026, the observed stack used approximately 3.59 GiB of RAM and 207 millicores of CPU. The API was the largest memory consumer. This is a historical snapshot, not a capacity benchmark.

Compose was stopped after validation, with its containers and volumes preserved for rollback at that point. Database synchronization was unnecessary because the new stack's state was disposable.

## Changing the security boundary

Initially, I used Cloudflare Access with service tokens for automated clients. I subsequently restricted access to the LAN. The versioned configuration denies the public route before the tunnel wildcard; local clients use split-horizon DNS and reach Traefik directly.

This reduces external exposure but is not equivalent to per-client authentication on the LAN. Serving untrusted users would require reviewing authentication, authorization, rate limits, and outbound network controls, especially because a crawler accesses client-supplied URLs.

## The next use case

I am considering integrating Firecrawl with my Go job-search tool. Official APIs remain the first choice; when descriptions are only available on web pages, Firecrawl could extract Markdown for later normalization and classification.

This integration is a proposal, not a validated feature. The first experiment will compare extraction from one source while respecting its terms and limits.

The most important lesson from this migration is that installing an application on Kubernetes is only the beginning. Defining meaningful state, testing startup, controlling exposure, and preserving a rollback path are what make a migration operationally useful.

## References

- [Migration notes](https://github.com/guionardo/guiosoft-k3s-lab/blob/main/docs/firecrawl-migration.md)
- [Kubernetes manifests](https://github.com/guionardo/guiosoft-k3s-lab/tree/main/kubernetes/apps/firecrawl)
- [Network access policy](https://github.com/guionardo/guiosoft-k3s-lab/blob/main/terraform/cloudflare/access-firecrawl.tf)
