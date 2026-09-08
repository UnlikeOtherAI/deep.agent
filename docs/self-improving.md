# deep.agent — Self-Improving Agents

The target is an agent that gets measurably better with use — **per principal,
per product** — from **outcomes**, not more prompting. The two outcome-driven
loops below are adopted from [nessie](https://github.com/UnlikeOtherAI/nessie)
and use server-side memory ([memory.md](memory.md)); their product persistence
and automatic application are not yet shipped by this package.

## Current implementation status

The full experience and skills loops below are the target architecture, not a
claim that this package persists or automatically applies them today. The
shipped `@deep/agent` learning seam is deliberately small: `distilLearning`,
`verifyLearning` and `selectLearningContext` accept caller-authorized evidence
and documents, use a metered injected inference callback, and return a typed
proposal or verification. They do not read or write a store, schedule work,
resolve entitlement, compute disclosure, grant a capability, or apply a
document revision. The product owns those operations and its durable outcome
records.

In particular, a producer's output cannot certify itself. A proposal cannot
assert an outcome status; it can cite only caller-derived independently observed
outcome evidence, and a separate verifier pass judges the support and stated
uncertainty. The bounded selector includes complete records only and reports
omitted IDs rather than truncating source qualifications. This is a reusable
foundation for a product's learning loop, not a second memory authority or a
remember.ninja integration.

The default bound uses the core's approximate message token estimator plus a
small framing reserve. A product with provider-aware accounting can inject its
own counter for the complete inference messages. Neither returned selection nor
its source IDs is an authorization token: the product reloads and rechecks
access, deletion and version state before it persists or applies a proposal.

> Memory without reasoning + outcomes is a **lookup table, not experience**. remember.ninja stores *why* (provenance); nessie's model adds **structure + outcome tracking**, closing the loop: record *why* the agent did something, track *whether it worked*, and let that re-rank what it recalls and trusts next time. **This is the mechanism behind the moat.**

## Loop 1 — Experience (reasoning + outcomes)

- **Capture *why*, not just *what*:** alongside each decision, store structured reasoning — alternatives, criteria, constraints, **confidence**, actor. Multi-actor chains (user proposes → agent evaluates → approver confirms) are first-class.
- **Outcome tracking:** each record carries `SUCCESSFUL / PARTIALLY / FAILED / SUPERSEDED` — the differentiator neither raw memory nor a lookup store has.
- **Outcomes re-rank recall:** successful reasoning outranks pending/failed (outcome score feeds hybrid memory fusion).
- **Decision-quality scoring:** `quality = SUCCESSFUL / (SUCCESSFUL + PARTIALLY + FAILED)` per actor → the agent learns *whose* reasoning to weight.
- **Confidence calibration:** detect + correct miscalibration (claims 90%, succeeds 60%).
- **Pattern extraction:** repeated successful structures → higher-order `PATTERN` records.
- **Supersession chains:** `SUPERSEDES / DERIVED_FROM / CONTRADICTS / SUPPORTS`; when a constraint changes, decisions made under the old one flag for review.

## Loop 2 — Skills (acquire / promote / evaluate / share / curate)

- **Skills = reusable capabilities** the agent acquires, uses, shares, discovers.
- **Promotion from procedural memory:** a procedure repeated **successfully** (high outcome score) is promoted into a reusable skill — literal self-improvement.
- **Evaluation:** automatic eval + a health view; strengthen what works, retire what doesn't.
- **Idle curator** (pattern from Hermes): a background curator runs on inactivity — auto-archives stale skills, consolidates duplicates, promotes useful ones. **Never deletes** (reversible); only touches agent-created skills.
- **Safety:** skills are a security surface — **verification / scan + sandboxing + tool restrictions** before a skill is usable. Non-negotiable for a system that touches private context.
- **Closed artifacts (`promoteSkill` in `@deep/agent`):** a promoted skill is an **immutable, closed artifact** — it may **never fetch instruction content from an external URL at runtime**. Every external reference in the source is fetched and snapshotted **at promotion**, scanned, **content-addressed** (SHA-256) and embedded; the artifact's manifest binds the hashes of the source and every snapshot (tamper-evident — any drift fails closed at load). A changed upstream requires explicit **re-promotion and re-scan**; the runtime seam (`resolveSkillSnapshot`) has **no fetcher at all** and resolves bytes only by content address — unresolved, missing, or hash-mismatched snapshots are hard errors, never a fetch (the time-of-check/time-of-use skill-poisoning pattern). The artifact carries a **classification** label, so a skill promoted from gated inputs keeps the wall's taint floor.
- **Where the contract is enforced (no registry in the core):** the skill *registry*, scheduler and promotion pipeline live in the **product** (skills are promoted from the product's procedural memory and stored in its persistence) — the core deliberately ships no parallel registry, only the seams and the guard. Products MUST: **(a)** promote authored source only via `promoteSkill({ source, classification, fetcher, scanner })`, persisting the artifact and its snapshots into their `SkillSnapshotStore`; **(b)** load a stored artifact only via `loadSkillArtifact(artifact, store)` — manifest verification **plus** resolution of every snapshot by content address (no fetcher; missing/mismatch is a hard error); **(c)** hand instructions to the agent only as `materializeSkillInstructions(artifact)` output, passed through `createAgent({ systemPrompt })`. Step (c) is **enforced inside the package**, not advisory: `createAgent` assembles its prompt exclusively through `assemble` (the single prompt-assembly home), which applies `assertClosedInstructions` to every trusted instruction part (`systemPrompt`, `objective`) — raw skill source still carrying an external reference throws `SkillRuntimeFetchError` and never reaches the model. No runtime code path in `@deep/agent` can fetch instruction content; the only remaining runtime network surface is product-supplied **tools**, which are the product's governed domain (docs/tools.md).

## Evals — what "better" means

The loop needs a scorecard, or "self-improving" optimises the wrong thing. For an agent that touches private context, **weight non-functional properties at least as heavily as task completion** — auditability, source traceability, correct gate behaviour, governance hygiene. A result that is "done" but not auditable is a failure. Track per task class:

- **Completion vs acceptance** — finishing work the user *rejects* is negative progress; a falling acceptance rate **auto-tightens autonomy** (more checkpoints).
- **Decision quality** — `SUCCESSFUL / (SUCCESSFUL + PARTIALLY + FAILED)` per actor/source (above), feeding recall weight.
- **Calibration** — flag actors/sources that claim high confidence and deliver low outcomes.
- **Drift** — long-horizon runs are periodically re-scored against their original objective by a *separate* evaluator; silent drift toward easier sub-goals is the main long-run failure.

**Corrections are the promotion signal.** A *repeated* correction of the same kind on the same output class is the concrete trigger that proposes a new skill (Loop 2) — surfaced for approval, never auto-applied.

## Target product wiring

- On the **server-side per-principal memory** (remember.ninja) — experience + skills are part of that memory, namespaced per product, and (for inputs from the user's world) fed **only** through the gate ([identity-and-data-separation.md](identity-and-data-separation.md)).
- **Outcome-driven, not engagement-driven** — the make-or-break requirement: weight on whether it *mattered / was acted on*, not what was clicked.
- **Per-principal + per-product**, with explicit scoping for any cross-tenant `PATTERN` / skill sharing (the privacy boundary).
- **Compounds the moat:** more reasoning + outcomes + more promoted skills → an agent that is **made of time** and **private** — the two hardest things to replicate.

## Open questions

- Reasoning / outcome **schema** in remember.ninja (structured vs free-text); how outcomes are captured (explicit + implicit + realised impact).
- Cross-product / cross-user **pattern & skill sharing** vs strict per-tenant isolation.
- Skill **security / sandboxing** model; promotion **thresholds**; the **eval harness**.
