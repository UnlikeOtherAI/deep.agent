# deep.agent — Architecture

Companion to [brief.md](brief.md). `@deep/agent` is a TypeScript library: a product calls `createAgent(config)` to get an agent bound to that product's namespace, principals, gate policy and tools, then drives it via `agent.run(...)` / `agent.propose(...)` or the MCP surface.

## Overview

```
 product (DeepSignal / DeepFinance / Doggen / …)
   │  createAgent({ product, sso, memory, gate, tools })
   ▼
 ┌─────────────────────── @deep/agent ───────────────────────┐
 │ orchestrator  (reason → plan → act; one orchestrator,     │
 │               a toolbox — not a swarm)                     │
 │   ├─ memory          remember.ninja, per-principal        │
 │   ├─ identity        SSO principals (org / team / user)   │
 │   ├─ gate + class.   redact · audit · PUBLIC…RESTRICTED    │
 │   ├─ tools           sub-agents / MCP  ← product-supplied  │
 │   └─ self-improving  experience + skills (outcome-driven)  │
 └───────────────────────────────────────────────────────────┘
     │ remember.ninja API          │ authentication.unlikeotherai.com (SSO)
```

## Packages (this repo)

| Package | Role |
|---------|------|
| `@deep/agent` | the runtime — `createAgent` / `run` / `propose` / `approve`, the orchestrator + the self-improving loop |
| `@deep/memory` | the **remember.ninja** client — per-principal namespacing, grounded-vs-personal split, embeddings recall |
| `@deep/identity` | the **SSO** client (Unlike Other Authenticator) → principals (org / team / user, role per team) |
| `@deep/gate` | the local redaction **trust-gate** + audit and the **classification** model (the data wall) |
| `@deep/tools` | tool / sub-agent orchestration + the **propose → approve → act** governance primitive |

Start as a single package `@deep/agent` re-exporting the modules; split out `@deep/memory` etc. only when a consumer needs one independently (the same extract-when-proven rule that created this repo).

## The integration contract

The product **supplies**: a `product` id (the memory namespace + scope), `sso` config, `memory` credentials, a `gate` policy (redaction + classification rules), a set of `tools` (its domain), and optionally domain `objectives`. deep.agent **owns**: the reasoning loop, memory I/O, principal resolution from the SSO token, redaction + classification enforcement, tool orchestration + governance, and the MCP surface. Nothing product-specific lives in deep.agent — the boundary is the config object ([usage.md](usage.md)).

## Tech stack

| Layer | Choice |
|-------|--------|
| Language / runtime | TypeScript (strict), Node ≥22, ESM |
| Agent / tools | `@modelcontextprotocol/sdk` (MCP), structured-output schemas (Zod) |
| Memory | the **remember.ninja** API (hosted; not the CLI) |
| Identity | **Unlike Other Authenticator** — `authentication.unlikeotherai.com` (OIDC/SSO) |
| Lint / test | eslint (`--max-warnings=0`) · 500-line/file · node:test |

## Open decisions

- Package split granularity (one `@deep/agent` vs the five sub-packages).
- MCP **server** (out-of-proc, shareable) vs in-process tool calls — likely both, behind one interface.
- The `gate` **policy schema** (how a product declares redaction + classification rules declaratively).
- Memory namespacing for a user present in **multiple products** (isolated by default; explicit cross-product sharing never automatic).
