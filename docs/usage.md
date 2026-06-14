# deep.agent — Usage (import & integrate)

How a product imports and uses deep.agent. The boundary is the **config object**: the product supplies its domain; deep.agent owns the rest.

## Install

```
pnpm add @deep/agent          # private registry / workspace dependency
```

## Create an agent

```ts
import { createAgent } from '@deep/agent'

const agent = createAgent({
  product: 'deepsignal',                              // memory namespace + scope
  sso:    { issuer: 'https://authentication.unlikeotherai.com' },
  memory: { url: process.env.REMEMBER_NINJA_URL, token: process.env.REMEMBER_NINJA_TOKEN },
  gate:   { policy: redactionAndClassificationPolicy }, // the product's data-wall rules
  tools:  [ fundingMonitor, commodityMonitor, regulationMonitor ],  // the product's domain
})
```

## Run

```ts
const result = await agent.run({
  principal: { org, team, user, role },   // resolved from the shared SSO token
  objective,                              // what this principal is trying to do
  input,                                  // the trigger: a signal, a message, a task
})
// → { reasoning, options, actions, deliverables, memoryWrites, audit }
```

## Govern an action that commits the principal

```ts
const proposal = await agent.propose({ principal, action })  // summary + drill-down
await agent.approve({ proposalId, approver })                // green-light → act → audited
```

## What each product supplies vs gets

- **Supplies:** `product` id, `sso` config, `memory` credentials, a `gate` policy, its `tools` (domain), optional `objectives`.
- **Gets:** the self-improving loop, per-principal memory, principal resolution + tenancy, gate + classification enforcement, tool orchestration + governance, the MCP surface.

## Consumers

- **DeepSignal** (deepsignal.live) — objective-first decision intelligence; tools = its data sub-agents; surfaces = the app + web. Integration: `deepsignal.live/docs/deep-agent.md`.
- **DeepFinance** (deepfinance.live) — a **configuration** of DeepSignal (finance tools / corpus / brand).
- **Doggen** (buildme.live) — its own domain over the same agent / memory / SSO / gate.
- **DeepWater** (deepwater.live) — *also* the research **engine** behind the family; its **configuration / onboarding chat** uses deep.agent to remember each user's preferences + what they're working on.
- **Nessie** (agentic Slack) — the **origin** of this core; re-implements its agent on deep.agent (dogfooding the extraction).
