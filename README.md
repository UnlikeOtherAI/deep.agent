# deep.agent

A **reusable, self-improving agent with server-side memory and shared-SSO data separation** — the agentic core UnlikeOtherAI products import instead of rebuilding. One agent runtime, one memory model, one trust/data-separation model, all on the **same SSO**, [Unlike Other Authenticator](https://authentication.unlikeotherai.com).

### Who actually imports it

Kept honest deliberately — an aspirational adoption list makes other teams assume a shared core exists where it does not.

| Product | Status | How |
|---|---|---|
| **DeepTest** (deeptest.live) | **Consumer** | Vendored: full copy at `vendor/deep.agent/`, wired into its pnpm workspace, consumed as `@deep/agent: workspace:*` |
| **DeepSignal** (deepsignal.live) | **Consumer** | Filesystem link: `"@deep/agent": "link:../../../deep.agent/packages/agent"` — requires this repo as a sibling checkout |
| **Nessie** | **Ancestor, not a consumer** | This core was lifted *from* Nessie ([EXTRACTION.md](EXTRACTION.md), copy-only, 2026-06-15). Nessie was deliberately left untouched and still runs its own code — it has no `@deep/*` dependency |
| **Doggen** (buildme.live), **DeepWater**, **DeepFinance** | **Intended, not yet adopted** | No `@deep/*` references today |

**Distribution:** the `@deep/*` packages are `private: true` at version `0.0.0` — there is no registry install. A new consumer chooses **vendoring** (frozen copy in-repo; CI-safe; upgrade by re-copying) or a **filesystem link** (always current; breaks anywhere the sibling checkout is absent). Vendoring is the safer default for anything with its own CI or release builds.

> **Why it exists.** The self-improving agent + private memory + the public-vs-private data wall are the *same* hard things in every product; only the **domain** (tools, data, surfaces) differs. Build the agent **once**, import it everywhere; each product adds only its domain. *(History: the core was lifted from Nessie, then briefly folded into DeepSignal, then re-extracted the moment a second consumer appeared. That was always the rule.)*

## What you get

- **A self-improving agent** — an *experience* loop (structured reasoning + outcome tracking → re-ranked recall, confidence calibration, pattern extraction, supersession) and a *skills* loop (acquire → promote → evaluate → share). → [docs/self-improving.md](docs/self-improving.md)
- **Server-side memory** via the **remember.ninja** API — per-principal, namespaced per product; the lock-in. → [docs/memory.md](docs/memory.md)
- **Identity & data separation** from the shared SSO — principals (org / team / user), the local redaction **gate** + audit, and the **PUBLIC / LICENSED / TENANT / RESTRICTED** classification wall, identical across products. → [docs/identity-and-data-separation.md](docs/identity-and-data-separation.md)
- **Tool orchestration** — one orchestrator + tools / sub-agents (incl. MCP) and the **propose → approve → act** governance primitive. → [docs/tools.md](docs/tools.md)

## Quickstart

```ts
import { createAgent } from '@deep/agent'

const agent = createAgent({ product: 'doggen', sso, memory, tools, gate })
const out = await agent.run({ principal, objective, input })
```

Full integration → [docs/usage.md](docs/usage.md). What / why / how → [docs/brief.md](docs/brief.md).

By **UnlikeOtherAI Ltd**.
