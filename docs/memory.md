# deep.agent — Memory

Per-principal memory behind the `MemoryStore` contract. For now, products use `LocalMemoryStore`: a local JSON-backed store with the same namespace, principal, classification and provenance rules. The **remember.ninja** API adapter remains the intended hosted backend later, but it is not required for current product builds.

## Namespacing

Memory is keyed `{product}/{user}` by default. A product may explicitly opt into team or organization scope, but `createUserAgent(...)` always binds to one user. So DeepSignal's memory of a user and Doggen's memory of the *same* user are **isolated by default** — a user present in multiple products does not bleed context between them; cross-product sharing is never automatic.

## What it holds (grounded vs personal split)

- **World facts** are **not** stored as memory — they are looked up + **cited** from the product's corpora (so the agent never "remembers" a stale fact).
- **Memory holds the *principal*** — objectives, threads, preferences, past conclusions, decisions, and **outcomes**. This split is the main defence against the way agent memory usually erodes trust.

## Outcome-weighted

The experience loop ([self-improving.md](self-improving.md)) writes outcomes back, so recall **re-ranks by what actually worked** for this principal — not by recency or frequency. Embeddings power semantic recall; salience-based retention + decay keep it curated, not hoarded.

## Gated

Only **redacted, classified** content ever enters memory ([identity-and-data-separation.md](identity-and-data-separation.md)). Connector / email-derived content stays **RESTRICTED and per-user**; it can inform that user's own colleague but never becomes shared or cross-tenant memory.

## Provenance, freshness & agent writes

Memory that accumulates unchecked becomes **authoritative-sounding misinformation** — the failure mode that turns the lock-in into a liability. Two guards:

- **Every item carries provenance + freshness.** Provenance = *observed-from-source / inferred-by-model / confirmed-by-user / imported*; freshness = written-at + last-verified → a **staleness** flag surfaced on recall, so the agent never treats an old inference as a current fact.
- **Agent-written memory is the dangerous class.** An agent storing its own inference as a confirmed fact quietly corrupts future runs. Agent-initiated writes that create or modify a fact are **verified before they are trusted** (high-stakes ones gated like an action), and facts are **superseded, never silently overwritten** (`SUPERSEDES` / `CONTRADICTS`) — history is kept, and a changed constraint flags dependent conclusions for review.

## Contract (sketch)

`read / write / search` by `{namespace, principal}`; every write carries `classification + provenance`; search returns ranked, outcome-weighted hits. `LocalMemoryStore` implements this contract today; `RememberNinjaStore` will use the same contract once the hosted endpoints are wired.
