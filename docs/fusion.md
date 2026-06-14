# deep.agent — Model Fusion

> **Source:** the OpenRouter **Fusion API** concept, from the video `https://youtu.be/5g4QUlypsdQ` (transcript pulled with the `yt` CLI). This doc turns that idea into a **deep.agent capability** — how `fuse()` works, when to use it, and where it must *not* be used.

## The idea

Don't trust one model. **Fan a prompt out to a *panel* of models in parallel** (each with web search / tools), have a **judge** read every response and extract the *structure* of their (dis)agreement, then have a **final judge** synthesise one answer. The fused answer beats any single panellist — diverse models, trained on different data, catch **each other's blind spots**. The win isn't averaging; it's **structured disagreement**.

## The mechanism (what to copy)

1. **Fan-out** — the prompt goes to N models in parallel, each with tools / web search enabled.
2. **Judge pass** — one judge model reads all responses and extracts:
   - **consensus** — where they agree;
   - **contradictions** — where they disagree (the most informative part);
   - **partial coverage** — points some raised, others skipped;
   - **unique insights** — a point only one model made;
   - **blind spots** — what *all* of them missed.
3. **Final synthesis** — a strong final judge (OpenRouter uses **Claude Opus 4.8**) writes the answer from that structured analysis, with a confidence.

**Why blind spots matter most:** you ask a model a question precisely because you don't know the topic — so you can't tell what it left out. *A model only answers as well as your question.* The blind-spot pass answers **what you didn't know to ask** — which is exactly what an objective-first, decision-support agent needs.

## Economics — quality vs budget vs custom

- **Quality panel** — frontier models (e.g. Claude Opus 4.8, GPT-5.5, latest Gemini). Highest quality, highest cost.
- **Budget panel** — cheap, fast models (e.g. Gemini Flash, Kimi K2, DeepSeek). Per the video, a budget panel scored **~64.7%** on a deep-research benchmark vs **~65.3%** for a top frontier model solo — **within ~1%, at roughly half the cost.**
- **Custom / dual fusion** — pick any panel; even **two instances of the same model** (e.g. two Opus) fuse well (sampling diversity). You can even fuse fusions.
- Cost = sum of panellists + the judge, with a transparent per-model breakdown (a budget-panel query in the demo was ~$0.63).

*(Benchmark figures are OpenRouter's claims from the video, not independently verified — treat as directional.)*

## The hard limitation — NOT for long-horizon work

Fusion is a **single-shot quality amplifier.** OpenRouter benchmarked it on **deep research only**, *not* long-horizon agentic tasks (hours of continuous coding / browsing / multi-step autonomous work), where frontier models with sustained context still win. **So fusion is for the *answer / decision / synthesis* turn — never the agent loop.** Using it inside a long-horizon loop multiplies cost and latency for no gain.

## How deep.agent uses it

deep.agent gets a **`fuse()` capability** — a structured fan-out + judge — invoked **selectively** for high-stakes, single-shot reasoning, not every step.

**Fuse when the extra 5–10% changes the outcome:**
- a **material decision** — the `propose → approve → act` proposal ([tools.md](tools.md));
- a **deliverable draft** — a funding application, IC memo, board memo;
- a **judgment / verification** — *is this finding real?* (the adversarial-verify pattern);
- a **research synthesis** — the "what actually matters" answer.

**Do NOT fuse:** routine tool calls, the long-horizon loop, cheap / low-stakes turns → use a single model.

**Wiring (reuses what's already in the extracted base):**
1. **Fan-out** over the provider-neutral **ModelClient** (`@deep/agent`, from the Nessie base — `extracted/packages/runtime`): call the configured panellists in parallel, each able to use the agent's tools.
2. **Judge pass** — a **structured-output (Zod)** judge returns `{ consensus[], contradictions[], partialCoverage[], uniqueInsights[], blindSpots[] }`.
3. **Synthesis** — a final judge composes the answer + a confidence.
4. **Feed the loops** — persist the consensus / contradictions / **blind spots** into the **experience memory** ([self-improving.md](self-improving.md)) — they *are* the alternatives / criteria / what-was-missed the loop wants — and attach them to the proposal's **drill-down** so an approver sees *why* and *where the models disagreed*. Record per-panellist cost via the **budget + ledger** modules already in `extracted/`.

**Surface:**
```ts
const r = await agent.fuse(input, {
  tier:  'budget' | 'quality' | 'custom',
  panel: ['gemini-flash', 'kimi', 'deepseek'],   // or custom / dual (e.g. two Opus)
  judge: 'claude-opus-4-8',
  tools: true,                                    // panellists may search / act
});
// → { answer, confidence, consensus, contradictions, uniqueInsights, blindSpots, costBreakdown }
```

**Build options:**
- **Fastest** — call **OpenRouter's Fusion API** directly (it's a model id on OpenRouter): zero infra, fusion immediately. Good for validating value.
- **Native (preferred long-term)** — implement `fuse()` in `@deep/agent` over our own ModelClient + judge prompts, so we are **provider-neutral** (any panel, our schema, our cost ledger), can **route panels per product / budget**, and keep blind-spots flowing into our memory loop. Start on OpenRouter, migrate native for control.

**Cost control:** default to the **budget panel**; **escalate to quality only for the most material decisions** — tie the tier to the action's stakes (e.g. anything that needs approval fuses on `quality`). Everything else stays single-model.

## Open questions

- Default panels per tier (which models) and **how the tier is chosen** — by action stakes, or a per-product policy.
- The judge **prompt + schema** (consensus / contradiction / partial / unique / blind-spot).
- **OpenRouter Fusion API vs native `fuse()`** — which first, and the migration trigger.
- **Latency budget** — fan-out is parallel but bounded by the slowest panellist + the judge; fuse only where the quality is worth the wait.
