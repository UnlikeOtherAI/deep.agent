# deep.agent — Memory

Server-side, per-principal memory via the **remember.ninja** API (the hosted service — **not** the CLI). This is the **lock-in**: the model of the user / org lives on our servers, namespaced per **product × principal**, fed only through the gate.

## Namespacing

Memory is keyed `{product}/{org|team|user}`. So DeepSignal's memory of a user and Doggen's memory of the *same* user are **isolated by default** — a user present in multiple products does not bleed context between them; cross-product sharing is never automatic.

## What it holds (grounded vs personal split)

- **World facts** are **not** stored as memory — they are looked up + **cited** from the product's corpora (so the agent never "remembers" a stale fact).
- **Memory holds the *principal*** — objectives, threads, preferences, past conclusions, decisions, and **outcomes**. This split is the main defence against the way agent memory usually erodes trust.

## Outcome-weighted

The experience loop ([self-improving.md](self-improving.md)) writes outcomes back, so recall **re-ranks by what actually worked** for this principal — not by recency or frequency. Embeddings power semantic recall; salience-based retention + decay keep it curated, not hoarded.

## Gated

Only **redacted, classified** content ever enters memory ([identity-and-data-separation.md](identity-and-data-separation.md)). Connector / email-derived content stays **RESTRICTED and per-user**; it can inform that user's own colleague but never becomes shared or cross-tenant memory.

## Contract (sketch)

`read / write / search` by `{namespace, principal}`; every write carries `classification + provenance`; search returns ranked, outcome-weighted hits. The exact API is remember.ninja's; deep.agent's `@deep/memory` wraps it with the namespacing + classification rules above.
