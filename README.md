# deep.agent

A **reusable, self-improving agent with per-user memory and shared-SSO data separation** — the agentic core every UnlikeOtherAI product imports instead of rebuilding. One agent runtime, one memory model, one trust/data-separation model, reused across **DeepSignal** (deepsignal.live), **DeepFinance** (deepfinance.live), **Doggen** (buildme.live), **DeepWater** (deepwater.live — its configuration/onboarding chat), **Nessie** (agentic Slack, the core's origin), and future projects — all on the **same SSO**, [Unlike Other Authenticator](https://authentication.unlikeotherai.com).

> **Why it exists.** The self-improving agent + private memory + the public-vs-private data wall are the *same* hard things in every product; only the **domain** (tools, data, surfaces) differs. Build the agent **once**, import it everywhere; each product adds only its domain. *(History: this was briefly folded into DeepSignal; it was re-extracted the moment a second, non-DeepSignal consumer — Doggen — appeared. That was always the rule.)*

## What you get

- **A self-improving agent** — an *experience* loop (structured reasoning + outcome tracking → re-ranked recall, confidence calibration, pattern extraction, supersession) and a *skills* loop (acquire → promote → evaluate → share). → [docs/self-improving.md](docs/self-improving.md)
- **Per-user memory** via a swappable `MemoryStore` — local JSON memory now, remember.ninja later; per-principal, namespaced per product. → [docs/memory.md](docs/memory.md)
- **Identity & data separation** from the shared SSO — principals (org / team / user), the local redaction **gate** + audit, and the **PUBLIC / LICENSED / TENANT / RESTRICTED** classification wall, identical across products. → [docs/identity-and-data-separation.md](docs/identity-and-data-separation.md)
- **Tool orchestration** — one orchestrator + tools / sub-agents (incl. MCP) and the **propose → approve → act** governance primitive. → [docs/tools.md](docs/tools.md)

## Quickstart

```ts
import { createUserAgent } from '@deep/agent'

const agent = createUserAgent({
  product: 'doggen',
  model,
  principal,
  tools,
  gate,
})
const out = await agent.run({ objective, input })
```

By default, the local store writes to `.deep-agent/{product}/{user}/memory.json`.

Full integration → [docs/usage.md](docs/usage.md). What / why / how → [docs/brief.md](docs/brief.md).

By **UnlikeOtherAI Ltd**.
