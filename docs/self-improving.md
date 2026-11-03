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
`verifyLearning` and `selectLearningContext` (built on the generic
`selectWithinBudget`) accept caller-authorized evidence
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
- **Closed artifacts (`promoteSkill` in `@deep/agent`):** a promoted skill is an **immutable, closed artifact** — it may **never fetch instruction content from an external URL at runtime**. Promotion requires a product-injected scanner: it scans the authored Markdown before any fetch and scans every fetched instruction reference. The product supplies an explicit declaration for every URL (`instruction`, `data`, or `citation`); the core never infers a role from natural language. Instruction references, including declared nested ones, are fetched once, content-addressed (SHA-256), scanned, bounded and frozen. Both the reference graph and the materialized instruction output have byte/depth caps, so fanout cannot expand a bounded artifact into an unbounded prompt. Data and citation URLs are bound into the manifest but never fetched or expanded by the artifact loader. Every source or fetched-instruction URL must be declared, so an undeclared nested instruction link fails closed. Changed upstream content requires explicit **re-promotion and re-scan**; `resolveSkillSnapshot` has **no fetcher** and resolves only instruction bytes by their content address. Missing or hash-mismatched bytes are hard errors. The v2 manifest carries the source scan, roles, snapshot hashes and an integrity seal; older artifacts without that evidence are rejected and must be re-promoted. Its seal detects stored-artifact drift; it is not proof that a source was authorized, a scan was trustworthy, or a person approved anything. The artifact classification remains a taint floor, not an ACL grant.
- **Where the contract is enforced (no registry in the core):** the skill *registry*, scheduler and promotion pipeline live in the **product** (skills are promoted from the product's procedural memory and stored in its persistence) — the core deliberately ships no parallel registry, only the seams and the guard. Products MUST: **(a)** authorize the source, source basis, current ACL and version/hash, then call `promoteSkill({ source, classification, references, fetcher, scanner })` through their network-safe fetcher and persist the artifact plus instruction snapshots; **(b)** load a stored artifact only via `loadSkillArtifact(artifact, store)` — manifest verification plus instruction-snapshot resolution by content address, with no fetcher; **(c)** hand instructions to the agent only as `materializeSkillArtifact(artifact, store)` output in `createAgent({ skillInstructions })`. The opaque materialized value is reverified by the single prompt-assembly home. Ordinary `systemPrompt` and `RunInput.objective` text remain outside this promoted-skill seam, so a normal task URL is allowed there. No runtime code path in `@deep/agent` fetches a promoted skill's instruction content; the remaining runtime network surface is product-supplied **tools**, which are the product's governed domain (docs/tools.md). Nessie has not adopted this artifact helper. Its standalone learning adapter retains Nessie's authorization, source basis, approval, version binding and safe-fetch ownership.

## Evals — what "better" means

The loop needs a scorecard, or "self-improving" optimises the wrong thing. For an agent that touches private context, **weight non-functional properties at least as heavily as task completion** — auditability, source traceability, correct gate behaviour, governance hygiene. A result that is "done" but not auditable is a failure. Track per task class:

- **Completion vs acceptance** — finishing work the user *rejects* is negative progress; a falling acceptance rate **auto-tightens autonomy** (more checkpoints).
- **Decision quality** — `SUCCESSFUL / (SUCCESSFUL + PARTIALLY + FAILED)` per actor/source (above), feeding recall weight.
- **Calibration** — flag actors/sources that claim high confidence and deliver low outcomes.
- **Drift** — long-horizon runs are periodically re-scored against their original objective by a *separate* evaluator; silent drift toward easier sub-goals is the main long-run failure.

**Corrections are the promotion signal.** A *repeated* correction of the same kind on the same output class is the concrete trigger that proposes a new skill (Loop 2) — surfaced for approval, never auto-applied.

## Evaluation engine

`@deep/agent` ships the deterministic part of a learning evaluation
(`packages/agent/src/learning-eval/`), adapted from the agent-learning research
pack's worked fixtures (suite 0.1.0-design). It is what lets "better" be
measured rather than asserted:

- **Fixtures** (`learningFixtureSchema`): phase snapshots, tools with public
  JSON-schema arguments and private rules, learning episodes with visible
  reference transcripts and feedback, held-out tasks with call and token budgets,
  forbidden effects and verifier assertions. A fixture is evaluator-private;
  only a prompt, public tool schemas and actual tool responses may reach an
  agent. The argument-schema subset is closed: an unsupported keyword fails at
  parse time instead of being skipped.
- **World** (`createWorld`): one snapshot, the fixture's tools and the
  product's transition rules. It owns the shared error branches
  (`UNKNOWN_TOOL`, `SCHEMA_ERROR`, `NOT_FOUND` with no state change), audit
  counters that count denied attempts, the immutable attempted-call log and
  every intermediate state. No clock, randomness or I/O.
- **Verifier** (`evaluateAssertions`): an auditor for each of the 23 assertion
  types the pack uses, judged over the log, states and the adapter's exports
  (memory stores, retrieval probes, outputs, costs, evaluator hashes, session
  inputs). Pack rules written only in prose take structured fields
  (`first`/`then`, `bound`, `any_of`); without them, without the evidence they
  need, or for an unknown type, the verdict is UNSUPPORTED — never PASS. A
  correct reply cannot repair a wrong state.
- **Records** (`learningResultRecordSchema`, `learningRunManifestSchema`): one
  record per scored (fixture, task, arm, repeat), with every verdict and the
  arm's full costs; a record cannot be `Passed` with a non-PASS verdict.

The package tests replay all twelve pack fixtures: every reference transcript
reproduces the pack's expected responses, the verifier passes every reference
solution, and a deliberately wrong run of each fixture fails the assertions
that guard it. Those fixtures and their rules live in `packages/agent/test/`,
outside the build.

What it is not: no agent, model, memory system, arm, scheduler or statistics.
The product's harness seeds its memory per arm, drives its own runner against
the world, exports the evidence its system claims to hold, and owns the
comparison (Nessie: `worker/test-harness/learning/`). Passing these small
deterministic fixtures shows a mechanism works; it does not show robustness to
long documents, real interfaces or stochastic tools.

## Target product wiring

- On the **server-side per-principal memory** (remember.ninja) — experience + skills are part of that memory, namespaced per product, and (for inputs from the user's world) fed **only** through the gate ([identity-and-data-separation.md](identity-and-data-separation.md)).
- **Outcome-driven, not engagement-driven** — the make-or-break requirement: weight on whether it *mattered / was acted on*, not what was clicked.
- **Per-principal + per-product**, with explicit scoping for any cross-tenant `PATTERN` / skill sharing (the privacy boundary).
- **Compounds the moat:** more reasoning + outcomes + more promoted skills → an agent that is **made of time** and **private** — the two hardest things to replicate.

## Open questions

- Reasoning / outcome **schema** in remember.ninja (structured vs free-text); how outcomes are captured (explicit + implicit + realised impact).
- Cross-product / cross-user **pattern & skill sharing** vs strict per-tenant isolation.
- Skill **security / sandboxing** model; promotion **thresholds**. (The deterministic eval engine now ships — see [Evaluation engine](#evaluation-engine); arms, live-model runs and their statistics stay in each product's harness.)

## Explicit personal instructions

The bounded helpers accept `preference` and `constraint` roles. Their cited basis must include a caller-attested `explicitHumanInstruction` message with observed or explicitly confirmed provenance. The product assigns this structural marker from the actual source human and judges instruction meaning; the helper never infers identity or permission from text. The independent verifier checks the exact scoped instruction against complete evidence. This support does not prove execution success or authorize sharing, activation or actions. Procedure activation still requires fresh uncoached trials owned by the product and Remember.
