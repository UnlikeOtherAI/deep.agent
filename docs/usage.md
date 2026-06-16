# deep.agent — Usage (import & integrate)

How a product imports and uses deep.agent. The boundary is the **config object**: the product supplies its domain; deep.agent owns the rest.

## Install

```
pnpm add @deep/agent          # private registry / workspace dependency
```

## Create an agent

```ts
import { createUserAgent } from '@deep/agent'

const agent = createUserAgent({
  product: 'deepsignal',                             // memory namespace + scope
  model:   myModelClient,                            // a ModelClient the product supplies (provider-neutral)
  principal,                                        // the one user this agent works for
  tools:   [fundingMonitor, commodityMonitor, regulationMonitor],
  gate:    { defaultClassification: 'TENANT' },
})
```

By default, `createUserAgent` stores local memory at `.deep-agent/{product}/{user}/memory.json`; pass `localMemory.path` to override it.

For lower-level SSO-token flows, use `createAgent` directly:

```ts
import { createAgent, LocalMemoryStore } from '@deep/agent'
import { UoaIdentityProvider } from '@deep/identity'

const agent = createAgent({
  product:  'deepsignal',                             // memory namespace + scope
  model:    myModelClient,                            // a ModelClient the product supplies (provider-neutral)
  memory:   new LocalMemoryStore({ path: '.deep-agent/deepsignal-memory.json' }),
  identity: new UoaIdentityProvider({ issuer: 'https://authentication.unlikeotherai.com' }),
  tools:    [ fundingMonitor, commodityMonitor, regulationMonitor ],  // the product's domain
  gate:     { defaultClassification: 'TENANT' },      // optional data-wall hook (redaction/audit: TODO)
  memoryScope: 'user',                                // default; team/org must be explicit
})
```

## Run

```ts
const result = await agent.run({
  objective,        // what this principal is trying to do
  input,            // the trigger: a signal, a message, a task
})
// → { finalText, toolCalls, memoryWrites, recalled, iterations, exhaustedBudget, totalTokensUsed }
```

`createUserAgent` pins the principal, so callers cannot accidentally run the same agent as another user. With `createAgent`, pass either `principal` or `token`.

## Tools & zod

Define each tool with **`defineTool`** and import **`z` from `@deep/agent`** (not from your own `zod`):

```ts
import { createAgent, defineTool, z } from '@deep/agent'

const addFunds = defineTool({
  name: 'add_funds',
  description: 'Add two amounts.',
  effect: 'read',
  input: z.object({ a: z.number(), b: z.number() }),
  run: (args) => String(args.a + args.b),   // args.a / args.b are typed `number`
})

const greet = defineTool({
  name: 'greet',
  description: 'Greet a person.',
  input: z.object({ name: z.string() }),
  run: (args) => `Hello, ${args.name}.`,     // args.name is typed `string`
})

createAgent({ /* … */, tools: [addFunds, greet] })   // type-checks under strict, no cast
```

- **`defineTool` keeps `args` strongly typed** to that tool's schema inside `run`, yet returns the erased
  `ToolDefinition` element type — so tools with **different** `z.object({…})` schemas drop into one
  `tools: [...]` array with no cast (the old `ToolDefinition<ZodObject<…>>` was not assignable to
  `ToolDefinition[]` under `strict`/`strictFunctionTypes`). Validation is the tool's own Zod `safeParse` at
  dispatch, before `run` is called.
- **Import `z` from `@deep/agent`** (re-exported from the SDK's own `zod`). Building schemas with a *second*
  zod install yields the "two zod brands" failure (`instanceof` checks miss). The SDK pins one exact `zod`
  across all packages and enforces it via a pnpm `overrides`, so a consumer that imports `z` from the SDK
  shares the brand — no `link:`-pinning needed.

## Govern an action that commits the principal

```ts
const proposal = await agent.propose({ principal, action })  // summary + drill-down
await agent.approve({ proposalId, approver })                // green-light → act → audited
```

## What each product supplies vs gets

- **Supplies:** `product` id, user principal or SSO config, local memory path or another `MemoryStore`, a `gate` policy, its `tools` (domain), optional `objectives`.
- **Gets:** the self-improving loop, per-principal memory, principal resolution + tenancy, gate + classification enforcement, tool orchestration + governance, the MCP surface.

## Integration status — proven against Nessie

The **first integration is proven**: **Nessie** consumes `@deep/agent` via a thin **ModelClient adapter** (Nessie's `InferenceService.run` → `@deep/agent`'s `ModelClient`), with `@deep/memory`'s `InMemoryStore` and `@deep/identity`'s `StaticIdentityProvider`. `tsc` build + `node --test` pass; **Nessie's `main` was never touched** (the work lives on the `deep-agent-integration` branch + a `@nessie/deep-agent-bridge` package; see `nessie/docs/deep-agent-integration.md`). The adapter pattern — *wrap your existing model layer as a `ModelClient`* — is how every consumer plugs in. Toward full loop replacement: live inference + usage ledger, `InMemoryStore` → `LocalMemoryStore` now, `RememberNinjaStore` later, `StaticIdentityProvider` → the SSO-backed provider, and the gate / propose→approve wiring.

## Consumers

- **DeepSignal** (deepsignal.live) — objective-first decision intelligence; tools = its data sub-agents; surfaces = the app + web. Integration: `deepsignal.live/docs/deep-agent.md`.
- **DeepFinance** (deepfinance.live) — a **configuration** of DeepSignal (finance tools / corpus / brand).
- **Doggen** (buildme.live) — its own domain over the same agent / memory / SSO / gate.
- **DeepWater** (deepwater.live) — *also* the research **engine** behind the family; its **configuration / onboarding chat** uses deep.agent to remember each user's preferences + what they're working on.
- **Nessie** (agentic Slack) — the **origin** of this core; re-implements its agent on deep.agent (dogfooding the extraction).
