---
title: 'Roost: monitoramento e acesso remoto sem abrir portas'
description: 'Um servidor Go de baixo consumo, agentes que discam para fora e capacidades poderosas que nascem desligadas: as decisões por trás do Roost.'
date: 2026-12-20
slug: roost-monitoramento-e-acesso-remoto-sem-abrir-portas
tags: [roost, go, homelab, infraestrutura]
draft: false
lang: pt
translationKey: roost-monitoramento-acesso-remoto
heroImage: /images/roost-monitoring-remote-access/dashboard-machines.png
heroImageAlt: 'Dashboard do Roost com cinco máquinas de demonstração e seus indicadores de atividade, CPU, memória e disco'
---

## O painel que não pode virar uma porta aberta

Em um homelab, o problema raramente é só instalar mais um painel. É continuar enxergando e operando máquinas que ficam atrás de NAT, CGNAT ou firewalls, sem abrir uma porta de entrada em cada uma delas — e sem transformar o painel de monitoramento em uma porta de acesso permanente para toda a rede.

O **Roost** é um sistema auto-hospedado de monitoramento e acesso remoto escrito em Go. Um servidor leve expõe o dashboard e coordena agentes que rodam em Linux, macOS e Windows. O agente coleta métricas, atende pedidos sob demanda e mantém uma conexão de saída com o servidor; o servidor nunca disca para as máquinas. O [código, as decisões de arquitetura e o roadmap estão públicos](https://github.com/guionardo/roost).

Este artigo apresenta o problema que o Roost resolve, as escolhas que moldaram o desenho e o que já está implementado e validado — separando isso das ideias que ainda são proposta.

## O problema: visibilidade sem exposição permanente

Uma ferramenta de monitoramento e acesso remoto precisa responder a duas perguntas diferentes: “o que está acontecendo nesta máquina?” e “preciso agir agora”. A primeira pede métricas, processos, discos e logs. A segunda pede terminal, arquivos e, em alguns casos, ver a tela. As duas convivem com restrições que puxam em direções opostas:

- **Máquinas domésticas e remotas não têm endereço público.** Abrir portas em cada host aumenta a superfície de ataque e depende de configuração de roteador, provedor e firewall.
- **O servidor precisa caber em hardware pequeno.** Um computador de placa única com 512 MB de RAM não deveria precisar de um banco de dados, um runtime JavaScript e centenas de megabytes para mostrar métricas e abrir um terminal.
- **Quanto mais poderosa a ação, maior o risco.** Terminal, arquivos e tela podem expor credenciais, dados pessoais e sistemas internos. Em vez de tratar tudo como um pacote único de administração remota, cada capacidade precisa de uma decisão explícita para ser habilitada.

Essas três tensões explicam boa parte do desenho do Roost.

## A arquitetura em uma imagem

```mermaid
flowchart LR
    subgraph Client["Operador"]
        Browser["Navegador (LAN ou HTTPS)"]
        Observability["Prometheus e Grafana"]
    end

    subgraph Server["Servidor Roost (Linux)"]
        HTTP["API HTTP e autenticação"]
        UI["Dashboard HTML/JS embutido"]
        Store[("control.json atômico 0600")]
        Hub["Hub em memória (último sample e ring)"]
        Relay["Relay de terminal e arquivos"]
        Metrics["/metrics"]
    end

    subgraph Host["Máquina monitorada"]
        Agent["roost-agent (serviço não-root)"]
        PTY["PTY ou ConPTY"]
        Files["Operações confinadas com os.Root"]
        Helpers["Helpers de sessão (ociosidade e foreground)"]
    end

    Browser -->|HTTP ou HTTPS| HTTP
    Browser -.->|Cloudflare Tunnel| HTTP
    HTTP --> UI
    HTTP --> Store
    HTTP --> Hub
    HTTP --> Relay
    Metrics --> Observability
    Agent -->|WSS de saída com bearer token| HTTP
    Relay <-->|WSS| Agent
    Agent --> PTY
    Agent --> Files
    Agent --> Helpers
```

O desenho tem uma consequência prática: **o navegador nunca fala diretamente com o agente**. Ele conversa com o servidor; o servidor usa a conexão WSS (WebSocket Secure) já aberta pelo agente para pedir uma métrica, abrir um terminal ou mover um arquivo. Como a conexão parte do agente, a máquina monitorada pode estar atrás de NAT ou de uma rede doméstica sem portas de entrada. Para acesso externo via HTTPS, o servidor pode ficar atrás de um Cloudflare Tunnel; na LAN, HTTP simples continua sendo uma opção de implantação.

Do lado do servidor, o hub mantém em memória o último sample e um anel curto de amostras para os gráficos. O `/metrics` expõe os gauges para um Prometheus, enquanto o histórico durável fica no Grafana. O único estado de controle — usuários, máquinas e hashes de tokens — vive em um `control.json` atômico com permissão `0600`. O dashboard é HTML, CSS e JavaScript simples embutidos no binário; não há etapa de build com Node no caminho de release.

![Página de detalhe da máquina edge-nas com cartões de status, atividade, CPU, memória, armazenamento, host e agente, além da tabela de sistemas de arquivos montados](/images/roost-monitoring-remote-access/machine-detail.png)

*Exemplo de página de detalhe em um ambiente de demonstração com dados sintéticos: nomes, endereços `.home.arpa` e métricas são ilustrativos.*

## Decisões que moldaram o produto

### 1. O agente disca para fora e o servidor nunca disca para o agente

Essa é a decisão de transporte de base ([ADR-0002](https://github.com/guionardo/roost/blob/main/docs/adr/0002-agent-initiated-wss.md)). Cada máquina recebe um token próprio, armazenado apenas como hash SHA-256 no servidor. O agente abre uma conexão WSS de saída com esse token e reconecta com backoff exponencial. O servidor não precisa de porta de entrada nem de VPN para alcançar a máquina monitorada.

O endereço do servidor também não ficou congelado na instalação. Operadores e administradores podem alternar um agente online entre a URL da LAN e a URL do túnel pela página da máquina. Antes de gravar o novo endereço em `server-url.json`, o agente consulta `/agent/probe` no destino com o próprio token; se o alvo não for um servidor Roost que aceite aquele token, a conexão atual permanece intacta.

### 2. O servidor é pequeno de propósito

O Roost é um módulo Go com dois binários: `roost`, o servidor, e `roost-agent`. O servidor compila para Linux ARMv7 sem cgo, e o agente cobre Linux, macOS e Windows. As dependências são mantidas sob orçamento e a biblioteca padrão é a primeira escolha.

Na prática, isso significa abrir mão de conveniências conhecidas. Não há SQLite nem ORM: o plano de controle é um único arquivo JSON atualizado atomicamente. As métricas são efêmeras: o hub guarda o último sample e um anel de curta duração em memória, sem gravar séries históricas no cartão SD. O histórico durável é responsabilidade do Prometheus e do Grafana. O dashboard é um conjunto de arquivos estáticos embutidos com `go:embed`, sem bundler no servidor.

Essas escolhas aparecem nas medições do ambiente de teste do projeto ([ROADMAP](https://github.com/guionardo/roost/blob/main/ROADMAP.md)): cerca de 6,5 MB de RSS em repouso e 7,9 MB com 20 máquinas conectadas durante um teste de carga, em dezembro de 2026. São observações do ambiente de teste, não uma garantia para qualquer carga ou versão futura.

### 3. Recursos poderosos nascem desligados

O Roost parte de um princípio simples: uma capacidade só existe para uma máquina depois que alguém com papel adequado a habilita. O modelo de autenticação aceita modo `local` — um administrador único em `control.json` — ou `oidc`, com Keycloak ou outro provedor OpenID Connect. Os papéis são `admin`, `operator` e `viewer`; `viewer` enxerga, mas não controla máquinas.

O terminal é desabilitado por máquina e liberado explicitamente. Ele roda como o usuário de serviço do agente, sem elevação automática: no Linux, um agente instalado sob um usuário comum herda os direitos desse usuário; a instalação de fallback usa o usuário `roost-agent` endurecido. No Windows, o instalador aceita `-User` para uma conta existente não administradora ou `-CreateUser` para criar uma conta local `roost-agent` com senha aleatória não armazenada; a tarefa roda com token limitado e o helper de sessão interativa permanece na sessão do usuário.

A transferência de arquivos também nasce desligada e sem raízes padrão. As raízes são diretórios absolutos já existentes no host, editáveis pela página da máquina, pela API ou pela CLI do agente, e todas as operações passam pela API `os.Root` do Go para impedir escape por `..` ou symlinks. Uploads escrevem um arquivo temporário `0600` no diretório de destino, verificam tamanho e SHA-256 nas duas pontas e só então confirmam a gravação de forma atômica. O servidor nunca armazena os bytes do arquivo em disco.

### 4. Sob demanda, em memória e com limites explícitos

O Roost tenta não transformar diagnóstico em vigilância. Lista de processos é buscada sob demanda, com filtro e paginação feitos no agente. O terminal mantém uma sessão ativa por máquina, com uma janela de graça de 2 minutos e até 128 KiB de replay em memória para reconexão; não há gravação de sessão. Transferências usam blocos de até 64 KiB, com um fluxo ativo por máquina e quatro no servidor, 100 MiB por arquivo por padrão e cancelamento quando a transferência é desabilitada, a manutenção é ativada, o token expira ou o agente desconecta.

| Capacidade | Configuração padrão | Limite principal |
|---|---|---|
| Terminal | desligado por máquina | uma sessão ativa por máquina; replay de 2 min e 128 KiB |
| Transferência de arquivos | desligada, sem raízes padrão | blocos de 64 KiB; 100 MiB por arquivo por padrão; 1 por máquina e 4 globais |
| Métricas | último sample e anel em memória | histórico durável no Prometheus/Grafana; sem gravação no servidor |

O mesmo cuidado aparece na atividade do usuário. O Roost tenta detectar ociosidade e o nome do aplicativo em primeiro plano de forma best-effort, com timeout de 2 segundos e sem bloquear a coleta. O valor reportado é apenas o nome do processo ou aplicativo — nunca o título da janela, o documento aberto ou os argumentos da linha de comando. Em Linux sem X11, Wayland nativo, sessões headless ou RDP, o valor pode ficar vazio ou desconhecido.

### 5. Atualização com confiança verificável

Agentes se atualizam a partir do próprio servidor. O manifesto de atualização é assinado com Ed25519, cada binário tem SHA-256 verificado e uma sequência monotônica assinada é persistida no agente para rejeitar manifiestos antigos ou reproduzidos. O servidor também publica canais `stable` e `beta`, e o dashboard mostra versões desatualizadas ou falhas de atualização.

```mermaid
sequenceDiagram
    participant A as Agente
    participant S as Servidor
    A->>S: consulta manifesto do canal
    S-->>A: manifesto assinado (versão, sequência, SHA-256)
    A->>A: verifica Ed25519 e sequência persistida
    A->>S: baixa o binário
    A->>A: verifica SHA-256
    A->>A: troca o binário e reinicia
```

Há uma limitação conhecida nesse caminho: a assinatura do manifesto protege o canal de atualização do Roost, mas não é uma assinatura Authenticode. No Windows, políticas como Device Guard, AppLocker ou Smart App Control ainda podem bloquear um executável sem assinatura de editor; o [issue #2](https://github.com/guionardo/roost/issues/2) acompanha essa pendência. O artigo separa claramente o que está implementado do que ainda depende de certificado e política da máquina.

### 6. Diagnóstico útil sem conteúdo sensível nos logs

O agente grava eventos em JSONL com rotação de 2 MiB × 3 no diretório de estado local. O dashboard busca um trecho sob demanda; os logs registram metadados de conexão, atualização, comandos, terminal e erros, mas não o conteúdo do terminal, dos arquivos ou dos tokens. O status SMART também é coletado com um `smartctl` externo (smartmontools 7.0+), sem embutir nem instalar a ferramenta: quando falta o binário ou permissão de leitura nos dispositivos, o dashboard mostra o estado e a orientação de correção em vez de fingir normalidade.

## O que está funcionando e o que ainda é limite

No estado atual do projeto, o Roost já oferece métricas ao vivo e por sistema de arquivos, busca de processos sob demanda, terminal PTY/ConPTY com retomada limitada, transferência de arquivos opt-in, status SMART, logs do agente, atualização assinada com proteção contra replay, autenticação local ou OIDC, papéis, modo manutenção, troca remota de endereço do servidor e uma página de ajuda no dashboard. As decisões estão registradas em [ADRs](https://github.com/guionardo/roost/tree/main/docs/adr) e o [roadmap](https://github.com/guionardo/roost/blob/main/ROADMAP.md) mantém o status de cada entrega.

A validação combina `make check` (formatação, `go fix`, `go vet`, testes, `golangci-lint` e `govulncheck`), builds cruzados para Linux ARMv7/amd64, Windows amd64 e macOS amd64/arm64, e uma verificação visual headless do dashboard. No ambiente de teste do projeto, um NanoPi NEO Air executa o servidor com cinco agentes online em Linux, macOS e Windows reportando métricas e eventos.

Os limites também são explícitos: a detecção de atividade depende do sistema gráfico e pode ficar desconhecida; o terminal ainda suporta uma sessão por máquina; a transferência de arquivos não retoma após desconexão ou reinício; TLS direto no binário do servidor não foi implementado e o caminho recomendado para WAN é o Cloudflare Tunnel; não há ACL por usuário por máquina; e a assinatura Authenticode do agente Windows continua pendente. Recursos como captura de tela sob demanda, gravação de sessões e agente Android seguem como propostas ou itens fora do escopo atual, não como funcionalidades disponíveis.

![Página de ajuda do Roost com tópicos de solução de problemas para agentes, terminal, arquivos, SMART, endereço do servidor, conta do Windows e papéis](/images/roost-monitoring-remote-access/help-topics.png)

*A página de ajuda embutida no dashboard reúne orientações operacionais; a captura usa o mesmo ambiente de demonstração com dados sintéticos.*

## Por que isso importa

O Roost não tenta substituir uma plataforma corporativa de observabilidade nem um bastion completo. Ele ocupa um espaço menor e deliberado: o de quem quer um único servidor leve para enxergar máquinas atrás de NAT, abrir um terminal quando necessário e mover um arquivo específico sem transformar cada host em uma exposição permanente.

O ganho não está em acumular recursos. Está em escolher com cuidado o que mantém estado, o que fica apenas em memória, o que precisa de autorização explícita e o que nunca deve sair do host. Esse é o tipo de infraestrutura que vale a pena manter em casa: pequena o bastante para entender inteira, útil o bastante para depender dela.

## Referências

- [Repositório Roost](https://github.com/guionardo/roost)
- [Registros de decisão de arquitetura (ADRs)](https://github.com/guionardo/roost/tree/main/docs/adr)
- [Roadmap e status de validação](https://github.com/guionardo/roost/blob/main/ROADMAP.md)
- [Guia de transferência de arquivos](https://github.com/guionardo/roost/blob/main/docs/file-transfer.md)
- [Issue #2: assinatura de código e Device Guard no Windows](https://github.com/guionardo/roost/issues/2)
