# deep.agent — Usage (import & integrate)

How a product imports and uses deep.agent. The boundary is the **config object**: the product supplies its domain; deep.agent owns the rest.

## Install

The `@deep/*` packages are `private` at version `0.0.0` — there is no registry to install from. Install a **pinned commit of this repo**, pointing at the package's subdirectory:

```
pnpm add "git+ssh://git@github.com/UnlikeOtherAI/deep.agent.git#<sha>&path:packages/agent"
```

That single dependency is normally all you need — `@deep/agent` re-exports everything from `@deep/memory` and `@deep/identity`:

```ts
import { createAgent, defineTool, z, InMemoryStore, StaticIdentityProvider } from '@deep/agent'
```

Requirements: read access to this private repo (`git` must be able to clone it — the shorthand `github:UnlikeOtherAI/deep.agent#<sha>&path:packages/agent` also works where git is configured for it), **pnpm**, and **Node ≥ 22**.

**What pnpm does with that spec.** It clones the whole repo at `<sha>` into a temp dir and packs `packages/agent` from it. Two lifecycle hooks make that tarball usable outside this workspace:

- `prepare` (`scripts/build-package.mjs`) compiles the package — `main`/`exports` point at `dist/`, which is not committed. pnpm runs the workspace's prepares in dependency order, so `@deep/memory` and `@deep/identity` are built first.
- `prepack` (`scripts/pin-workspace-deps.mjs`) rewrites `@deep/agent`'s internal `workspace:*` dependencies into the **same git URL, pinned to the same commit**, pointing at `packages/memory` / `packages/identity`. Outside this monorepo `workspace:*` resolves to nothing, so without this the install fails at resolution. The committed manifests keep `workspace:*` — only the packed artifact differs, which is why the workspace, the `link:` consumer and the vendored copy are unaffected.

**Installing the packages separately.** Only needed if you import `@deep/memory` / `@deep/identity` directly. Use the **identical URL form and commit** for all three — a different form (e.g. `github:` shorthand for one and `git+ssh://` for another) resolves to a *second copy* of the package, and two copies of `@deep/memory` means two `InMemoryStore` classes, the same class-identity trap as two zod installs:

```
pnpm add "git+ssh://git@github.com/UnlikeOtherAI/deep.agent.git#<sha>&path:packages/agent" \
         "git+ssh://git@github.com/UnlikeOtherAI/deep.agent.git#<sha>&path:packages/memory" \
         "git+ssh://git@github.com/UnlikeOtherAI/deep.agent.git#<sha>&path:packages/identity"
```

**Upgrading** is a new `<sha>` in the spec — the pinned internal dependencies move with it, because they are rewritten at pack time from the commit you asked for.

## Create an agent

```ts
import { createAgent } from '@deep/agent'
import { RememberNinjaStore } from '@deep/memory'
import { UoaIdentityProvider } from '@deep/identity'

const agent = createAgent({
  product:  'deepsignal',                             // memory namespace + scope
  model:    myModelClient,                            // a ModelClient the product supplies (provider-neutral)
  memory:   new RememberNinjaStore({ url: process.env.REMEMBER_NINJA_URL, token: process.env.REMEMBER_NINJA_TOKEN }),
  identity: new UoaIdentityProvider({ issuer: 'https://authentication.unlikeotherai.com' }),
  tools:    [ fundingMonitor, commodityMonitor, regulationMonitor ],  // the product's domain
  gate:     { defaultClassification: 'TENANT' },      // optional data-wall hook (redaction/audit: TODO)
})
```

## Run

```ts
const result = await agent.run({
  principal,        // a Principal — or pass `token` to resolve it via the identity provider
  objective,        // what this principal is trying to do
  input,            // the trigger: a signal, a message, a task
})
// → { finalText, toolCalls, memoryWrites, recalled, iterations, exhaustedBudget, totalTokensUsed }
```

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

- **Supplies:** `product` id, `sso` config, `memory` credentials, a `gate` policy, its `tools` (domain), optional `objectives`.
- **Gets:** the self-improving loop, per-principal memory, principal resolution + tenancy, gate + classification enforcement, tool orchestration + governance, the MCP surface.

## Integration status — proven against Nessie

The **first integration is proven**: **Nessie** consumes `@deep/agent` via a thin **ModelClient adapter** (Nessie's `InferenceService.run` → `@deep/agent`'s `ModelClient`), with `@deep/memory`'s `InMemoryStore` and `@deep/identity`'s `StaticIdentityProvider`. `tsc` build + `node --test` pass; **Nessie's `main` was never touched** (the work lives on the `deep-agent-integration` branch + a `@nessie/deep-agent-bridge` package; see `nessie/docs/deep-agent-integration.md`). The adapter pattern — *wrap your existing model layer as a `ModelClient`* — is how every consumer plugs in. Toward full loop replacement: live inference + usage ledger, `InMemoryStore` → `RememberNinjaStore`, `StaticIdentityProvider` → the SSO-backed provider, and the gate / propose→approve wiring.

## Consumers

- **DeepSignal** (deepsignal.live) — objective-first decision intelligence; tools = its data sub-agents; surfaces = the app + web. Integration: `deepsignal.live/docs/deep-agent.md`.
- **DeepFinance** (deepfinance.live) — a **configuration** of DeepSignal (finance tools / corpus / brand).
- **Doggen** (buildme.live) — its own domain over the same agent / memory / SSO / gate.
- **DeepWater** (deepwater.live) — *also* the research **engine** behind the family; its **configuration / onboarding chat** uses deep.agent to remember each user's preferences + what they're working on.
- **Nessie** (agentic Slack) — the **origin** of this core; re-implements its agent on deep.agent (dogfooding the extraction).
