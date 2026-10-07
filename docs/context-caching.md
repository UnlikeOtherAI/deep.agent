# deep.agent — Context and caching

Plan, 2026-09-29, against `origin/main` at `1fd3d43`. D1 (sections 1, 3, 4),
D2 (section 2) and D3 (section 5) are built; where the build settled a detail
the plan left open, this file says so in place.

Every product that runs an agent needs the same four things the same way: a
prompt laid out so a provider's cache is hit on nearly every call, one
arithmetic for how much of the window a conversation may take, a compaction
that prunes before it summarises, and a tool set that stays stable between
calls. They belong here, by the brief's litmus (*would every product need
this, the same way?* — [brief.md](brief.md)), beside the compaction helper
and the closed-skill seam that already are. The product keeps its domain:
what a message row is, which model it runs, who may read what, where a
decision model lives, how a run is persisted.

The first consumer is Nessie (its plan: `nessie/docs/plans/2026-09-29-prepared-runs/`);
DeepTest and DeepSignal keep working unchanged, with the two exceptions
stated in [What changes for existing consumers](#what-changes-for-existing-consumers).

## Rules this plan keeps

- **Reusable-first.** Every new function takes ids, items, predicates and
  plain numbers. None takes a product's message row, database client, tenant,
  attribution or decision-model client ([AGENTS.md](../AGENTS.md) → Code
  Rules).
- **Pure where it can be.** The window arithmetic, the layout, the packer,
  the tool-set rules and the pruning engine are transcript-to-transcript or
  value-to-value; the only async seams are the two the product injects — a
  `ChoiceDecider` and a note writer — and neither reaches storage or the
  network from here.
- **Defaults keep other consumers unchanged**, except where one number for
  one thing is the point; those are listed at the end.
- **Packaging is untouched.** `prepare` builds; shipping manifests already pin internal
  dependencies to immutable pushed revisions ([usage.md → Install](usage.md#install));
  new modules are ordinary `src/*.ts` exported from `index.ts`, so a consumer
  bumps one `<sha>` and gets them.
- Code ≤ 500 lines per file, tests in `node:test` beside the source, lint at
  zero warnings.

Admitted assignments and optional model-edited working views use the newer
[context manifest contract](context-manifest.md). Its pure helpers do not replace
the product's tool-set owner, evidence store, provider adapter or access gates.

## 1. Window arithmetic: three budgets (`context-window.ts`)

Today `buildContextPlan({ model, toolSchemaTokens })` returns one budget
(`availableTokens`) with a 25 % floor and 0.8 / 0.6 fractions
(`context-window.ts:53-66`). A product that also reserves room for the
answer subtracts the reserve from the same number and counts it twice. The
plan gains three budgets and a cap:

```ts
export type ContextPlanInput = {
  model?: string | null
  /** A window the product discovered for this model; wins over the table. */
  windowTokens?: number
  toolSchemaTokens: number
  /** Room kept for the answer; default `min(16_384, floor(window × 0.08))`. */
  outputReserveTokens?: number
  /** The most conversation ever accumulated across runs; default none. */
  accumulationCapTokens?: number
}
export type ContextPlan = {
  totalTokens: number          // U = floor(window × 0.85)
  outputReserveTokens: number  // R
  inputTokens: number          // I = U − R
  availableTokens: number      // A = I − S
  triggerTokens: number        // transcript boundary: floor(A × 0.75)
  targetTokens: number         // floor(A × 0.5)
  conversationTriggerTokens: number  // min(trigger, cap)
  conversationTargetTokens: number   // min(target, floor(cap / 2))
}
export class ContextPlanError extends Error {}   // S > 0.75 × I: refuse, never floor
export const CONTEXT_TRIGGER_FRACTION = 0.75
export const CONTEXT_TARGET_FRACTION = 0.5
/** The three numbers a compaction reads; a consumer pinning its own plan supplies exactly these. */
export type ContextThresholds = Pick<ContextPlan, 'availableTokens' | 'triggerTokens' | 'targetTokens'>
export const defaultOutputReserveTokens = (windowTokens: number): number
```

`contextWindowForModel` and the table stay. The 25 % floor goes: a schema
payload that leaves under a quarter of the input budget is a bug the caller
must see, and `runAgenticLoop` lets the error surface as any setup error.
`createCompactionGovernor` reads `triggerTokens` as before. `ContextPlan` is
`ContextThresholds` plus the five new numbers; `runAgenticLoop`'s
`contextPlan` accepts either, so a consumer that pins today's three numbers
keeps compiling. A window, reserve or cap that is not a positive number, or
a reserve at or above the usable window, is a `ContextPlanError` too.

Tests: the worked table (100k, 128k, 200k, 400k, 1M) with `S` = 10,000; the
cap binding only above 200k; the reserve at both ends of its `min`; a
discovered window winning over the table; the error at the boundary.

## 2. Prompt layout and cache markers (`prompt-layout.ts`)

`assemble` builds a system message from parts; it says nothing about which
parts are stable across runs, and a product that wants a provider cache to
hit must place breakpoints itself. The layout makes stability explicit:

```ts
export type SegmentStability = 'prefix' | 'run' | 'turn'
export type PromptSegment = { id: string; stability: SegmentStability; messages: ProviderMessage[] }
export type PromptLayout = {
  messages: ProviderMessage[]
  /** Message indexes at which a cache breakpoint belongs: the anchor, the end of the prefix, the last message. */
  cacheBreakpoints: number[]
  /** sha256 over the model, the sorted tool names and the first prefix message; 40 hex chars. */
  promptCacheKey: (model: string, toolNames: readonly string[]) => string
}
export const layoutPrompt = (segments: readonly PromptSegment[]): PromptLayout
export type RequestShape = 'anthropic-messages' | 'openai-chat' | 'openai-responses' | 'none'
export type CacheMarkerPlan =
  | { shape: 'anthropic-messages'; breakpoints: number[] }
  | { shape: 'openai-chat'; promptCacheKey: string; blockMarkers?: number[] }
  | { shape: 'openai-responses'; promptCacheKey: string }
  | { shape: 'none' }
export const cacheMarkerPlan = (layout: PromptLayout, model: string, toolNames: readonly string[],
  shape: RequestShape, opts?: { blockMarkers?: boolean }): CacheMarkerPlan
export const skillInstructionsSection = (skill: MaterializedSkillInstructions): string
```

Rules: segments are laid out in the order given and stability never goes
back — every `prefix` segment before every `run` one, every `run` before
every `turn`; a `prefix` segment after a `run` or `turn` one is an error,
since a stable segment placed after a moving one can never be cached. The
breakpoints are the last message of the first `prefix` segment, the last
message of the last `prefix` segment and the last message overall,
deduplicated and ascending; a segment with no messages contributes nothing.
`promptCacheKey` is the hash Nessie computes today (`prompt-cache.ts:11-23`
there), moved here so a product has one key; it is also exported standalone
as `promptCacheKey(model, toolNames, anchor)`, and with no prefix message the
anchor hashes empty, so the key still exists and follows the model and the
tools. The layout also returns `segments`, each with its `[start, end)`
message range, so a product can find its own blocks in the laid-out
messages without counting twice. The shapes are the industry's request shapes, not a product's:
`anthropic-messages` marks blocks, the two OpenAI shapes carry a key, and
`blockMarkers` is for a Chat Completions route that honours content-part
`cache_control` (the product knows its routes; the layout does not).
`skillInstructionsSection` renders the same `<skill_instructions>` text
`assemble` renders (`prompt-assembly.ts:330-333`) for a product that
assembles its own prompt, after `verifyMaterializedSkillInstructions`.

`assemble` is unchanged; its `<skill_instructions>` block is now rendered by
`skillInstructionsSection` (the tag is the exported `SKILL_INSTRUCTIONS_TAG`),
so the two cannot drift.

Tests: breakpoint positions for one, two and three prefix segments; the key
stable across runs an hour apart with a moving `run` segment; the key
changing exactly when a tool name or the anchor changes; every shape's plan;
the section text equal to `assemble`'s.

## 3. Decisions: the generic helper (`decisions.ts`)

A classifier that answers choice questions with a probability per option is
a product-neutral capability; which model answers, where it runs and what it
costs are the product's. The helper is the orchestration over such a model:

```ts
export type ChoiceQuestion = { instructions: string; options: Record<string, string> }
export type ChoiceAnswer = { choice: string; probabilities: Record<string, number> }
export type DecisionLimits = { maxOptions: number; maxQuestionBytes: number; maxRequestBytes: number }
export interface ChoiceDecider {
  readonly limits: DecisionLimits
  measure(state: unknown, questions: Record<string, ChoiceQuestion>): { requestBytes: number; questionBytes: Record<string, number> }
  decide(input: { state: unknown; questions: Record<string, ChoiceQuestion>; signal: AbortSignal }): Promise<
    | { outcome: 'answered'; answers: Record<string, ChoiceAnswer> }
    | { outcome: 'unavailable'; reason: 'no_lane' | 'too_large' | 'timeout' | 'error' }>
}
export type DecisionChoice = { questionId: string; choice: string; probability: number; meetsThreshold: boolean }
export type DecisionOutcome<T> =
  | { outcome: 'sure'; value: T; choices: DecisionChoice[] }
  | { outcome: 'unsure'; choices: DecisionChoice[] }
  | { outcome: 'unavailable'; reason: 'no_lane' | 'too_large' | 'timeout' | 'error' }

export const pickOne: (decider, input: { instructions; options: ReadonlyArray<{ id; text }>; none?: string; state; minimum; signal? })
  => Promise<DecisionOutcome<string | null>>
export const checkEach: (decider, input: { instructions; items: ReadonlyArray<{ id; question; yes; no }>; state; minimum;
  concurrency?: number /* 6 */; deadlineMs?: number })
  => Promise<{ items: Array<{ id } & ({ verdict: 'yes' | 'no'; probability; other: number }
              | { verdict: 'unsure'; choice; probability; other: number } | { verdict: 'unavailable'; reason })>;
       choices: DecisionChoice[]; requests: number }>
export const rank: (decider, input: { query; candidates; none; batchSize?: number /* 20 */; state? })
  => Promise<{ ranked: Array<{ id; score }>; choices: DecisionChoice[]; requests: number; outcome: 'ranked' | 'unavailable' }>
// the composable halves
export const pickQuestion, readPick, checkQuestions, readChecks
export const excerpt = (value: string, limit: number): string   // code points, with the `[excerpt]` marker
```

The packer: greedy in item order, sizing every candidate request with
`decider.measure` (the product's exact serializer, never an estimate),
splitting at the request cap, refusing a single item that cannot fit alone
as `too_large`, running requests under one concurrency limit and one
deadline (an `AbortSignal` the helper creates and passes to `decide`). It
never throws on its own account: every helper-side failure — oversize, the
deadline, a missing answer — is an outcome. A `decide` that **throws** is the
transport's deliberate fatal signal (out of credits, say): the helper aborts
the requests in flight and lets it propagate, which is what lets a product
rethrow what must not be swallowed. `rank` reads one choice question per
batch as a distribution and runs a final round of each batch's survivors
above `batchSize`.

Settled by the build:

- The `none` option's id is the exported `PICK_NONE` (`'none'`), reserved:
  `pickQuestion` refuses a caller option with that id, and `readPick` returns
  a sure `none` as `null`. Duplicate option or item ids are a programming
  error and throw `TypeError`.
- `readChecks` reports the other side from the distribution when the
  transport gives both, else `1 − p`.
- `rank` is all-or-nothing: a ranking over a subset is not the ranking asked
  for, so any failed request makes the result `outcome: 'unavailable'` with
  a `reason`. A batch holds at most `limits.maxOptions − 1` candidates, since
  `none` takes one option. `checkEach` and `rank` also take `signal` and
  `concurrency`.
- The packer and the runner are exported (`packDecisionRequests`,
  `runDecisionRequests`) for a caller that folds its own questions into one
  request and still wants the caps and the deadline honoured.

Tests: a fake decider with a byte-counting `measure` — 40 items over a 12 KB
state land in the predicted number of requests, each under both caps; one
failed request marks only its items; concurrency and the deadline honoured
by a counting fake; `rank`'s tournament and an all-`none` batch; multibyte
excerpts cut on code points; `unsure` at exactly `minimum − 0.001`.

## 4. The tool set (`tool-set.ts`)

Two pure functions over ids and sizes:

```ts
export type ToolSetBudget = { bytes: number; tokens: number; maxOperations?: number }
export const seedToolSet = (input: {
  current: ReadonlySet<string>          // a restored set wins; seeding a non-empty set is a no-op
  requests: ReadonlyArray<{ ids: readonly string[]; source: string; restore?: boolean }>
  known: (id: string) => boolean
  sizeOf: (ids: readonly string[]) => { bytes: number; tokens: number }
  fullBudget: ToolSetBudget             // `restore: true` requests fit within this
  seedBudget: ToolSetBudget             // every other request fits within this, after the restores
}) => { ids: string[]; bySource: Record<string, string[]>; pinned: string[];
        dropped: Array<{ id: string; source: string; reason: 'budget' | 'unknown' }> }
export const shrinkToolSet = (input: {
  ids: readonly string[]
  lastCalledAt: ReadonlyMap<string, number>   // epoch ms; absent = never
  since: number                                // the watermark: calls before it do not count
  budget: ToolSetBudget
  sizeOf: (ids: readonly string[]) => { bytes: number; tokens: number }
  never: ReadonlySet<string>                   // ids that are never candidates (a hot set, a gateway)
}) => { kept: string[]; dropped: string[] }
```

`shrinkToolSet` drops every id with no call since the watermark, then, while
the set still exceeds the budget, the least recently called first. Order is
the caller's (`ids` sorted by construction there). `never` ids are kept
whatever their recency. `pinned` is every id the seed admitted, restores
included: a restored id the model releases would cost the next run the same
second miss a preload would, so the pin covers both; the model releases only
what it loaded itself.

Tests: restores within the full budget while seeds are cut at the seed
budget in request order; unknown ids; a no-op on a non-empty set; the
watermark; the least-recent rule; `never` respected.

## 5. Compaction: prune, then note (`context-pruning.ts`, `context-compaction.ts`, `context-management.ts`)

Today's engine is note-only: `compactContext` folds the elder slice into one
generative note (`context-compaction.ts:292-317`). The plan puts a pruning
stage in front of it behind a decision interface, and pins the newest
protected turn through every path:

```ts
export type PruneItem = { id: string; kind: 'person' | 'agent' | 'tool_work'; tokens: number;
  whole: boolean; text: string; reference?: string; messages: ProviderMessage[] }
export type PruneState = Record<string, unknown>
export type PruneVerdict = { id: string; needed: number | null; verbatim: number | null }  // P(no); null = unavailable
export type PruneDecider = (items: readonly PruneItem[], state: PruneState) => Promise<PruneVerdict[]>
export type PruneThresholds = { drop: number; excerpt: number }   // default 0.9 / 0.9
export type PruneDecision = { id: string; keep: 'verbatim' | 'excerpt' | 'truncated' | 'drop' }

export const selectPrunableItems = (messages, opts: { protectNewest: number; pin: (m: ProviderMessage) => boolean;
  isPerson: (m) => boolean; wholeItemBytes: number /* 1,500 */ }): PruneItem[]
export const applyPruneVerdicts = (items, verdicts, thresholds): PruneDecision[]
  // a person item is never `drop`; an item not seen `whole` is never `drop`; a tool item may be `truncated`
export const applyPruneDecisions = (messages, decisions, opts: { excerptChars: 300; truncateHeadChars: 300 }): ProviderMessage[]
export const pruneThenNote = async (input: {
  messages: ProviderMessage[]; targetTokens: number
  decide: PruneDecider | null            // null: start at the note
  state: PruneState
  pin: (m: ProviderMessage) => boolean
  isPerson: (m: ProviderMessage) => boolean
  generateNote: (prompt: string) => Promise<string | null>
  thresholds?: PruneThresholds
}) => Promise<{ method: 'pruned' | 'pruned+note' | 'note' | 'failed'; messages: ProviderMessage[];
  verdicts: PruneVerdict[]; decisions: PruneDecision[]; beforeTokens: number; afterTokens: number }>

export const selectCompactionSlice = (messages, targetTokens, opts?: { pin?: (m) => boolean; keepPersonAsExcerpt?: boolean })
export const trimConversationToFit = (messages, maxTokens, opts?: { toolSchemaTokens?: number; pin?: (m) => boolean })
```

The ladder in `pruneThenNote`: apply the verdicts; at or under target →
`pruned`; otherwise the note over the pruned elder, person items kept as
excerpts beside it, the pinned turn in the tail whatever the budget →
`pruned+note`; a failed note → `failed`, and the caller decides (a run trims,
a background job writes nothing). The previous note is folded forward as
today. `trimConversationToFit` keeps system messages in place instead of
hoisting them, keeps the pinned turn, and returns `null` when the pinned
turn and the system messages alone exceed the budget so the caller can
stop safely rather than drop the request.

Settled by the build:

- **Items are positional.** A `PruneItem.id` is the index of the item's
  first message in the list it was selected from, and `applyPruneDecisions`
  reads the same list; a product that needs its row ids maps them from the
  item's `messages`. `selectPrunableItems` takes `wholeItemBytes` as an
  option (default `PRUNE_WHOLE_ITEM_BYTES`, 1,500); `pruneThenNote` takes
  `protectNewest` (default `PRUNE_PROTECT_NEWEST`, 3) and `wholeItemBytes`.
- **The slice takes `isPerson`, not a boolean.** `selectCompactionSlice`'s
  options are `{ pin?, isPerson?, excerptChars? }`: with `isPerson` a
  person's elder turns stay in place as excerpts; without it they fold as
  before. Every kept-in-place message — system, pinned, a person's excerpt —
  is on the slice as `kept`, in order, and `buildCompactedMessages` rebuilds
  `[kept…, note, tail…]`; `system` stays for readers. A pin older than the
  cut is kept in place before the note; one inside the tail stays there.
  A person's elder turn is also in `elder`, so the note is written with the
  asks it answers. `finishCompaction(slice, note)` appends the sources and
  rebuilds; `compactContext` and `runContextCompaction` accept the same
  options.
- **What the prune leaves.** A dropped tool group keeps its turn's text as a
  plain assistant turn; a dropped text turn goes whole; a truncated result
  ends with `[truncated: N characters omitted]`; an excerpt ends with the
  `[excerpt]` marker. One user-tier omission marker
  (`PRUNE_MARKER_PREFIX`, recognised by `isPruneMarker`, which a product's
  `isPerson` excludes) stands where the first drop or truncation was and
  carries the pruned results' source URLs, at most 40, fenced. A decision to
  drop a group headed by a person's message is refused at application too.
- **Methods say what happened.** `note` is the method whenever the prune
  stage changed nothing — no decider, a decider that threw (its verdicts
  count as none), or every verdict kept verbatim; `pruned+note` only when a
  prune landed first. `failed` hands back the best list so far, pruned when
  a prune landed. The result's `messages` is always a fresh array.
- `trimConversationToFit`'s third parameter is the schema tokens (a number,
  as today) or `{ toolSchemaTokens?, pin? }`; only the form with a `pin`
  can return `null`, so today's callers keep their array.

Tests: groups never split; a person item never dropped whatever the verdict;
an item not seen whole excerpted at most; the pinned turn present after
pruning, after the note, after the trim; the previous note folded; markers
and source lists; `null` from the trim when the pin cannot fit; fixtures in
Czech and German, slang and misspellings, an emoji-only turn, a 30,000-
character tool result with URLs past the preview.

## 6. Skills: no new contract

The closed-skill seam is what a product needs and it exists
(`skill-artifact.ts`, `materialized-skill.ts`; [self-improving.md](self-improving.md)
→ "Where the contract is enforced"). The only addition is
`skillInstructionsSection` (section 2), so a product that lays out its own
prompt renders the same section `assemble` does. Reference files a product
attaches beside a skill are `data` references in the manifest — declared,
never fetched by the loader — served by the product on request.

## Delivery

Three pull requests in this repo, each green on `pnpm lint`, `pnpm build`
and the tests, then one pin bump in Nessie:

1. **D1 — decisions, tool set, window** (sections 3, 4, 1).
2. **D2 — prompt layout and markers** (section 2). Independent of D1.
3. **D3 — the pruning engine** (section 5). After D1 for the decision types.

`index.ts` exports every new name; `docs/usage.md` gains a section per
module when its code lands ("Compact retained context" is rewritten around
`pruneThenNote`); [architecture.md](architecture.md) → "Run lifecycle"
gains one line on the layout and the budgets. The `prepare` / `prepack`
hooks and `pin-workspace-deps.mjs` are untouched; the packed artifact carries
the new modules like any other.

## What changes for existing consumers

- **The compaction fractions move from 0.8 / 0.6 to 0.75 / 0.5** for every
  consumer of `buildContextPlan` and therefore of `runAgenticLoop`'s default
  plan: compaction fires a little earlier and rebuilds a little smaller. One
  boundary has one number; a consumer that wants the old numbers passes its
  own `contextPlan`, which the loop already accepts.
- **The default plan takes the answer's room out first.** `buildContextPlan`
  subtracts the output reserve (8 % of the window, at most 16,384 tokens)
  before the schemas, so on the default 100k window the transcript's budget
  is 77,000 tokens where it was 85,000, and the trigger 57,750 where it was
  68,000. A consumer that reserved nothing before gains the room its answer
  needed all along; one that wants no reserve passes `outputReserveTokens: 0`.
- **`trimConversationToFit` no longer hoists system messages** to the front
  and keeps a pinned turn when asked. A transcript whose system messages are
  already first — every current consumer's — renders identically.
- **The 25 % floor is gone.** A schema payload larger than three quarters of
  the input budget now throws `ContextPlanError` instead of manufacturing
  transcript room; no current consumer is near it.

Everything else is additive: new modules, new optional parameters, the
existing signatures and `assemble` unchanged.

Products with protocol extensions pass their canonical atomic grouping and
input estimator through `CompactionSliceOptions.group` and `.estimate`. This
keeps referenced images attached to their call/result batch during shared
compaction; dropping orphaned extension turns afterwards is not an adapter.
