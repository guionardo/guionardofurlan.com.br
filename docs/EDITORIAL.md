# Guia editorial do blog

Este documento orienta autores e agentes de IA na criação e revisão dos artigos do portal. Complementa [AGENTS.md](../AGENTS.md), que define as regras operacionais obrigatórias. Consulte também o [README](../README.md) e o schema de conteúdo antes de editar.

## 1. Propósito e público

O blog registra experiências de engenharia, desenvolvimento de software, infraestrutura, automação e projetos pessoais. Seu valor está em conectar problemas reais, decisões técnicas, evidências e aprendizados reutilizáveis.

Escreva para uma pessoa com experiência em desenvolvimento ou tecnologia, mas que não necessariamente conhece a ferramenta, a linguagem ou o domínio específico do artigo. Não presuma que um desenvolvedor backend já saiba administrar Kubernetes, nem que um leitor de infraestrutura conheça Go.

O objetivo não é simplificar a ponto de perder profundidade, e sim oferecer contexto suficiente para que o leitor acompanhe o raciocínio.

## 2. Contextualização antes da implementação

A abertura deve responder, preferencialmente nos primeiros parágrafos:

- Qual problema existe e quem é afetado?
- O que é a tecnologia central e para que serve?
- Por que ela é relevante para este problema?
- O que o leitor aprenderá e quais conhecimentos prévios são necessários?

Preserve uma abertura narrativa forte quando existir. Introduza os conceitos antes do primeiro trecho que depende deles, sem interromper a narrativa com um glossário extenso. Expanda siglas na primeira ocorrência quando não forem evidentes para o público. Diferencie ferramentas semelhantes pelo papel que cumprem.

Use um exemplo concreto para conectar o conceito à prática. Por exemplo, antes de listar Prometheus, Loki e Tempo, apresente uma API hipotética lenta: métricas mostram a dimensão do problema, logs registram eventos e traces mostram o caminho e a duração das operações. Identifique a situação como ilustrativa, não como incidente observado.

Explique o mecanismo apenas até o nível necessário para compreender a decisão. Ofereça links de aprofundamento em vez de repetir manuais. Em uma série, vincule a publicação anterior quando relevante, mas deixe cada artigo compreensível isoladamente.

## 3. Estrutura de referência

Adapte a estrutura ao tipo e ao tamanho do artigo. Não imponha oito seções a um texto curto.

| Elemento | Pergunta que deve responder |
| --- | --- |
| Motivação | Qual problema concreto motivou o trabalho? |
| Contextualização | O que é a tecnologia, como ajuda e o que o leitor precisa saber? |
| Arquitetura | Quais componentes existem e como se relacionam? |
| Implementação | O que foi feito e por que esta abordagem foi escolhida? |
| Evidências | O que foi realmente testado, observado ou medido? |
| Trade-offs | Quais custos, riscos, alternativas e limites permanecem? |
| Aprendizados | O que pode ser reaproveitado em outros projetos? |
| Referências | Onde consultar fontes, código e material relacionado? |

Em tutoriais, inclua pré-requisitos, ambiente de referência, passos verificáveis, resultado esperado e diagnóstico de falhas relevantes. Em relatos de arquitetura, privilegie decisões, alternativas e consequências. Em benchmarks, descreva metodologia, condições, unidades e limites de interpretação. Em apresentações de projetos, diferencie funcionalidades disponíveis de roadmap.

## 4. Voz e legibilidade

- Use linguagem direta, natural e profissional, com parágrafos curtos e títulos informativos.
- Preserve a voz do autor. Primeira pessoa exige experiência, motivação ou decisão fornecida ou confirmada por ele.
- Evite superlativos, marketing, frases genéricas de IA, falsas dicotomias e repetição.
- Explique o motivo das decisões, não apenas a sequência de comandos.
- Use termos técnicos em inglês quando forem naturais ao público, explicando-os quando necessário.
- Não confunda acessibilidade textual com redução da precisão técnica.

## 5. Evidências, fontes e responsabilidade

Classifique mentalmente cada afirmação relevante:

| Natureza | Como apresentar |
| --- | --- |
| Implementado | Código, configuração ou documentação verificável; não implica operação em produção. |
| Validado | Teste executado, ambiente, resultado e data quando disponíveis. |
| Observado | Medição ou evento registrado, com contexto e limites. |
| Proposto | Experimento, hipótese, decisão futura ou recurso planejado. |
| Ilustrativo | Exemplo explicitamente hipotético, não experiência do autor. |

Não invente experiências, números, versões, resultados, citações, links ou testes. Não transforme um README em prova de funcionamento nem um build bem-sucedido em prova de publicação. Distinga configuração declarada no Git de estado atual do ambiente. Métricas históricas devem manter sua data e escopo. Corrija inconsistências entre documentação antiga e configuração atual ou declare a incerteza.

Prefira documentação oficial, especificações, código e registros primários. Verifique versões, APIs, comandos e informações mutáveis antes de publicar. Use referências próximas das afirmações relevantes e links para commits ou versões quando a reprodução depender deles.

Não exponha secrets, tokens, dados privados, logs sensíveis ou informações de terceiros sem autorização. Use exemplos sanitizados e respeite licenças e atribuições. Explique os limites de segurança quando forem relevantes; não apresente isolamento de rede como autenticação.

## 6. Diagramas, código e imagens

Use Mermaid quando um fluxo, relacionamento, sequência ou fronteira de responsabilidade for mais claro visualmente. Um diagrama deve responder a uma pergunta concreta, ter rótulos compreensíveis e corresponder ao texto. Identifique arquitetura proposta e exemplos ilustrativos.

Use blocos de código com linguagem declarada, comandos reproduzíveis e placeholders claramente identificados em exemplos (nunca credenciais reais). Explique o resultado esperado e as condições de execução. Diferencie comandos de leitura de comandos destrutivos ou que alteram infraestrutura.

Imagens devem acrescentar informação, ter origem autorizada e texto alternativo útil. Localize rótulos, legendas e texto alternativo nas traduções. Siga os caminhos e regras do AGENTS.md.

## 7. Idiomas, metadados e fontes canônicas

Todo artigo público deve ter versões PT-BR, EN e ES, completas e semanticamente equivalentes, na mesma entrega. Traduza naturalmente; preserve fatos, ressalvas, comandos, nomes próprios e unidades. Localize links internos quando houver tradução correspondente.

Use Markdown em `src/content/blog/`. Consulte `src/content.config.ts` para o schema vigente. Declare `lang` (pt, en ou es), `translationKey` estável compartilhada pelo trio, título, descrição, data, slug, tags e draft. Comece o corpo com H2, pois o layout fornece H1. Para séries, preserve `seriesKey` e `seriesOrder` equivalentes.

Slugs são únicos por idioma e representam URLs públicas; o ID interno da collection é distinto, gerado pelo caminho do arquivo. Preserve slugs, nomes de arquivos, data original e chaves existentes durante revisões, salvo migração explícita. Não reintroduza colisões de IDs entre traduções.

A série Homelab Kubernetes tem fontes editoriais em `guionardo/guiosoft-k3s-lab/docs/articles/` para os artigos catalogados. Antes de revisar um artigo dessa série, consulte o catálogo e o importador descrito no README. Se estiver catalogado, revise o trio na fonte canônica e sincronize o portal; não mantenha alterações apenas na cópia importada, pois uma nova importação pode sobrescrevê-las. Se não estiver catalogado, identifique sua fonte e proponha a sincronização quando apropriado, sem duplicar ownership. Não altere outro repositório sem autorização para esse escopo.

## 8. Fluxo de revisão e publicação

1. Leia o artigo completo, suas traduções e fontes; identifique o objetivo e lacunas de contexto.
2. Planeje alterações pequenas, preservando voz, evidências, URLs e conteúdo não relacionado.
3. Revise simultaneamente PT, EN e ES, inclusive metadados e links.
4. Novos artigos ficam com `draft: true` até autorização de publicação; artigos existentes mantêm seu estado.
5. Para mudanças de conteúdo ou código, execute `npm ci` se necessário e `npm run build` com uma versão de Node compatível com o Astro instalado.
6. Confira os arquivos HTML de cada tradução em `dist/`, navegação entre idiomas, links, Mermaid, RSS e sitemap. Rascunhos devem ficar ausentes das rotas públicas. Um build verde sozinho não garante que todas as traduções foram geradas.
7. Abra PR com escopo claro, fontes consultadas, validações efetivamente executadas e pendências. Não faça merge ou deploy sem autorização. Confirme a publicação no ambiente real após o deploy.
8. Documentação exclusivamente interna não exige build, conforme AGENTS.md.

O build executa `npm run validate:blog` após o Astro para conferir metadados, traduções, ordem das séries, rotas HTML, canonical, hreflang, RSS e sitemap. Use `npm run test:blog` para testar o validador e `npm run validate:blog` para repetir a checagem sobre um build existente. A revisão visual de Mermaid, links do corpo e qualidade editorial continua manual. Preserve o fluxo de publicação pelo Cloudflare e o fluxo de propostas por issue já existente; não crie um pipeline paralelo.

## 9. Checklist editorial

- [ ] O leitor entende o problema, a tecnologia e sua utilidade antes dos detalhes?
- [ ] Os conceitos essenciais e siglas estão explicados no momento adequado?
- [ ] A narrativa mantém profundidade e evita repetição?
- [ ] As decisões têm justificativa, alternativas ou limites quando relevantes?
- [ ] Fatos, exemplos, propostas e resultados estão claramente separados?
- [ ] Fontes, comandos, versões e medições foram conferidos?
- [ ] Diagramas, imagens e links acrescentam informação e estão corretos?
- [ ] As três traduções são completas e equivalentes?
- [ ] A fonte canônica, metadados, URLs e estado de publicação foram preservados?
- [ ] Não existem dados sensíveis, afirmações inventadas ou placeholders em conteúdo publicado?
- [ ] Build, rotas e navegação foram conferidos quando aplicável, com pendências relatadas?

## 10. Revisão inicial do acervo

Ordem proposta para revisões em entregas separadas:

1. Kubernetes em casa, observabilidade e GitOps.
2. Backup e Disaster Recovery, medição de recuperação e consistência de backups.
3. OCI Registry e engenharia reversa do no-break.
4. PHP legado com Dev Containers, NanoPi NEO Air e agentes de IA.

Os artigos sobre Firecrawl, e-mail local, GIFs de terminal e iteração de pastas em Python não precisam de uma ampliação introdutória prioritária. Rascunhos ficam fora deste ciclo inicial e continuam sem publicação. Reavalie essa ordem após a leitura integral e a conferência das fontes canônicas.
