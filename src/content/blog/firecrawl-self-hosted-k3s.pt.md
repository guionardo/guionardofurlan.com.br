---
title: 'Firecrawl self-hosted no K3s: do Docker Compose ao GitOps'
description: 'Como migrei uma stack de scraping para Kubernetes, resolvi uma corrida de startup e delimitei seu acesso à rede local.'
date: 2026-12-03
slug: firecrawl-self-hosted-k3s
tags: [kubernetes, homelab, gitops, firecrawl, ai]
draft: false
lang: pt
translationKey: homelab-firecrawl
seriesKey: homelab-k3s
seriesOrder: 8
---

Quando comecei a usar ferramentas de IA para pesquisar informações na web, surgiu uma necessidade: transformar páginas em conteúdo que pudesse ser processado por aplicações, sem depender de uma API comercial para cada extração.

Eu já tinha o Firecrawl rodando em Docker Compose. Em vez de reinstalá-lo do zero, escolhi esse serviço como o primeiro workload real da migração para K3s. O objetivo não era simplesmente trocar o runtime, mas tornar a operação reproduzível.

## Uma aplicação, cinco componentes

O Firecrawl não é apenas uma API HTTP. A stack que migrei tem cinco Deployments: API, Playwright, PostgreSQL/NuQ, Redis e RabbitMQ.

```mermaid
flowchart TB
    Client[LAN client] --> Traefik
    Traefik --> API[Firecrawl API]
    API --> PW[Playwright]
    API --> PG[PostgreSQL / NuQ]
    API --> Redis
    API --> RabbitMQ
```

Os Services internos são ClusterIP; Traefik concentra o acesso à API. As imagens foram fixadas por digest, evitando que uma tag mutável alterasse silenciosamente o ambiente em uma reconstrução.

## Estado descartável por decisão, não por acidente

Nesta fase, escolhi usar emptyDir para PostgreSQL, Redis e RabbitMQ. Os dados de execução não precisavam sobreviver à substituição de um Pod. Isso eliminou a necessidade de sincronizar bancos durante o cutover.

A contrapartida é explícita: trabalhos em andamento e resultados armazenados nessa stack podem ser perdidos. Uma aplicação que precise conservar resultados deve persistir seus próprios dados. Se o requisito mudar, a estratégia de armazenamento também deverá mudar.

## O problema que readiness não resolveu

A primeira observação revelou dois restarts históricos da API. O motivo não era OOMKilled: um worker NuQ tentou conectar ao RabbitMQ antes de o broker aceitar conexões, recebeu ECONNREFUSED e o processo terminou.

Readiness controla a disponibilidade de um Pod para receber tráfego; não estabelece uma ordem de inicialização entre Deployments.

Adicionei um initContainer que reutiliza a imagem Firecrawl fixada por digest e aguarda conectividade TCP com PostgreSQL, Redis, RabbitMQ e Playwright antes de iniciar a API.

A solução reduz a corrida observada, mas não substitui retries na aplicação nem garante que uma dependência continuará saudável depois do startup.

Após o redeploy, os cinco Pods ficaram Ready, sem novos restarts na amostra registrada.

## GitOps e secrets

A configuração não sensível fica em ConfigMap; os secrets são cifrados com SOPS + age. A reconciliação do Flux segue dependências explícitas: namespace, secrets e aplicação. O repositório passa a representar o estado desejado, sem guardar credenciais em texto puro.

## Validar antes de desligar o legado

Mantive o Compose disponível durante o cutover. A validação incluiu disponibilidade dos Deployments, acesso pelo Ingress e um scrape real usando POST /v1/scrape, que retornou HTTP 200, success=true e 712 caracteres de Markdown.

Na observação de 14 de setembro de 2026, a stack consumia aproximadamente 3,59 GiB de RAM e 207 millicores de CPU. A API era o principal consumidor de memória. É uma fotografia daquele momento, não um benchmark de capacidade.

O Compose foi parado após a validação, com containers e volumes preservados para rollback naquele momento. Não precisei sincronizar bancos porque o estado da nova stack era descartável.

## Uma mudança na fronteira de segurança

Inicialmente, usei Cloudflare Access com service tokens para clientes automatizados. Depois, decidi restringir o serviço à LAN. A configuração versionada bloqueia a rota pública antes do wildcard do túnel; clientes locais usam split-horizon DNS e chegam diretamente ao Traefik.

Isso reduz a exposição externa, mas não equivale a autenticação por cliente na LAN. Se a API passar a atender usuários não confiáveis, será necessário revisar autenticação, autorização, limites e controles de saída de rede, especialmente porque um crawler acessa URLs fornecidas pelos clientes.

## O próximo caso de uso

Uma possibilidade é integrar o Firecrawl à minha ferramenta de pesquisa de vagas em Go. APIs oficiais continuam sendo a primeira opção; quando a descrição estiver disponível apenas em uma página, o Firecrawl pode extrair Markdown para normalização e classificação posterior.

A integração ainda é uma proposta, não uma funcionalidade validada. O primeiro experimento será comparar a extração de uma fonte, respeitando seus termos e limites.

O aprendizado mais importante desta migração foi que instalar uma aplicação em Kubernetes é apenas o início. Definir o estado que importa, testar a inicialização, controlar a exposição e preservar um caminho de rollback são o que tornam a migração operacionalmente útil.

## Referências

- [Migration notes](https://github.com/guionardo/guiosoft-k3s-lab/blob/main/docs/firecrawl-migration.md)
- [Kubernetes manifests](https://github.com/guionardo/guiosoft-k3s-lab/tree/main/kubernetes/apps/firecrawl)
- [Network access policy](https://github.com/guionardo/guiosoft-k3s-lab/blob/main/terraform/cloudflare/access-firecrawl.tf)
