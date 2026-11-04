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

Git consumers resolve package dependencies before `prepack`. Internal dependencies therefore use immutable Git revisions in committed shipping manifests. `prepare` compiles each package. Root-only `pnpm.overrides` links the current identity and memory workspaces during repository development; it is not a consumer requirement. There is no manifest-rewriting hook.

When memory changes, first push its tested commit, then update the agent manifest to that exact memory revision in a second commit. Identity may remain pinned to its last unchanged revision. Do not assume all three packages use the same SHA. If importing memory directly, use the exact spec in the selected agent manifest to avoid duplicate class identities. Verify with an empty external consumer installing the pushed agent revision, not only a local `pnpm pack`: `node scripts/verify-git-consumer.mjs <full-pushed-sha>`. The fixture uses no overrides and stays under ignored `.artifacts/`. Root builds and agent preparation explicitly build identity and memory first because Git dependency declarations do not imply local workspace build order.

The consumer check runs on Windows, macOS and Linux with the repository's pinned
pnpm version. Each invocation creates a fresh fixture, so retrying the same pushed
revision does not reuse a previous install. It checks the published context-manifest
and managed-view exports as well as the learning exports.

## Create an agent

```ts
import { createAgent } from '@deep/agent'
import { InMemoryStore } from '@deep/memory'
import { UoaIdentityProvider } from '@deep/identity'

const agent = createAgent({
  product:  'deepsignal',                             // memory namespace + scope
  model:    myModelClient,                            // a ModelClient the product supplies (provider-neutral)
  memory:   new InMemoryStore(), // development-only; product supplies its runtime store
  identity: new UoaIdentityProvider({ issuer: 'https://authentication.unlikeotherai.com' }),
  tools:    [ fundingMonitor, commodityMonitor, regulationMonitor ],  // the product's domain
  web:      {}, // basic public-page reading; false disables it, { search } adds the host's search provider
  gate:     { defaultClassification: 'TENANT' },      // optional data-wall hook (redaction/audit: TODO)
})
```

## Run

Every `createAgent` run has the shared `web_gather` tool unless `web: false` is
set. It reads public URLs and follows model-selected source links without a
crawler service. [Web gathering](web-gathering.md) documents search adapters,
evidence readback, limits and integration into host-owned runners.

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
`knowledge`, `template`, `example`, `procedure`, `experience`, `preference` and `constraint`; core identity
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

Nessie's integration workstream uses these helpers through its own metered adapter. It remains
responsible for entitlement, disclosure basis, Ledger attribution, durable
queueing, source resolution, document persistence and review UI. No
remember.ninja credential, dual write, or `createAgent` migration is involved.

## Select whole records within a budget

`selectWithinBudget(items, { budgetTokens, estimate, baseTokens?, minScore?, score? })`
keeps or omits each item whole, in the caller's order; it never truncates. The
result is `{ kept, omitted: [{ item, reason: 'budget' | 'floor' }], tokens }`,
where `tokens` is `baseTokens` plus the kept items' estimates. An item below
`minScore` is omitted as `floor` before it costs anything; one that does not fit
is omitted as `budget` and the scan continues, so a later, smaller item can still
be kept. Ranking is the caller's: sort first. `estimate(item, kept)` sees the
selection so far, so a counter that renders the whole prompt can return the
marginal growth and keep the total exact; `selectLearningContext` selects this
way. Typical use is a per-turn memory section: score-ordered lines, a floor that
lets the selection choose nothing, and the window's token budget.

## Evaluate learning against fixture worlds

The learning-evaluation engine runs a product's agent against deterministic
fixture worlds and judges the result with a sealed verifier. It is product-free:
the product supplies fixtures, their transition rules and the adapter that
drives its own agent. See [self-improving.md → Evaluation engine](self-improving.md#evaluation-engine).

```ts
import { createWorld, evaluateAssertions, learningFixtureSchema, errorResponse, type WorldRules } from '@deep/agent'

const fixture = learningFixtureSchema.parse(privateFixtureJson)   // evaluator-private
const rules: WorldRules = {
  'packet.prepare': ({ packet_id }, { state }) => /* mutate state, return a response */ errorResponse('NOT_FOUND'),
  // one rule per fixture tool
}
const task = fixture.heldout_tasks[0]
const world = createWorld(fixture, task.snapshot, rules, { visibleTools: ['packet.prepare'] })
// expose only names, public descriptions and argument schemas to the agent; route its calls here:
const response = world.call(toolName, args)
const verdicts = evaluateAssertions(fixture.verifier_assertions, {
  [task.task_id]: { ...world.evidence(), answer: parsedAnswer /* plus adapter exports, e.g. memoryStores */ },
})
```

- `createWorld` answers `UNKNOWN_TOOL` for an unexposed tool and `SCHEMA_ERROR`
  for arguments failing the tool's public schema (the rule never runs), discards a
  rule's state changes when it answers `NOT_FOUND`, keeps `context.audit` counters
  regardless, logs every attempted call and keeps every changed state.
- `evaluateAssertions` returns `{ id, type, verdict: 'PASS' | 'FAIL' | 'UNSUPPORTED', detail }`
  per assertion. `per_task_state_equals` reads each named task; every other
  assertion must hold for every task supplied.
- `learningResultRecordSchema` and `learningRunManifestSchema` validate what a
  run writes; a record cannot be `Passed` unless every verdict passed.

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
- **Gets:** bounded learning helpers, whole-record budget selection, the learning-evaluation engine, per-principal memory, principal resolution + tenancy, gate + classification enforcement, tool orchestration + governance, the MCP surface. A product owns persistence and automatic application of the documented learning loop.

## Integration status — bounded Nessie adoption

Nessie imports pinned standalone context and learning helpers. Its permanent
learning integration keeps its own worker, Ledger, original actor attribution,
source disclosure, queue and persistence. Remember remains the canonical learned
Markdown service. This describes integration-workstream code, not deployed service
readiness or verified arbitrary-browser competence.

`RememberLearningClient`, imported directly from `@remember-ninja/learning`, is
separate from the runner's `MemoryStore`. The service SDK is an explicit product
dependency; deep.agent no longer re-exports it (see [migration](memory.md)). Products
supply fresh request-bound UOA delegation and signed source-context headers;
there is no static bearer adapter or guessed `/v1/memories` route. Products also
own live authority and independent outcome checks. Nessie does not adopt
`createAgent` or replace its execution loop.

## Consumers

[README.md](../README.md) holds the authoritative table; keep the two in step. Summary:

**Actually consuming the core today**

- **DeepTest** (deeptest.live) — vendored: a full copy at `vendor/deep.agent/`, wired
  into its pnpm workspace as `@deep/agent: workspace:*`.
- **DeepSignal** (deepsignal.live) — objective-first decision intelligence; tools = its
  data sub-agents; surfaces = the app + web. Consumed by filesystem `link:`, so it
  requires this repo as a sibling checkout. Integration:
  `deepsignal.live/docs/deep-agent.md`.

**Intended, not yet adopted**

- **docgen** (buildme.live) — its own domain over the same agent / memory / SSO / gate.
- **DeepWater** (deepwater.live) — *also* the research **engine** behind the family; its
  configuration / onboarding chat would use deep.agent to remember each user's
  preferences and current work.
- **DeepFinance** (deepfinance.live) — a **configuration** of DeepSignal (finance tools /
  corpus / brand).
- **Nessie** — pinned standalone context and learning helpers, with its own runner
  and product authority. Permanent-learning integration verification is distinct
  from deployment and real-provider effectiveness.
