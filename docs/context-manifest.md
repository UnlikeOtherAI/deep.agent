# Admitted assignments and managed working context

`context-manifest.ts` is a standalone product-neutral contract. It does not replace
the transcript, store evidence, grant access or start a goal. Products admit redacted
bytes from immutable source revisions, construct blocks with stable ids and scope,
and persist the manifest through their existing checkpoint store.

Each block has a content hash, source/version/hash references, trust, retention and
scope. Platform instructions, capability directory, assignment, amendments, live
authority and the current request are protected. Source and derived blocks cannot
contain system messages. Protection prevents mutation and omission; it never
authorizes source access. Products must recheck every source before each inference,
including resumed inference. `assembleContextManifest` refuses revoked sources and
oversize input rather than silently trimming a protected assignment.

`managed-context.ts` accepts an atomic proposed working view with a revision guard.
The model can select/reorder whole groups, write notes or retain exact source spans.
It cannot supply roles, hashes, provenance or grants. Notes conservatively inherit
the product-supplied invocation lineage; exact spans receive the mechanically
verified admitted source. Notes render as fenced user-tier working data. Fencing is
structural containment, not a claim of model immunity to prompt injection.

Call batches and their complete results are indivisible blocks. Consumers with
image/native-block protocols must additionally validate their complete interaction
groups at admission; this portable message grammar does not advertise native image
or deferred-tool support. Required unresolved groups cannot be removed. Editable
groups require a committed evidence reference and a product-verified archive receipt
before eviction. Reference retrieval remains under the product's source gate.

The helper returns a proposal, not a durability receipt. Products validate provider
capacity and current permissions, transactionally commit the new revision and its
source lineage, then acknowledge it. Bulk evidence belongs outside crash-state
payloads. A failed write must leave the prior revision current and be reported.

Existing consumers keep their default behaviour until they explicitly adopt this
seam. Standard and Agent-managed strategies share protection, capacity, protocol and
access invariants. Context strategy neither enables autonomous goal continuation nor
background learning. Cache and cost claims require final-provider-payload evidence.

## Policy evolution gate

`ContextPolicySchema` limits policy changes to bounded context instructions and
view sizes. It accepts no executable payload, tools, permissions or role fields.
`evaluateContextPolicyGate` requires disjoint frozen train/dev/heldout cases,
three or more fresh paired trials per case with identical route/effort/root
configuration and independently observed outcome, assignment, authority,
protocol and evidence receipts. Every trial must carry actual wire usage.
Priced mode requires measured monetary improvement after the full
proposal/search/evaluation bill. More inexpensive cache-read tokens may pass a
priced gate when the full bill improves within the independently admitted
experiment bounds. Token
savings alone never pass a priced gate. Unpriced mode requires measured token
improvement and cannot accept priced trial rows or claim monetary savings.
`totalInputTokens` counts uncached, cache-read and cache-write input once; the
product adapter must normalize provider accounting before constructing a trial.
Promotion binds both policy contents, distinct dev and heldout
splits, frozen fixture set, configuration and exact trial receipts. Gate handles
are process-local and immutable: after restart, recompute them from retained raw
receipts before proposing activation. Final heldout accounting includes the whole
learning bill, including dev/search costs; dev and heldout costs need not match.
`proposeContextPolicyPromotion` returns an inactive candidate: the product owns
finite evaluation admission, persistence, explicit activation CAS and rollback;
a typed result is not proof that any live evaluation ran. Existing runs retain
their admitted revision. Products must keep heldout data out of proposal inputs.
