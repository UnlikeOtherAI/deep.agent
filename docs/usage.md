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

## Compact retained context

`compactContext` is a pure transcript-to-transcript library seam for a product's
durable run executor. It preserves complete assistant/tool-result groups, asks
the supplied utility-model callback for a dense rolling work-state note, and
returns either rebuilt messages or an explicit skip reason. Tool-result previews
are bounded, while every discovered HTTP(S) source URL is retained verbatim in
encounter order, including URLs beyond the preview limit. The rebuilt note is
fenced as untrusted data.

The caller owns disclosure lineage, checkpoint persistence, retries and logging:
the library neither receives nor writes product identity, privacy, or run state.
`runContextCompaction` remains available for callers that need the original
`ProviderMessage[] | null` callback shape.

Nessie has not adopted `@deep/agent` as its runner. A future Nessie adapter may
use this standalone compaction helper while retaining Nessie's existing Ledger,
run lifecycle, disclosure and checkpoint ownership; that narrow reuse is not a
migration of its worker or memory system.

## Bounded learning proposals

`distilLearning` and `verifyLearning` are standalone helpers for a product that
already has authorized source bytes and a metered model adapter. The product
passes typed evidence and existing document versions, then persists or applies
the returned proposal through its own conditional-write and approval paths.
The helpers never receive storage, queue, network, ACL or approval capability.

`LearningProposal` can record `no-change`, propose new Markdown, or revise an
included document at its exact base version. Its document roles are
`knowledge`, `template`, `example`, `procedure` and `experience`; core identity
and working-rule documents are intentionally outside the automatic role union.
Evidence references are validated against the whole records selected into the
bounded model context. A proposal can reference caller-derived independently
observed outcomes, but cannot assert a success status itself; a separate
`verifyLearning` pass decides whether support is sufficient.

The default budget uses the package's approximate message estimator and framing
reserve. Pass `countTokens` when the model adapter can count the complete
messages more exactly. The returned `LearningContextSelection` is audit data,
not a capability or authorization grant; reload and reauthorize every source,
document and base version immediately before persistence.

Nessie is not yet a consumer of these helpers. Its planned adapter remains
responsible for entitlement, disclosure basis, Ledger attribution, durable
queueing, source resolution, document persistence and review UI. No
remember.ninja credential, dual write, or `createAgent` migration is involved.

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
- **Gets:** bounded learning helpers, per-principal memory, principal resolution + tenancy, gate + classification enforcement, tool orchestration + governance, the MCP surface. A product owns persistence and automatic application of the documented learning loop.

## Integration status — Nessie is NOT yet a consumer

An earlier version of this section claimed the Nessie integration was "proven",
citing a `deep-agent-integration` branch, a `@nessie/deep-agent-bridge` package, and
`nessie/docs/deep-agent-integration.md`. **None of those three exist** — verified
against the Nessie checkout on 2026-08-06 by two independent reviewers. Nessie has no
`@deep/*` dependency in any manifest and no `@deep/*` import in any tracked source
file. [README.md](../README.md)'s table — *"Ancestor, not a consumer"* — was the
accurate one.

The **adapter pattern** the old text described is still the right shape, and is how
every consumer plugs in: wrap your existing model layer as a `ModelClient`. But it is
a design, not a delivered integration.

**What a real Nessie migration needs**, from the same review:

- A `ModelClient` / tool / callback **adapter**. Nessie's worker is coupled to
  `@nessie/runtime`, `@nessie/schemas`, `@nessie/memory`, `@nessie/db` and Prisma —
  28 of its 31 relevant source files import one of those. The adapter is the project;
  the port is the easy part.
- A production **memory** decision. `RememberNinjaStore` throws
  `RememberNinjaNotWiredError` unless explicitly enabled and its JSON contract is
  still TODO, so the hosted memory this README calls "the lock-in" cannot yet back a
  live product. `InMemoryStore` proves types, not persistence.
- A production **identity** decision — `StaticIdentityProvider` is not a substitute
  for the SSO-backed provider under real tenancy.
- CI read access to this private repo plus a pinned-SHA update policy. A sibling
  `link:` is unsuitable for a live product.

The first safe adoption is a **bounded new execution path behind a feature flag**,
leaving Nessie's ledger, workflow, cancellation, audit and delivery ownership intact.
Replacing `worker/src/run` wholesale is the wrong first move.

## Consumers

[README.md](../README.md) holds the authoritative table; keep the two in step. Summary:

**Actually consuming the core today**

- **DeepTest** (deeptest.live) — vendored: a full copy at `vendor/deep.agent/`, wired
  into its pnpm workspace as `@deep/agent: workspace:*`.
- **DeepSignal** (deepsignal.live) — objective-first decision intelligence; tools = its
  data sub-agents; surfaces = the app + web. Consumed by filesystem `link:`, so it
  requires this repo as a sibling checkout. Integration:
  `deepsignal.live/docs/deep-agent.md`.

**Intended, not yet adopted — no `@deep/*` references today**

- **docgen** (buildme.live) — its own domain over the same agent / memory / SSO / gate.
- **DeepWater** (deepwater.live) — *also* the research **engine** behind the family; its
  configuration / onboarding chat would use deep.agent to remember each user's
  preferences and current work.
- **DeepFinance** (deepfinance.live) — a **configuration** of DeepSignal (finance tools /
  corpus / brand).
- **Nessie** (agentic Slack) — the **origin** of this core, and **not a consumer**. A
  migration is planned (see *Integration status* above), but today Nessie still runs
  its own agent and has no `@deep/*` dependency. Its only live relationship to this
  repo is a `deep-agent-crawl` MCP connector over authenticated SSE — a service, not
  the SDK.
