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

## Compact retained context: prune, then note

`pruneThenNote` is the transcript-to-transcript compaction engine
([context-caching.md → Compaction](context-caching.md#5-compaction-prune-then-note-context-pruningts-context-compactionts-context-managementts)).
A product's classifier judges what stays through a `PruneDecider`; the
utility model writes a note only when that does not free enough, or is not
there; the pinned turn survives every path:

```ts
import { pruneThenNote, trimConversationToFit, checkEach } from '@deep/agent'

const result = await pruneThenNote({
  messages, targetTokens: plan.targetTokens,
  decide: async (items, state) => {                       // null: start at the note
    const checks = await checkEach(decider, { instructions, state, minimum: 0.9,
      items: items.flatMap((i) => [
        { id: `${i.id}:needed`, question: `${i.text}\nDoes the agent still need to know this happened?`, yes: 'yes', no: 'no' },
        { id: `${i.id}:verbatim`, question: `${i.text}\nDoes it need the exact wording?`, yes: 'yes', no: 'no' },
      ]) })
    return items.map((i) => ({ id: i.id, needed: pNo(checks, `${i.id}:needed`), verbatim: pNo(checks, `${i.id}:verbatim`) }))
  },
  state: { goal, agent },
  pin: (m) => m === newestPersonTurn,
  isPerson: (m) => m.role === 'user' && !isCompactionNote(m) && !isPruneMarker(m),
  generateNote: (prompt) => utilityModel(prompt),
})
// result.method: 'pruned' | 'pruned+note' | 'note' | 'failed' — with messages, verdicts, decisions, before/afterTokens
if (result.method === 'failed') {
  const trimmed = trimConversationToFit(messages, plan.targetTokens, { pin })   // null: the pin alone cannot fit
}
```

The rules are structural: a person's turn is never dropped, an item the judge
did not see whole is excerpted at most, a tool group may be truncated (the
call kept, the result's head) or dropped (its turn's text kept), and anything
unsure or unavailable is kept verbatim. Every source URL the pruned or folded
results held is kept verbatim: on the note, and on the omission marker the
prune leaves. The rebuilt note is fenced as untrusted data.

`compactContext` is the note stage alone — the same slicing, prompt, fencing
and `[kept…, note, tail…]` rebuild, with `pin` and `isPerson` as options —
and returns rebuilt messages or an explicit skip reason;
`runContextCompaction` keeps the original `ProviderMessage[] | null` shape.
`runAgenticLoop` uses it through `generateNote`. The caller owns disclosure
lineage, checkpoint persistence, retries and logging: the library neither
receives nor writes product identity, privacy, or run state.

Nessie has not adopted `@deep/agent` as its runner. A future Nessie adapter may
use this standalone compaction helper while retaining Nessie's existing Ledger,
run lifecycle, disclosure and checkpoint ownership; that narrow reuse is not a
migration of its worker or memory system.

## Size the window: three budgets

`buildContextPlan` turns one window into the numbers a run needs, once
([context-caching.md → Window arithmetic](context-caching.md#1-window-arithmetic-three-budgets-context-windowts)):

```ts
import { buildContextPlan, ContextPlanError } from '@deep/agent'

const plan = buildContextPlan({
  model: 'claude-sonnet-4',          // or `windowTokens`, a window the product discovered
  toolSchemaTokens: 10_000,          // S: the schemas this request carries
  accumulationCapTokens: 200_000,    // optional: the most conversation ever kept across runs
})
// plan.totalTokens 170_000 · outputReserveTokens 16_000 · inputTokens 154_000
// plan.availableTokens 144_000 · triggerTokens 108_000 · targetTokens 72_000
// plan.conversationTriggerTokens / conversationTargetTokens: the same pair under the cap
```

The output reserve defaults to `min(16_384, floor(window × 0.08))`; pass
`outputReserveTokens` to set it. Schemas past three quarters of the input
budget throw `ContextPlanError` — the plan never floors over an impossible
request. `runAgenticLoop` builds this plan when none is given and accepts
either a full plan or just the three thresholds (`availableTokens`,
`triggerTokens`, `targetTokens`).

## Lay out the prompt for the cache

`layoutPrompt` takes the product's blocks as segments with a stability class
— `prefix` (the same across runs), `run` (one run's iterations), `turn` (one
call) — and returns the messages, where each segment landed, the cache
breakpoints and the one cache key. `cacheMarkerPlan` renders them for the
request shape a route speaks; the connector applies them
([context-caching.md → Prompt layout](context-caching.md#2-prompt-layout-and-cache-markers-prompt-layoutts)):

```ts
import { layoutPrompt, cacheMarkerPlan, skillInstructionsSection } from '@deep/agent'

const layout = layoutPrompt([
  { id: 'anchor', stability: 'prefix', messages: [{ role: 'system', content: persona }] },
  { id: 'skill', stability: 'prefix', messages: skill ? [{ role: 'system', content: skillInstructionsSection(skill) }] : [] },
  { id: 'conversation', stability: 'prefix', messages: retained },
  { id: 'run', stability: 'run', messages: [{ role: 'system', content: runBlock }] },
  { id: 'turn', stability: 'turn', messages: [{ role: 'user', content: question }] },
])
cacheMarkerPlan(layout, model, toolNames, 'anthropic-messages')   // { shape, breakpoints: [0, 4, 6] } with three retained messages
cacheMarkerPlan(layout, model, toolNames, 'openai-chat')          // { shape, promptCacheKey }
```

A `prefix` segment after a `run` or `turn` one is refused: a stable block
behind a moving one is never cached. The key hashes the model, the sorted
tool names and the anchor, so it holds still across runs and moves exactly
when the prefix does. `assemble` keeps working as it is for a product that
does not lay out its own prompt.

## Decide with a classifier

`ChoiceDecider` is the seam for a product's decision model — one request of
choice questions over a shared state, answered with a probability per option.
The product implements `limits`, `measure` (its exact serializer) and
`decide`; the helper owns the framing, the thresholds' reading, the packing
and one concurrency limit with one deadline:

```ts
import { checkEach, pickOne, rank, excerpt } from '@deep/agent'

const picked = await pickOne(decider, {
  instructions: 'Which skill fits this request?',
  options: skills.map((s) => ({ id: s.id, text: s.summary })),
  none: 'No skill fits',
  state: { request: excerpt(text, 600) },
  minimum: 0.7,
})
// { outcome: 'sure', value: 'skill-id' | null } | { outcome: 'unsure' } | { outcome: 'unavailable', reason }

const checks = await checkEach(decider, {
  instructions: 'The agent will go on with this conversation.',
  items: rows.map((r) => ({ id: r.id, question: r.text, yes: 'still needed', no: 'finished business' })),
  state, minimum: 0.9, concurrency: 6, deadlineMs: 4_000,
})
// checks.items[i]: { verdict: 'yes' | 'no', probability, other } | { verdict: 'unsure', … } | { verdict: 'unavailable', reason }

const order = await rank(decider, { query: 'Which app group?', candidates, none: 'None of these', batchSize: 20 })
// order.ranked: [{ id, score }] best first, empty when nothing beat `none`
```

The halves (`pickQuestion` / `readPick`, `checkQuestions` / `readChecks`) let a
caller fold the same questions into a request it already owns. Every
helper-side failure is an outcome; a `decide` that throws propagates, so a
transport can make some errors fatal. Thresholds are the caller's.

## Keep the tool set stable

`seedToolSet` fixes a run's tool set before its first call — restores first
within the full budget, every other request within the seed budget, in
request order — and `shrinkToolSet` shrinks it at a conversation boundary by
recency. Both are pure functions over ids and a `sizeOf` the product supplies;
see [context-caching.md → The tool set](context-caching.md#4-the-tool-set-tool-setts).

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
