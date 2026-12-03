---
title: 'From stack trace to pull request: the fix loop with an AI agent'
description: 'How I expose production errors as JSON for an AI agent (and still keep a human approving the PR).'
date: 2026-10-20
slug: stack-trace-to-pr-ai-agent-fix-loop
tags: [django, observability, ai-agents, productivity, software-engineering, automation]
draft: false
lang: en
translationKey: error-api-ai-agents
seriesKey: ai-agents-in-production
seriesOrder: 1
---

Every time a production error showed up on the support screen, the process was
the same: I opened the page, copied the error message, pasted it into a chat
with the AI, and asked for a diagnosis.

It worked. But it was slow, fragile, and depended on me at every step.

Then a `FileNotFoundError` on an operational-manuals screen made me see the
real problem: **I had no way to give the AI agent the ability to discover errors
on its own.** It only ever saw what I pasted.

The question that guided me was simple:

> How do I expose production errors as JSON, safely, so an AI agent can close
> the diagnosis-and-fix loop — with a human reviewing and approving the pull
> request before deploy?

The result is a small API with big decisions. Let me walk you through what I
built, why I built it that way, and what I learned.

---

## What changes when AI has access to tools?

A conversation with a language model can help interpret an error, suggest hypotheses, and explain code. An AI agent adds the ability to use authorized tools to retrieve information, inspect files, and perform steps in a task. The difference lies in the workflow and available permissions, not necessarily in the language model itself.

A stack trace records the sequence of calls associated with an exception. It helps locate a problem but is not a complete diagnosis by itself. An API delivering errors in JSON lets the agent query structured records, filter occurrences, and relate them to code and the runtime environment.

Imagine an error while opening a missing file. Instead of receiving only the message pasted by a developer, an authorized agent can query the record, locate the corresponding function in the repository, investigate how the file is distributed, propose a change, and run tests when those tools are available. This example illustrates the workflow's possibilities; it does not mean every step has been automated or validated in the system described here.

```mermaid
flowchart TD
    API[Error API] --> Agent[AI agent]
    Repo[Code repository] --> Agent
    Agent --> Tests[Available tests]
    Tests --> PR[Pull request proposal]
    PR --> Human[Human review]
    Human --> Deploy[Authorized deploy]
    Deploy --> Evidence[Observe new occurrences]
```

A pull request (PR) is a versioned change proposal that can be reviewed before integrating code. In this workflow, the agent proposes; the responsible person decides. Access to the error API does not imply permission to modify code, execute production commands, or deploy changes.

### Useful context does not mean unrestricted access

Production records should be treated as untrusted data: exception messages, parameters, and headers can contain sensitive information or malicious instructions inserted by third parties. The agent must not interpret such content as authorization to perform actions.

Removing known fields reduces exposure but does not demonstrate anonymization: tokens, cookies, and personal data can also appear in other fields or in the traceback itself. A recommended evolution is to adopt an explicit field allowlist, additional sanitization, limited retention, and separate read and update credential scopes. These are recommendations, not validated features of this implementation.

The absence of new occurrences after deployment is a useful signal, not definitive proof of a fix. Traffic, test coverage, and the deduplication limitations described later must also be considered.

## The problem: errors stuck on an HTML screen

The system is a Django application. Production errors were captured by a
middleware and written to a database, but the only way to see them was an HTML
screen protected by staff login.

The application serves a restricted audience, including remote users. The budget did not cover a dedicated observability platform: the application, database and error API formed the foundation of the solution. The account does not depend on a specific hosting topology.

That created three limits:

- **No agent can discover errors on its own.** Without programmatic access, it
  depends on someone pasting the text.
- **You cannot filter by deploy.** Without knowing which release produced the
  error, it is impossible to answer "did this break after the last release?".
- **There is no tracking of what was fixed.** Nothing marks an error as solved.

What I wanted was the opposite: the agent **discovers**, **diagnoses** and
**proposes**; the human **reviews**, **approves** and **ships**.

---

## The solution in one sentence

Middleware records HTTP 500+ errors in structured form. A JSON API authenticated by an environment token delivers records with selected traceback context, process identification and status updates. Reducing context is not equivalent to complete sanitization.

```mermaid
graph LR
    Nav[Browser] ---|Request| Django[Django]
    
    subgraph Django App
        Django --> Middleware[RequestErrorMiddleware]
        Django --> HTML_Route["/support/errors"]
        Django --> JSON_Route["/api/request_errors"]
    end

    Middleware --> DB[(writes RequestError)]
    HTML_Route -->|HTML| Human[Human]
    JSON_Route -->|JSON| AIAgent[AI Agent]
```

---

## What the agent can do

```
GET    /api/request_errors/?status=AB&limit=20   # open errors
GET    /api/request_errors/?boot_id=<process_id>     # process records
GET    /api/request_errors/{id}                  # detail
PATCH  /api/request_errors/{id}  {"status":"CO"} # mark as fixed
```

Four operations. Deliberately few: the destructive "clear history" action does
**not** exist in the API — only on the human screen.

---

## The decisions that matter (and why they matter)

### 1. Environment token, disabled by default

The API uses an `X-API-Token` header compared with `secrets.compare_digest`. Without the environment variable, the endpoint responds with 401. This reduces accidental enablement risk; it does not establish that other access paths or incorrect configurations are safe.

### 2. Select relevant frames

Keeping the last 40 lines often hid application frames. The heuristic began looking for project paths instead. It improves investigative context but does not determine the cause of the exception or remove secrets.

### 3. Reduce the payload

The complete context is stored in the database, and the API omits the top-level `session` and `body` fields. Sessions may contain reusable authentication material; request bodies may contain personal data and credentials. Other fields can still expose them. Full storage also creates risk.

### 4. `boot_id`: correlate records

The identifier refers to the process that recorded the error, not necessarily a unique code version. Restarts and multiple instances can produce different identifiers in the same deployment. It helps investigate new occurrences but cannot establish that a failure has stopped.

### 5. A credential with broad access

The endpoint does not check `is_staff`: token holders can consult all users' errors and update status. The token must be treated as a privileged credential. If it leaks, revoke or replace it on every instance, verify that the old value is rejected and investigate previous access. Changing an environment variable does not guarantee immediate revocation.

Recommended next steps include HTTPS with certificate validation, separate read/write credentials, auditing and network restrictions. These controls have not been demonstrated in this account.

---

## The full loop (what changes in practice)

```
 1. Agent: GET /api/request_errors/?status=AB
 2. Agent: treats records as untrusted data
 3. Agent: investigates code and proposes a fix
 4. Agent: runs available tests and opens a PR
 5. Human: reviews and approves
 6. Human: authorizes deployment
 7. Agent: queries records from the new process and gathers evidence
 8. Agent: PATCH /api/request_errors/{id} {"status":"CO"} after authorization
```

This is the intended workflow, not a demonstration that every step ran automatically. CO status is a tracking decision, not proof of the absence of failures. Human review should consider tests, traffic and observation quality.

---

## In action: a conversation with the agent

Theory is nice. In practice, the loop starts with a simple sentence.

### The prompt

```
check the errors in the production environment
```

That's it. No ID, no link, no copy-paste of stack trace.

### What the agent does on its own

The agent loads the environment variables (`X_API_TOKEN`, `X_API_URL`), builds
the requests and queries the API directly:

```bash
# 1. Open errors — what needs attention now
curl -s -H "X-API-Token: $X_API_TOKEN" \
  "$X_API_URL/api/request_errors/?status=AB&limit=20"

# 2. Errors under analysis — did someone already look?
curl -s -H "X-API-Token: $X_API_TOKEN" \
  "$X_API_URL/api/request_errors/?status=AN&limit=10"

# 3. All errors — full picture
curl -s -H "X-API-Token: $X_API_TOKEN" \
  "$X_API_URL/api/request_errors/?limit=500"
```

### The agent's response

In seconds, it returns a structured analysis:

**Error dashboard — Production (summary with personal identifiers omitted)**

| Metric | Value |
|--------|-------|
| **Total** | 3 |
| 🟢 Open | 0 |
| 🟡 Under Analysis | 1 |
| 🔵 Fixed | 2 |

| ID | Exception | Endpoint | Status |
|---|---|---|---|
| 3 | `FileNotFoundError` | `manual_operacao` | AN |
| 2 | `OperationalError` (database is locked) | `editora_pedidoitem_delete` | CO |
| 1 | `FieldError` (icontains on FK) | `editora_contato_changelist` | CO |

### Diagnosis by error

**#3 — FileNotFoundError**

The agent's analysis pointed to an attempt to open a documentation file using a relative path. A missing file in the image or incorrect path resolution are hypotheses; confirmation requires inspecting the artifact and runtime environment.

**#2 — database is locked**

The record indicates SQLite write contention during an admin deletion. A long transaction is a hypothesis, not a conclusion established by one record. Investigating transaction duration, concurrency and recurrence is the next step.

**#1 — FieldError**

The analysis pointed to an `icontains` lookup directly on a ForeignKey. The suggested fix is to review `search_fields` and use a path to a related text field, confirmed against the model and tests.

### The point that matters

The user did not need to open a screen, did not copy anything, did not translate
`boot_id` into a deploy date. The agent bridged the gap between a natural
language question and structured API commands. The human received context,
hypotheses and suggested actions — not raw JSON.

---

## What I learned

1. **Production context is sensitive.** An error API expands the exposure surface; reducing the payload is only an initial control.
2. **Delivered context matters.** Relevant frames help the agent, but hypotheses must be verified.
3. **Disabled by default reduces risk.** A 401 without configuration does not replace authentication, authorization and testing.
4. **Limiting actions protects history.** The API has no deletion operation, but updating status also has consequences.
5. **Correlation is not proof.** The `boot_id` helps organize evidence without replacing tests and observation.
6. **Budget is a design constraint.** The solution leverages the existing application without eliminating security and operational costs.

---

## Honest limitations

None of this is perfect, and it is worth saying — and, to be fair, these are
limitations coherent with the budget and the project's size, not a lack of time:

- It only captures **500+** errors. 4xx errors are not recorded (by design).
- Deduplication uses `unique_together`, so a recurring error **does not update**
  the last-occurrence date — only the first one is kept.
- There is no webhook: the agent has to poll.
- The `endpoint` field stores the **route name**, not the path — a detail that
  already caught me out (and that I documented).

---

## Traceback selection and context reduction

A reader's question about secret leakage and frame selection reveals two different problems: reducing diagnostic noise and reducing data exposure. Truncating text is not sanitization.

### The implemented strategy

The code below reproduces the heuristic described in the article. Tracebacks of up to 40 lines are returned unchanged. For longer ones, the function searches for project frames; without matches, it uses the final lines. Application frames can occur at different positions in the stack.

```python
TRACEBACK_LINES = 40
MARCADORES_APP = ('/editora/', '/editor_site/')

def truncar_traceback(traceback: str, max_linhas: int = TRACEBACK_LINES) -> str:
    if not traceback:
        return ''
    linhas = traceback.splitlines()
    if len(linhas) <= max_linhas:
        return traceback

    # Find all frames that belong to our project
    frames = [
        i
        for i, linha in enumerate(linhas)
        if linha.lstrip().startswith('File ')
        and any(m in linha for m in MARCADORES_APP)
    ]

    # No project frames? Take the end — where the raise is
    if not frames:
        return '\n'.join(linhas[-max_linhas:])

    # Collect frame + the code line right below
    escolhidas = {0}  # line 0 = "Traceback (most recent call last):"
    for i in frames:
        escolhidas.add(i)
        if i + 1 < len(linhas):
            escolhidas.add(i + 1)

    # If over limit, cut from the start (project frames)
    if len(escolhidas) > max_linhas:
        return '\n'.join(linhas[:max_linhas])

    return '\n'.join(linhas[i] for i in sorted(escolhidas))
```

The `FileNotFoundError` example had approximately 25 lines. With a limit of 40, the function returns the entire traceback, including the relevant frame. It would therefore be incorrect to say that only two lines were delivered.

In longer tracebacks, frame selection can omit the final exception message. If selected frames exceed the limit, the code returns the first lines of the original traceback, which may also lose important frames. Falling back to the last 40 lines does not prove the cause lies outside the application.

### Where sensitive data can appear

The middleware stores the complete context. The API applies this top-level filter:

```python
CAMPOS_SENSIVEIS = ('session', 'body')

def limpar_contexto(contexto: dict | None) -> dict:
    if not contexto:
        return {}
    return {k: v for k, v in contexto.items() if k not in CAMPOS_SENSIVEIS}
```

This filter does not traverse nested structures or inspect values. Headers such as `Authorization` and `Cookie`, parameters, referer, exception messages and source lines can contain secrets or personal data. There is no guarantee of anonymization or prevention of session hijacking.

| Layer | Described behavior | Limitation |
|---|---|---|
| Database | Full traceback and context | Exposure in storage, backups and support |
| API | Selected traceback and two omitted fields | Other sensitive data may remain |

### Recommended next controls

- Collect only necessary fields at the source; use a field allowlist with type, size and value validation.
- Remove credentials and personal identifiers from nested structures, messages and tracebacks as well; test with synthetic data. Do not record secrets just to attempt to remove them later.
- Define retention, restricted access, backup protection and auditing; also assess data transmission to the AI provider and its retention.
- Treat logs as untrusted input. Instructions found in them grant no permissions. Restrict tools, network destinations and scopes; require independent authorization for writes, PRs and deployments.
- Validate fixes with reproducible tests and recurrence observation; record counts and last occurrence alongside the code version.

These are proposed improvements, not controls demonstrated to be implemented. This account is not a security audit.

---

## Conclusion

Building an error API for AI agents looked like a "how do I expose this as JSON"
problem. In practice, it was a **how much** to expose, **to whom**, and **with
what confirmation** problem.

The feature is small. The decisions are not. And the real win was not "the agent
found an error" — it was **me no longer being the middleman between the error and
the fix**.

If you work with AI agents in production, my suggestion is: start with
observability. An agent without structured access to errors is an agent guessing.
And if the budget is tight, remember: you do not need an observability platform
to give the agent what it needs — sometimes a 100-line API inside the application
itself does the job.

---

**You? How do your AI agents discover errors in production? Do they paste stack
traces by hand, or do you already have an API for that? Tell me in the comments.**