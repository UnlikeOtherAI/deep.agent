# deep.agent — Brief

## Purpose

The **agentic core** every UnlikeOtherAI product imports: a **self-improving agent** with **server-side memory** and the **shared-SSO data-separation** model. Built once; reused across DeepSignal, DeepFinance, Doggen (buildme.live), Nessie and future projects. It is the **generalised extraction of [Nessie](https://github.com/UnlikeOtherAI/nessie)'s production agent core** (plus patterns from the third-party Hermes agent) — see [implementation.md](implementation.md).

> **The harness.** Plainly: deep.agent is the **harness** — the durable scaffold (memory, tools, permissions, evals, governance, the definition of *done*) that turns a **swappable** model into reliable, compounding work. The model is a commodity input the product picks and can change; the harness is the part that is hard to rebuild and that **compounds with use** — which is exactly why it is extracted and shared, not re-implemented per product.

## Problem

Every product needs the *same* hard things — an agent that learns from **outcomes**, a private **memory** that compounds and locks in, and a rigorous **public-vs-private data wall** tied to the shared login. Rebuilding these per product is wasted effort and a security risk (each re-implementation is a new way to leak a user's data).

## Solution

One library, `@deep/agent`, that provides the agent runtime + memory + identity/gate/classification + tool orchestration. A product calls `createAgent(config)`, supplies its **domain** (tools, corpora, objectives, surfaces), and gets everything else for free. See [usage.md](usage.md).

## Reusable (here) vs product (there)

| In **deep.agent** (reusable) | In the **product** |
|------------------------------|--------------------|
| the self-improving agent (experience + skills loops) | the domain objectives & what "good" means |
| server-side memory (remember.ninja), per-principal | which memories matter (config) |
| SSO principals + the redaction gate + the classification wall | product surfaces (app / web), branding |
| tool / sub-agent orchestration + governance (propose → approve → act) | the specific tools / sub-agents + their data |

Litmus: *would every product need this, the same way?* Yes → here. No → the product.

## How it fits the family

**DeepWater** (the research engine) and **remember.ninja** (the memory API) are external services. **deep.agent** is the shared **agentic core**. **DeepSignal** imports it and adds objective-first decision intelligence; **DeepFinance** is a *configuration* of DeepSignal; **Doggen** (buildme.live) imports it for its own domain; **DeepWater** (deepwater.live) — while *also* the research engine — imports it for its **configuration / onboarding chat**, to remember a user's preferences and what they're working on; **Nessie** (agentic Slack, the core's origin) re-implements its agent on it. All authenticate against **one SSO** — [Unlike Other Authenticator](https://authentication.unlikeotherai.com) — so they share the same principals, memory namespacing and data wall ([identity-and-data-separation.md](identity-and-data-separation.md)).

## Read next

Architecture → [architecture.md](architecture.md) · Self-improving → [self-improving.md](self-improving.md) · Memory → [memory.md](memory.md) · Identity & data separation → [identity-and-data-separation.md](identity-and-data-separation.md) · Tools → [tools.md](tools.md) · Usage → [usage.md](usage.md).

## Stack

pnpm · TypeScript (strict) · Node ≥22 · ESM · `@modelcontextprotocol/sdk` (MCP). Memory via the **remember.ninja** API. Mirrors the family stack.

## Current learning boundary

Remember is the canonical learned-document authority. deep.agent supplies storage-free proposal and independent support verification. Products using Remember import its canonical typed SDK directly, so standalone helpers do not require that service or repository access. Human instruction support and execution verification remain separate; products own source authorization, historical identity, approvals, trial execution and rollout.
