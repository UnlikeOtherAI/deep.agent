# deep.agent

A **reusable, self-improving agent with server-side memory and shared-SSO data separation** — the agentic core UnlikeOtherAI products import instead of rebuilding. One agent runtime, one memory model, one trust/data-separation model, all on the **same SSO**, [Unlike Other Authenticator](https://authentication.unlikeotherai.com).

### Who actually imports it

Kept honest deliberately — an aspirational adoption list makes other teams assume a shared core exists where it does not.

| Product | Status | How |
|---|---|---|
| **DeepTest** (deeptest.live) | **Consumer** | Vendored: full copy at `vendor/deep.agent/`, wired into its pnpm workspace, consumed as `@deep/agent: workspace:*` |
| **DeepSignal** (deepsignal.live) | **Consumer** | Filesystem link: `"@deep/agent": "link:../../../deep.agent/packages/agent"` — requires this repo as a sibling checkout |
| **Nessie** | **Pinned standalone helpers** | Uses bounded context and learning helpers while retaining its own worker, runner, authorization, Ledger and persistence. The permanent-learning integration is being verified in its integration workstream; this is not a runner replacement or a deployment claim. `selectWithinBudget` and the learning-eval engine are planned for its memory budget and learning harness, not adopted until its pin moves past them |
| **Doggen** (buildme.live), **DeepWater**, **DeepFinance** | **Intended, not yet adopted** | No `@deep/*` references today |

**Distribution:** the `@deep/*` packages are `private: true` at version `0.0.0` — there is no registry install. Three mechanisms:

| Mechanism | How a consumer declares it | When |
|---|---|---|
| **GitHub dependency** — the default | `pnpm add "git+ssh://git@github.com/UnlikeOtherAI/deep.agent.git#<sha>&path:packages/agent"` | anything with its own CI or release build: pinned to one commit, no sibling checkout, nothing to re-sync |
| **Vendoring** | frozen copy at `vendor/deep.agent/`, wired into the consumer's pnpm workspace | air-gapped builds, or a consumer that must patch the core |
| **Filesystem link** | `"@deep/agent": "link:../../deep.agent/packages/agent"` | hacking on both repos at once; breaks anywhere the sibling checkout is absent |

The GitHub dependency needs nothing else: pnpm clones the repo and `prepare` builds the package. The committed shipping manifests pin `@deep/memory` and `@deep/identity` to pushed immutable revisions, so they install alongside it without rewriting manifests during packaging (and `@deep/agent` re-exports both). Requires read access to this private repo and Node ≥ 22. → [docs/usage.md](docs/usage.md#install)

Remember service consumers install `@remember-ninja/learning` explicitly. Its
client is no longer re-exported here, so context and local-memory consumers need
no access to the Remember repository. → [migration](docs/memory.md)

**Giving a consumer's CI that read access** — a fine-grained token or a deploy key, held as a repository secret and never written into a workflow file or any tracked file → [docs/ci-access.md](docs/ci-access.md)

> **Why it exists.** The self-improving agent + private memory + the public-vs-private data wall are the *same* hard things in every product; only the **domain** (tools, data, surfaces) differs. Build the agent **once**, import it everywhere; each product adds only its domain. *(History: the core was lifted from Nessie, then briefly folded into DeepSignal, then re-extracted the moment a second consumer appeared. That was always the rule.)*

## What you get

- **Bounded learning helpers** — typed, evidence-grounded proposal and independent-verification seams for a product-owned learning loop. The full experience and skills loops remain the documented target architecture. → [docs/self-improving.md](docs/self-improving.md)
- **Budget selection and learning evaluation** — `selectWithinBudget` keeps whole records inside a token budget and reports what it omitted; the learning-eval engine runs deterministic fixture worlds and a sealed verifier whose unknown or unevidenced checks are UNSUPPORTED, never PASS. → [docs/usage.md](docs/usage.md#evaluate-learning-against-fixture-worlds)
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
