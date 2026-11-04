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
| `@deep/agent` | the runtime — `createAgent` / `run` / `propose` / `approve`, the orchestrator, plus standalone helpers: bounded learning proposals, `selectWithinBudget` and the learning-eval engine (`learning-eval/`). The self-improving loop itself is target architecture, not shipped ([self-improving.md](self-improving.md)) |
| `@deep/memory` | memory types, classification rules and local development store; service consumers import the canonical **remember.ninja** SDK directly |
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

## Run lifecycle & reliability (the harness)

deep.agent is the harness, so a **run** is a first-class, durable object — not a chat transcript.

- **Durable run state.** A run is a state machine whose state (goal, scope, tools used, approvals, blockers, outcome) is **persisted server-side**. The context window is *not* state — it truncates, drifts and resets; the run record is the source of truth, so a run is resumable and hand-offable without context loss.
- **Two phases, never merged: shape → dispatch.** First *shape* the task — clarify scope + acceptance criteria against memory; then *dispatch* — execute against the locked scope. Conflating clarification and execution in one turn is a known failure mode.
- **The run is the unit of instrumentation.** Each run records intent parsed, tools called, permissions hit, approvals requested, **user corrections** (an interrupt / edit / denial / reopen is a *label*), completion and acceptance — this is what the experience loop ([self-improving.md](self-improving.md)) learns from.
- **Producer ≠ certifier.** The agent that produces an artifact never signs off its own work: a separate reviewer pass — or `fuse()` ([fusion.md](fusion.md)) — checks it before it leaves, and the orchestrator **verifies against the artifact** rather than trusting a self-reported "done."
- **Gates are code, not prompts.** A permission boundary the model must not cross is enforced by the runtime ([tools.md](tools.md)), not by an instruction. "Don't do X" is not a control; *not having the capability to do X* is.
- **The prompt is laid out for the cache and sized once.** A run's messages are segments with a stability class (`prefix` / `run` / `turn`), from which the cache key and the breakpoints follow, and the window is split once into the answer's reserve, the input budget and the transcript's trigger and target ([context-caching.md](context-caching.md)); a product supplies its blocks and its window and computes neither twice.

## Open decisions

- Package split granularity (one `@deep/agent` vs the five sub-packages).
- MCP **server** (out-of-proc, shareable) vs in-process tool calls — likely both, behind one interface.
- The `gate` **policy schema** (how a product declares redaction + classification rules declaratively).
- Memory namespacing for a user present in **multiple products** (isolated by default; explicit cross-product sharing never automatic).
