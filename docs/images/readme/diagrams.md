# README diagrams (Mermaid source)

Source for the diagrams of the README and `docs/HOW_IT_WORKS.md`: copy a block as is. GitHub renders
Mermaid in light and dark themes, so they carry no colours of their own. Every fact comes from
[CLAUDE.md](../../../CLAUDE.md), [ARCHITECTURE.md](../../ARCHITECTURE.md) and
[ACP_AGENTS.md](../../ACP_AGENTS.md) (§1 model, §3 messages, §4c tasks, §5 `st`); if one of those
changes, change the diagram with it.

## 1. Architecture

```mermaid
flowchart LR
    browser["Browser<br/>TypeScript SPA + xterm.js<br/>(Cloudflare Pages)"]

    subgraph host["Self-hosted Linux box"]
        backend["Backend<br/>Express REST + ws WebSocket"]
        db[("SQLite<br/>one local file")]
        subgraph docker["Docker"]
            subgraph s1["Session container (one per session)"]
                tmux["tmux<br/>Terminal tabs"]
                ws1["Workspace + Git repo"]
                runner["ACP runner"] -->|"ACP over stdio"| adapter["Agent adapter"]
                adapter -->|"edits, runs, commits"| ws1
                tmux --- ws1
            end
        end
    end

    model["Model provider"]

    browser <-->|"HTTPS + WebSocket<br/>(Cloudflare Tunnel)"| backend
    backend --- db
    backend <-->|"docker exec: terminal, Files, Git"| tmux
    runner <-->|"/api/acp: claim, result, st send"| backend
    adapter --> model
```

## 2. A request, from the person to the topic

```mermaid
sequenceDiagram
    actor P as Person (web)
    participant B as Backend + SQLite
    participant R1 as Runner of @arq
    participant A1 as @arq
    participant R2 as Runner of @dev
    participant A2 as @dev

    P->>B: posts in a topic, to @arq
    Note over B: stored before the 201
    R1->>B: claims the oldest pending message
    B-->>R1: the message, with its context
    R1->>A1: prompt (ACP)
    A1->>B: st send @dev "…" (same topic)
    A1-->>R1: turn ends, without waiting for @dev
    R1->>B: result of @arq's first turn
    R2->>B: claims it
    R2->>A2: prompt (ACP)
    A2-->>R2: turn ends
    R2->>B: result of @dev
    Note over B: the result goes back to @arq as a reply
    B-->>P: /ws/acp: states and answers, live in the topic
    R1->>B: claims the reply
    R1->>A1: prompt with @dev's answer
    A1-->>R1: turn ends
    R1->>B: result of @arq
    B-->>P: the final answer, in the topic
```

## 3. A task's life

```mermaid
stateDiagram-v2
    [*] --> todo: created by the person or a coordinating agent
    todo --> doing: the assignee starts
    doing --> review: the assignee hands it in
    review --> doing: changes asked
    review --> done: approved by the reviewer, never the assignee
    done --> doing: reopened by the reviewer or the person
    done --> [*]

    note right of doing
        Blocked is a reason, not a status: the task waits on the person, on another task or on GitHub (PR checks, merge, a run, a deploy). What really runs, waits or was interrupted is derived on read.
    end note
```
