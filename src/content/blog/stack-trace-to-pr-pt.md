---
title: 'Do stack trace ao pull request: o ciclo de correção com agente de IA'
description: 'Como exponho erros de produção em JSON para um agente de IA (e deixo um humano aprovar o PR).'
date: 2026-10-20
slug: stack-trace-ao-pr-ciclo-correcao-agente-ia
tags: [django, observability, ai-agents, productivity, software-engineering, automation]
draft: false
lang: pt
translationKey: error-api-ai-agents
seriesKey: ai-agents-in-production
seriesOrder: 1
---

Toda vez que um erro de produção aparecia na tela de suporte do sistema, o
processo era o mesmo: eu abria a página, copiava a mensagem de erro, colava na
conversa com a IA e pedia um diagnóstico.

Funcionava. Mas era lento, frágil e dependia de mim em cada elo.

Aí veio um `FileNotFoundError` numa tela de manuais operacionais que me fez
perceber o problema real: **eu não tinha como dar ao agente de IA a capacidade
de descobrir os erros sozinho.** Ele só via o que eu colasse.

A pergunta que me guiou foi simples:

> Como expor os erros de produção em JSON, de forma segura, para que um agente
> de IA feche o ciclo de diagnóstico e correção — com um humano revisando e
> aprovando o pull request antes do deploy?

O resultado é uma API pequena, com decisões grandes. Vou contar o que construí,
por que construí assim e o que aprendi no caminho.

---

## O que muda quando a IA tem acesso a ferramentas?

Uma conversa com um modelo de linguagem pode ajudar a interpretar um erro, sugerir hipóteses e explicar código. Um agente de IA acrescenta a capacidade de utilizar ferramentas autorizadas para buscar informações, inspecionar arquivos e executar etapas de uma tarefa. A diferença está no fluxo de trabalho e nas permissões disponíveis, não necessariamente no modelo de linguagem utilizado.

Um stack trace registra a sequência de chamadas associada a uma exceção. Ele ajuda a localizar o problema, mas não representa, sozinho, um diagnóstico completo. Uma API que entrega erros em JSON permite ao agente consultar registros estruturados, filtrar ocorrências e relacioná-las com o código e o ambiente de execução.

Imagine um erro ao abrir um arquivo inexistente. Em vez de receber apenas a mensagem copiada por um desenvolvedor, um agente autorizado pode consultar o registro, localizar a função correspondente no repositório, investigar como o arquivo é distribuído, propor uma alteração e executar testes, quando dispõe dessas ferramentas. Esse exemplo ilustra as possibilidades do fluxo; não significa que todas essas etapas tenham sido automatizadas ou validadas no sistema deste artigo.

```mermaid
flowchart TD
    API[API de erros] --> Agent[Agente de IA]
    Repo[Repositorio de codigo] --> Agent
    Agent --> Tests[Testes disponiveis]
    Tests --> PR[Proposta em pull request]
    PR --> Human[Revisao humana]
    Human --> Deploy[Deploy autorizado]
    Deploy --> Evidence[Observacao de novas ocorrencias]
```

Um pull request (PR) é uma proposta de alteração versionada que pode ser revisada antes de integrar o código. Neste fluxo, o agente propõe; a pessoa responsável decide. O acesso à API de erros não implica permissão para modificar código, executar comandos em produção ou publicar alterações.

### Contexto útil não significa acesso irrestrito

Registros de produção devem ser tratados como dados não confiáveis: mensagens de exceção, parâmetros e cabeçalhos podem conter informações sensíveis ou instruções maliciosas inseridas por terceiros. O agente não deve interpretar esse conteúdo como autorização para executar ações.

A remoção de campos conhecidos reduz a exposição, mas não comprova anonimização: tokens, cookies e dados pessoais também podem aparecer em outros campos ou no próprio traceback. Uma evolução recomendada é adotar uma lista explícita de campos permitidos, sanitização adicional, retenção limitada e credenciais com escopos separados de leitura e atualização. Essas são recomendações, não funcionalidades comprovadas nesta implementação.

A ausência de novas ocorrências após um deploy é um sinal útil, não prova definitiva da correção. É preciso considerar tráfego, cobertura dos testes e as limitações da deduplicação descritas adiante.

## O problema: erros presos numa tela HTML

O sistema é uma aplicação Django. Os erros de produção eram capturados por um
middleware e gravados num banco de dados, mas a única forma de vê-los era uma
tela HTML protegida por login de staff.

A aplicação atende a um público restrito, incluindo usuários remotos. O orçamento não comportava uma plataforma dedicada de observabilidade: o sistema, o banco de dados e a API de erros formavam a base da solução. O relato não depende de uma topologia específica de hospedagem.

Isso criava três limites:

- **Nenhum agente consegue descobrir erros sozinho.** Sem acesso programático,
  ele depende de alguém colar o texto.
- **Não dá para filtrar por deploy.** Sem saber de qual publicação o erro vinha,
  era impossível responder "isto quebrou depois da última publicação?".
- **Não há rastreio do que foi corrigido.** Nada marcava um erro como resolvido.

O que eu queria era o inverso: o agente **descobre**, **diagnostica** e
**propõe**; o humano **revisa**, **aprova** e **publica**.

---

## A solução em uma frase

Um middleware registra erros HTTP 500+ em formato estruturado. Uma API JSON, autenticada por token de ambiente, entrega os registros com traceback selecionado, identificação do processo e atualização de status. A redução de contexto não equivale a sanitização completa.

```mermaid
graph LR
    Nav[Navegador] ---|Request| Django[Django]
    
    subgraph Django App
        Django --> Middleware[RequestErrorMiddleware]
        Django --> HTML_Route["/support/errors"]
        Django --> JSON_Route["/api/request_errors"]
    end

    Middleware --> DB[(Grava RequestError)]
    HTML_Route -->|HTML| Human[Humano]
    JSON_Route -->|JSON| AIAgent[Agente de IA]
```

---

## O que o agente consegue fazer

```
GET    /api/request_errors/?status=AB&limit=20   # erros abertos
GET    /api/request_errors/?boot_id=<process_id>     # registros do processo
GET    /api/request_errors/{id}                  # detalhe
PATCH  /api/request_errors/{id}  {"status":"CO"} # marcar como corrigido
```

Quatro operações. É pouco de propósito: a ação destrutiva de limpar o histórico
**não** existe na API — só na tela humana.

---

## As decisões que interessam (e por que interessam)

### 1. Token de ambiente, desabilitado por padrão

A API usa um header `X-API-Token` comparado com `secrets.compare_digest`. Sem a variável de ambiente configurada, o endpoint responde 401. Isso reduz o risco de habilitação acidental; não garante que outros caminhos de acesso ou uma configuração incorreta sejam seguros.

### 2. Selecionar os frames relevantes

Cortar as últimas 40 linhas frequentemente escondia os frames da aplicação. A heurística passou a procurar caminhos do projeto. Ela melhora o contexto para investigação, mas não determina a causa da exceção nem remove segredos.

### 3. Reduzir o payload

O contexto completo é armazenado no banco e a API omite os campos de primeiro nível `session` e `body`. Sessões podem conter material reutilizável para autenticação; corpos de requisição podem conter dados pessoais e credenciais. Outros campos ainda podem expor essas informações. O armazenamento integral também representa um risco.

### 4. `boot_id`: correlacionar registros

O identificador corresponde ao processo que registrou o erro, não necessariamente a uma versão única do código. Reinícios e múltiplas instâncias podem gerar identificadores diferentes no mesmo deploy. Ele ajuda a investigar novas ocorrências, mas não comprova que uma falha deixou de acontecer.

### 5. Uma credencial com acesso amplo

O endpoint não verifica `is_staff`: quem possui o token pode consultar erros de todos os usuários e atualizar seu status. O token deve ser tratado como credencial privilegiada. Em caso de vazamento, é preciso revogar ou substituir o segredo em todas as instâncias, verificar que o antigo foi rejeitado e investigar o acesso anterior. Alterar uma variável não garante revogação imediata.

Como evolução, recomendo HTTPS com validação de certificado, credenciais separadas para leitura e escrita, auditoria e restrição de rede. Esses controles não foram demonstrados no relato.

---

## O ciclo completo (o que muda na prática)

```
 1. Agente: GET /api/request_errors/?status=AB
 2. Agente: interpreta os registros como dados não confiáveis
 3. Agente: investiga o código e propõe uma correção
 4. Agente: executa testes disponíveis e abre um PR
 5. Humano: revisa e aprova
 6. Humano: autoriza o deploy
 7. Agente: consulta registros do novo processo e reúne evidências
 8. Agente: PATCH /api/request_errors/{id} {"status":"CO"} após autorização
```

Esse é o fluxo pretendido, não uma demonstração de que todas as etapas foram executadas automaticamente. O status CO representa uma decisão de acompanhamento, não uma prova de ausência de falhas. A revisão humana deve considerar testes, tráfego e qualidade da observação.

---

## Em ação: uma conversa com o agente

A teoria é bonita. Na prática, o ciclo começa com uma frase simples.

### O prompt

```
verifique os erros no ambiente de produção
```

Isso é tudo. Nenhum ID, nenhum link, nenhum copy-paste de stack trace.

### O que o agente faz sozinho

O agente carrega as variáveis de ambiente (`X_API_TOKEN`, `X_API_URL`), monta
as chamadas e consulta a API diretamente:

```bash
# 1. Erros abertos — o que precisa de atenção agora
curl -s -H "X-API-Token: $X_API_TOKEN" \
  "$X_API_URL/api/request_errors/?status=AB&limit=20"

# 2. Erros em análise — alguém já olhou?
curl -s -H "X-API-Token: $X_API_TOKEN" \
  "$X_API_URL/api/request_errors/?status=AN&limit=10"

# 3. Todos os erros — panorama completo
curl -s -H "X-API-Token: $X_API_TOKEN" \
  "$X_API_URL/api/request_errors/?limit=500"
```

### A resposta do agente

Em segundos, ele devolve uma análise estruturada:

**Dashboard de erros — Produção (resumo com identificadores pessoais omitidos)**

| Métrica | Valor |
|---------|-------|
| **Total** | 3 |
| 🟢 Abertos | 0 |
| 🟡 Analisados | 1 |
| 🔵 Corrigidos | 2 |

| ID | Exceção | Endpoint | Status |
|---|---|---|---|
| 3 | `FileNotFoundError` | `manual_operacao` | AN |
| 2 | `OperationalError` (database is locked) | `editora_pedidoitem_delete` | CO |
| 1 | `FieldError` (icontains em FK) | `editora_contato_changelist` | CO |

### Diagnóstico por erro

**#3 — FileNotFoundError**

A análise do agente apontou uma tentativa de abrir um arquivo de documentação por caminho relativo. A ausência do arquivo na imagem ou a resolução incorreta do caminho são hipóteses; a confirmação exige verificar o artefato e o ambiente de execução.

**#2 — database is locked**

O registro indica contenção de escrita no SQLite durante uma exclusão pelo admin. Uma transação longa é uma hipótese, não uma conclusão demonstrada por um único registro. Investigar duração das transações, concorrência e recorrência é o próximo passo.

**#1 — FieldError**

A análise apontou um lookup `icontains` diretamente em uma ForeignKey. A correção sugerida é revisar `search_fields` e usar um caminho para um campo textual relacionado, confirmado pelo modelo e por testes.

### O ponto que importa

O usuário não precisou abrir uma tela, não copiou nada, não traduziu
`boot_id` para data de deploy. O agente fez a ponte entre a pergunta em
linguagem natural e os comandos estruturados na API. O humano recebeu
contexto, hipóteses e ações sugeridas — não um JSON cru.

---

## O que eu aprendi

1. **Contexto de produção é sensível.** Uma API de erros aumenta a superfície de exposição; reduzir o payload é apenas um primeiro controle.
2. **O contexto entregue importa.** Frames relevantes ajudam o agente, mas suas hipóteses precisam ser verificadas.
3. **Desabilitar por padrão reduz risco.** Um 401 sem configuração não substitui autenticação, autorização e testes.
4. **Limitar ações protege o histórico.** A API não oferece exclusão, mas atualizar status também é uma ação com consequências.
5. **Correlacionar não é comprovar.** O `boot_id` ajuda a organizar evidências, sem substituir testes e observação.
6. **Orçamento é requisito de design.** A solução aproveita a aplicação existente, sem eliminar os custos de segurança e operação.

---

## Limitações honestas

Nada disso é perfeito, e vale dizer — e, sendo justo, são limitações coerentes
com o orçamento e o tamanho do projeto, não falta de tempo:

- Só captura erros **500+**. Erros 4xx não entram (por decisão).
- A deduplicação usa `unique_together`, então um erro recorrente **não atualiza**
  a data da última ocorrência — só a primeira é guardada.
- Não há webhook: o agente precisa fazer polling.
- O campo `endpoint` guarda o **nome da rota**, não o caminho — detalhe que já
  me pegou (e que documentei).

---

## Seleção de traceback e redução de contexto

A pergunta de um leitor sobre vazamento de segredos e seleção de frames revela dois problemas diferentes: reduzir ruído para diagnóstico e reduzir exposição de dados. Truncar texto não é sanitizar.

### A estratégia implementada

O código abaixo reproduz a heurística descrita no artigo. Tracebacks de até 40 linhas são devolvidos integralmente. Para os maiores, a função busca frames do projeto; sem correspondência, usa as últimas linhas. Frames da aplicação podem aparecer em diferentes posições na pilha.

```python
TRACEBACK_LINES = 40
MARCADORES_APP = ('/editora/', '/editor_site/')

def truncar_traceback(traceback: str, max_linhas: int = TRACEBACK_LINES) -> str:
    if not traceback:
        return ''
    linhas = traceback.splitlines()
    if len(linhas) <= max_linhas:
        return traceback

    # Encontrar todos os frames que são do nosso projeto
    frames = [
        i
        for i, linha in enumerate(linhas)
        if linha.lstrip().startswith('File ')
        and any(m in linha for m in MARCADORES_APP)
    ]

    # Sem frames do projeto? Pega o fim — onde está o raise
    if not frames:
        return '\n'.join(linhas[-max_linhas:])

    # Coleta o frame + a linha de código logo abaixo
    escolhidas = {0}  # linha 0 = "Traceback (most recent call last):"
    for i in frames:
        escolhidas.add(i)
        if i + 1 < len(linhas):
            escolhidas.add(i + 1)

    # Se passou do limite, corta pelo início (frames do projeto)
    if len(escolhidas) > max_linhas:
        return '\n'.join(linhas[:max_linhas])

    return '\n'.join(linhas[i] for i in sorted(escolhidas))
```

O exemplo de `FileNotFoundError` tinha aproximadamente 25 linhas. Com o limite de 40, a função retorna o traceback inteiro, incluindo o frame relevante. Portanto, não seria correto dizer que apenas duas linhas foram entregues.

Em tracebacks maiores, a seleção de frames pode omitir a mensagem final da exceção. Se os frames selecionados excederem o limite, o código retorna as primeiras linhas do traceback original, o que também pode perder frames importantes. O fallback para as últimas 40 linhas não prova que a causa esteja fora da aplicação.

### Onde dados sensíveis podem aparecer

O middleware grava o contexto completo. A API aplica este filtro de primeiro nível:

```python
CAMPOS_SENSIVEIS = ('session', 'body')

def limpar_contexto(contexto: dict | None) -> dict:
    if not contexto:
        return {}
    return {k: v for k, v in contexto.items() if k not in CAMPOS_SENSIVEIS}
```

Esse filtro não percorre estruturas aninhadas nem inspeciona valores. Cabeçalhos como `Authorization` e `Cookie`, parâmetros, referer, mensagens de exceção e linhas de código podem conter segredos ou dados pessoais. Não há garantia de anonimização ou prevenção de sequestro de sessão.

| Camada | Comportamento descrito | Limite |
|---|---|---|
| Banco | Traceback e contexto completos | Exposição em armazenamento, backups e suporte |
| API | Traceback selecionado e dois campos omitidos | Outros dados sensíveis podem permanecer |

### Próximos controles recomendados

- Coletar apenas campos necessários já na origem; usar uma lista de campos permitidos, com validação de tipos, tamanho e valores.
- Remover credenciais e identificadores pessoais também de estruturas aninhadas, mensagens e tracebacks; testar com dados sintéticos. Não registrar segredos para depois tentar removê-los.
- Definir retenção, acesso restrito, proteção de backups e auditoria; avaliar também o envio de dados ao provedor de IA e sua retenção.
- Tratar logs como entrada não confiável. Instruções encontradas neles não concedem permissões. Restringir ferramentas, destinos de rede e escopos; exigir autorização independente para escrita, PR e deploy.
- Validar correções com testes reproduzíveis e observação de recorrência; registrar contagem e última ocorrência, além da versão do código.

Essas medidas são propostas de evolução, não controles comprovadamente implementados. O relato não constitui uma auditoria de segurança.

---

## Conclusão

Construir uma API de erros para agentes de IA parecia um problema de "como
exponho isto em JSON". Na prática, era um problema de **quanto** expor, **para
quem** e **com que confirmação**.

A feature é pequena. As decisões, não. E o ganho real não foi "o agente
descobriu um erro" — foi **eu deixar de ser o intermediário entre o erro e a
correção**.

Se você trabalha com agentes de IA em produção, minha sugestão é: comece pelo
observability. Um agente sem acesso estruturado aos erros é um agente adivinhando.
E se o orçamento é curto, lembre-se: não é preciso uma plataforma de
observabilidade para dar ao agente o que ele precisa — às vezes, uma API de 100
linhas dentro da própria aplicação resolve.

---

**E você? Como seus agentes de IA descobrem erros em produção? Colam stack
trace à mão ou já têm uma API para isso? Conta nos comentários.**