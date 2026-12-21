---
title: 'Roost: self-hosted monitoring and remote access without opening ports'
description: 'A low-footprint Go server, agents that dial out, and powerful capabilities that start disabled: the decisions behind Roost.'
date: 2026-12-20
slug: roost-self-hosted-monitoring-and-remote-access-without-open-ports
tags: [roost, go, homelab, infrastructure]
draft: false
lang: en
translationKey: roost-monitoramento-acesso-remoto
heroImage: /images/roost-monitoring-remote-access/dashboard-machines.png
heroImageAlt: 'Roost dashboard with five demo machines and their activity, CPU, memory and disk indicators'
---

## The dashboard that must not become an open door

In a homelab, the problem is rarely just installing one more dashboard. It is keeping visibility and operational access to machines behind NAT, CGNAT, or firewalls without opening an inbound port on every host — and without turning the monitoring panel into a permanent doorway into the whole network.

**Roost** is a self-hosted monitoring and remote-access system written in Go. A lightweight server serves the dashboard and coordinates agents running on Linux, macOS, and Windows. Each agent collects metrics, handles on-demand requests, and keeps an outbound connection to the server; the server never dials the machines. The [code, architecture decisions, and roadmap are public](https://github.com/guionardo/roost).

This article presents the problem Roost solves, the choices that shaped its design, and what is implemented and validated today — separating that from ideas that are still proposals.

## The problem: visibility without permanent exposure

A monitoring and remote-access tool must answer two different questions: “what is happening on this machine?” and “I need to act right now.” The first calls for metrics, processes, disks, and logs. The second calls for a terminal, files, and sometimes a view of the screen. Both live under constraints pulling in opposite directions:

- **Home and remote machines do not have public addresses.** Opening ports on every host expands the attack surface and depends on router, ISP, and firewall configuration.
- **The server has to fit on small hardware.** A single-board computer with 512 MB of RAM should not need a database, a JavaScript runtime, and hundreds of megabytes just to display metrics and open a terminal.
- **The more powerful the action, the higher the risk.** Terminal, files, and screen can expose credentials, personal data, and internal systems. Instead of treating everything as one remote-administration package, each capability needs an explicit decision before it is enabled.

Those three tensions explain much of Roost's design.

## The architecture in one picture

```mermaid
flowchart LR
    subgraph Client["Operator"]
        Browser["Browser (LAN or HTTPS)"]
        Observability["Prometheus and Grafana"]
    end

    subgraph Server["Roost server (Linux)"]
        HTTP["HTTP API and authentication"]
        UI["Embedded HTML/JS dashboard"]
        Store[("Atomic control.json 0600")]
        Hub["In-memory hub (latest sample and ring)"]
        Relay["Terminal and file relay"]
        Metrics["/metrics"]
    end

    subgraph Host["Monitored machine"]
        Agent["roost-agent (non-root service)"]
        PTY["PTY or ConPTY"]
        Files["os.Root-confined operations"]
        Helpers["Session helpers (idle and foreground)"]
    end

    Browser -->|HTTP or HTTPS| HTTP
    Browser -.->|Cloudflare Tunnel| HTTP
    HTTP --> UI
    HTTP --> Store
    HTTP --> Hub
    HTTP --> Relay
    Metrics --> Observability
    Agent -->|Outbound WSS with bearer token| HTTP
    Relay <-->|WSS| Agent
    Agent --> PTY
    Agent --> Files
    Agent --> Helpers
```

The diagram has a practical consequence: **the browser never talks directly to the agent**. It talks to the server; the server uses the WSS (WebSocket Secure) connection the agent already opened to request a metric, open a terminal, or move a file. Because the connection starts at the agent, the monitored machine can sit behind NAT or a home network without inbound ports. For external HTTPS access, the server can run behind a Cloudflare Tunnel; on the LAN, plain HTTP remains a deployment option.

On the server side, the hub keeps the latest sample and a short ring of samples in memory for the charts. `/metrics` exposes gauges for Prometheus, while durable history belongs to Grafana. The only control state — users, machines, and token hashes — lives in an atomic `control.json` with mode `0600`. The dashboard is plain HTML, CSS, and JavaScript embedded in the binary; there is no Node build step in the release path.

![Machine detail page for edge-nas with status, activity, CPU, memory, storage, host, and agent cards, plus the mounted-filesystems table](/images/roost-monitoring-remote-access/machine-detail.png)

*A sample machine detail page in a demo environment with synthetic data: names, `.home.arpa` addresses, and metrics are illustrative.*

## Decisions that shaped the product

### 1. The agent dials out, and the server never dials the agent

This is the foundational transport decision ([ADR-0002](https://github.com/guionardo/roost/blob/main/docs/adr/0002-agent-initiated-wss.md)). Each machine gets its own token, stored on the server only as a SHA-256 hash. The agent opens an outbound WSS connection with that token and reconnects with exponential backoff. The server needs no inbound port or VPN to reach the monitored machine.

The server address is not frozen at install time either. Operators and administrators can switch an online agent between its LAN URL and the tunnel URL from the machine page. Before saving the new address to `server-url.json`, the agent calls `/agent/probe` on the target with its own token; if the target is not a Roost server that accepts that token, the current connection stays untouched.

### 2. The server is small on purpose

Roost is one Go module with two binaries: `roost`, the server, and `roost-agent`. The server builds for Linux ARMv7 without cgo, and the agent covers Linux, macOS, and Windows. Dependencies are kept under a budget, and the standard library is the first choice.

In practice, that means giving up familiar conveniences. There is no SQLite and no ORM: the control plane is a single JSON file updated atomically. Metrics are ephemeral: the hub holds the latest sample and a short-lived ring in memory, without writing time series to the SD card. Durable history is Prometheus and Grafana's job. The dashboard is a set of static assets embedded with `go:embed`, with no bundler on the server.

Those choices show up in the project's test-environment measurements ([ROADMAP](https://github.com/guionardo/roost/blob/main/ROADMAP.md)): about 6.5 MB RSS at rest and 7.9 MB with 20 machines connected during a load test, in December 2026. These are observations from the test environment, not a guarantee for every workload or future version.

### 3. Powerful capabilities start disabled

Roost starts from a simple principle: a capability exists for a machine only after someone with the appropriate role enables it. Authentication supports `local` mode — a single administrator in `control.json` — or `oidc`, with Keycloak or another OpenID Connect provider. The roles are `admin`, `operator`, and `viewer`; a `viewer` can look, but cannot control machines.

Terminal access is disabled per machine and released explicitly. It runs as the agent's service user without automatic elevation: on Linux, an agent installed under a regular user inherits that user's rights; the hardened fallback installation uses the `roost-agent` account. On Windows, the installer accepts `-User` for an existing non-administrator account or `-CreateUser` to create a local `roost-agent` account with a random password that is not stored; the task runs with a limited token, and the interactive-session helper stays in the user's session.

File transfer also starts disabled and with no default roots. Roots are existing absolute directories on the host, editable from the machine page, the API, or the agent CLI, and every operation goes through Go's `os.Root` API to prevent `..` and symlink escapes. Uploads write a temporary `0600` file in the destination directory, verify size and SHA-256 on both ends, and only then commit the write atomically. The server never stores file bytes on disk.

### 4. On demand, in memory, and with explicit limits

Roost tries not to turn diagnostics into surveillance. Process lists are fetched on demand, with filtering and pagination done in the agent. The terminal keeps one active session per machine, with a 2-minute grace window and up to 128 KiB of in-memory replay for reconnection; there is no session recording. Transfers use chunks of up to 64 KiB, with one active stream per machine and four server-wide, 100 MiB per file by default, and cancellation when transfers are disabled, maintenance starts, the token expires, or the agent disconnects.

| Capability | Default configuration | Main limit |
|---|---|---|
| Terminal | disabled per machine | one active session per machine; 2 min and 128 KiB replay |
| File transfer | disabled, no default roots | 64 KiB chunks; 100 MiB per file by default; 1 per machine and 4 global |
| Metrics | latest sample and in-memory ring | durable history in Prometheus/Grafana; no server disk writes |

The same care appears in user activity. Roost attempts to detect idle time and the foreground application name on a best-effort basis, with a 2-second timeout and without blocking collection. The reported value is only the process or application name — never the window title, open document, or command-line arguments. On Linux without X11, native Wayland, headless sessions, or RDP, the value may be empty or unknown.

### 5. Updates with verifiable trust

Agents update from the server itself. The update manifest is signed with Ed25519, each binary's SHA-256 is verified, and a signed monotonic sequence is persisted on the agent to reject old or replayed manifests. The server also publishes `stable` and `beta` channels, and the dashboard shows outdated versions or update failures.

```mermaid
sequenceDiagram
    participant A as Agent
    participant S as Server
    A->>S: requests channel manifest
    S-->>A: signed manifest (version, sequence, SHA-256)
    A->>A: verifies Ed25519 and persisted sequence
    A->>S: downloads binary
    A->>A: verifies SHA-256
    A->>A: replaces binary and restarts
```

There is a known limitation on that path: the manifest signature protects Roost's update channel, but it is not an Authenticode signature. On Windows, policies such as Device Guard, AppLocker, or Smart App Control may still block an executable without a publisher signature; [issue #2](https://github.com/guionardo/roost/issues/2) tracks that gap. This article clearly separates what is implemented from what still depends on a certificate and machine policy.

### 6. Useful diagnostics without sensitive content in logs

The agent writes JSONL events with 2 MiB × 3 rotation in the local state directory. The dashboard fetches a tail on demand; logs record connection, update, command, terminal, and error metadata, but not terminal content, file content, or tokens. SMART status is collected with an external `smartctl` (smartmontools 7.0+), without bundling or installing the tool: when the binary or device read permission is missing, the dashboard shows the state and remediation guidance instead of pretending everything is normal.

## What works today and what remains a limit

In the project's current state, Roost already provides live and per-filesystem metrics, on-demand process search, a PTY/ConPTY terminal with bounded reconnect, opt-in file transfer, SMART status, agent logs, signed updates with replay protection, local or OIDC authentication, roles, maintenance mode, remote server-address switching, and a help page in the dashboard. The decisions are recorded in [ADRs](https://github.com/guionardo/roost/tree/main/docs/adr), and the [roadmap](https://github.com/guionardo/roost/blob/main/ROADMAP.md) tracks the status of each delivery.

Validation combines `make check` (formatting, `go fix`, `go vet`, tests, `golangci-lint`, and `govulncheck`), cross-builds for Linux ARMv7/amd64, Windows amd64, and macOS amd64/arm64, and a headless visual check of the dashboard. In the project's test environment, a NanoPi NEO Air runs the server with five online agents on Linux, macOS, and Windows reporting metrics and events.

The limits are explicit too: activity detection depends on the graphics system and may be unknown; the terminal still supports one session per machine; file transfers do not resume after disconnect or restart; direct TLS in the server binary is not implemented, and the recommended WAN path is Cloudflare Tunnel; there are no per-user, per-machine ACLs; and Authenticode signing for the Windows agent is still pending. Features such as on-demand screen capture, session recording, and an Android agent remain proposals or out-of-scope items, not available functionality.

![Roost help page with troubleshooting topics for agents, terminal, files, SMART, server address, Windows accounts, and roles](/images/roost-monitoring-remote-access/help-topics.png)

*The help page embedded in the dashboard gathers operational guidance; the screenshot uses the same demo environment with synthetic data.*

## Why it matters

Roost does not try to replace a corporate observability platform or a full bastion host. It occupies a smaller, deliberate space: for someone who wants one lightweight server to see machines behind NAT, open a terminal when needed, and move a specific file without turning every host into a permanent exposure.

The gain is not in accumulating features. It is in carefully choosing what keeps state, what stays only in memory, what requires explicit authorization, and what should never leave the host. That is the kind of infrastructure worth keeping at home: small enough to understand as a whole, useful enough to depend on.

## References

- [Roost repository](https://github.com/guionardo/roost)
- [Architecture decision records (ADRs)](https://github.com/guionardo/roost/tree/main/docs/adr)
- [Roadmap and validation status](https://github.com/guionardo/roost/blob/main/ROADMAP.md)
- [File-transfer guide](https://github.com/guionardo/roost/blob/main/docs/file-transfer.md)
- [Issue #2: Windows code signing and Device Guard](https://github.com/guionardo/roost/issues/2)
