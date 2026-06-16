# deep.agent — Implementation blueprint

**deep.agent is the generalised extraction of [Nessie](https://github.com/UnlikeOtherAI/nessie)'s production agent core** (an agentic-Slack platform), wrapped around DeepSignal's **memory / SSO / data-separation** model, with **patterns** from the third-party **Hermes** agent (Nous Research, MIT). We **port** Nessie's proven code, take Hermes' **ideas** (not its code), and design fresh only what neither has. Nessie then becomes a **consumer** — it re-implements its agent on deep.agent (dogfooding the extraction).

> **High-confidence signal:** where **Nessie and Hermes independently converge** — budget-aware loop, structured error classification, context compaction, isolated sub-agent delegation, robust MCP — adopt without hesitation; two production agents reached the same design.

## Port from Nessie (our code — ADOPT)

| Area | Nessie source | Take |
|------|---------------|------|
| **Agentic loop** | `worker/src/run/agentic-loop.ts` | budget caps (iters / tool-calls / wallclock / cost), loop-detection breaker, context trim @≈85%, retry budget; `LoopCallbacks` / `LoopResult`. Port ≈as-is. |
| **Error classification + retry** | `worker/src/run/error-classification.ts` | classify model errors → retry / compact-and-retry / surface. |
| **Circuit breaker** | `worker/src/run/circuit-breaker.ts` | per-tool failure trip + auto-reset. |
| **Tool dispatch** | `worker/src/run/tool-dispatch.ts` | one interface over MCP / HTTP — **extend with direct fn-calls** (don't make MCP the only path). |
| **Tool policy** | `worker/src/run/tool-policy.ts` | deny-overrides authz + subtask-spawn guard. |
| **Memory pipeline** | `packages/memory/*` | `captureThought` (embed + dedup) → `extractReasoning` → `consolidateRunMemories` (episodic→semantic) → `searchThoughts` (pgvector + scope/visibility) → `recordRecallSignal` / `recordOutcome`. Keep the pipeline; back it with `LocalMemoryStore` now and remember.ninja later. |
| **Memory schema** | `packages/schemas/src/memory.ts` | episodic / semantic / procedural · intent / reason / constraint / preference / fact · visibility private→org → maps onto our classification wall. |
| **Access / governance schemas** | `packages/schemas/{access-context,governance,ledger}.ts` | actor + tenant + action + approval-proof; RBAC (scope / action / effect / conditions, deny-overrides); cost attribution + invocation ledger. Map tenant → our org/team/user principals. |
| **Approval gate** | `api/src/services/approvals.ts` | proposal → approval with expiry + continuation token = our propose → approve → act. |
| **Budget + ledger** | `packages/runtime/{budget,ledger}.ts` | per-principal token / cost caps + per-invocation recording (multi-tenant cost control). |
| **Queue** | `packages/runtime/src/queue.ts` | `QueueProvider` over Postgres / Pub-Sub / in-memory; Zod job schemas + idempotency keys. |
| **Model client** | `packages/runtime/src/model.ts` | provider-neutral chat / embed / stream / chatJson + usage tracking + prompt-cache key. |
| **Audit / sandbox / SSRF** | `api/src/services/audit.ts`, `lib/{sandbox,url-safety}.ts`, `tool-util.ts` | structured audit; path + URL safety; tool-input secret redaction. |
| **Realtime** | `packages/runtime/src/realtime.ts` | LISTEN/NOTIFY — **ADAPT** behind an event-emitter interface (Postgres / Redis / in-mem). |

## Patterns from Hermes (third-party MIT — ideas, NOT code)

- **FailoverReason taxonomy** (`agent/error_classifier.py`) — a structured error enum with recovery hints (rotate-creds / compress / backoff / fallback-model) instead of string-matching. Harden our error classification with it.
- **Structured context compression** (`agent/context_compressor.py`) — when context fills, summarise the *middle* with a template (Resolved / Pending / Active Task / **Remaining Work**), protect head + tail, budget the summary proportionally, mark it as background. Beats naive truncation.
- **Idle curator** (`agent/curator.py`) — a forked background agent that on inactivity archives stale skills, consolidates duplicates, promotes useful ones; **never deletes**. (Wired into [self-improving.md](self-improving.md).)
- **Isolated sub-agent delegation** (`tools/delegate_tool.py`) — children get fresh context (no parent-history leak), own task_id, a **restricted toolset** (no recursive delegate, no memory writes), and return only a summary; share the parent's iteration budget.
- **MCP background event loop** (`tools/mcp_tool.py`) — daemon event loop keeps MCP connections warm; exponential-backoff reconnect; per-server timeouts; **sampling** (servers can request a completion).
- **Iteration budget + silent fallback model** (`agent/agent_init.py`) — one budget per turn, shared with sub-agents; on primary-model failure, fail over silently, restore primary next turn.
- **Provider adapters** (`agent/*_adapter.py`) — one adapter per model provider normalising quirks; keeps the loop clean and testable.
- **Callback-driven loop** — ~10 optional hooks (tool start/end, thinking, stream delta, interim) so UI / telemetry attach without coupling the core.
- **Credential pool + env filtering** — central cred pool with rotation; sanitise env before spawning tool subprocesses (no secret leak).
- **Tool-call repair** — repair malformed tool-call JSON / strip surrogate chars / drop unsupported parts and retry, instead of dead-ending.

## Design fresh (neither has it the way we need)

- **MemoryStore-backed memory** — Nessie uses Postgres + pgvector directly; we keep the contract portable, store locally now, and swap to the **remember.ninja** API adapter later ([memory.md](memory.md)).
- **Shared-SSO principal binding** — **Unlike Other Authenticator**; products don't bring their own identity ([identity-and-data-separation.md](identity-and-data-separation.md)).
- **The classification wall as a first-class gate** — PUBLIC / LICENSED / TENANT / RESTRICTED + one-way membrane + taint (harden Nessie's visibility / sensitivity tiers to the MNPI-grade wall).

## Skip (product shape, not SDK)

REST channel / thread / workflow routes, the Admin UI, Slack / Discord connectors, the channel / mention model, product schedulers. deep.agent's interaction surface is `agent.run()` / MCP — it is a **library**, not a chat platform.

## Stack

TypeScript · Node ≥22 · ESM · pnpm · `@modelcontextprotocol/sdk` · local memory now / **remember.ninja** later · the shared SSO. Convergent with Nessie's stack (minus the chat product).
