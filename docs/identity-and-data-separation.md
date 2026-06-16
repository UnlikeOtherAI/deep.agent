# deep.agent — Identity & Data Separation

The piece that makes **one agent safe across many products**: one SSO, one principal model, one data wall. Because every UnlikeOtherAI product shares them, a product gets correct multi-tenant isolation for free.

## SSO — Unlike Other Authenticator

All products authenticate against the shared SSO, **Unlike Other Authenticator**, at **`https://authentication.unlikeotherai.com`**. It issues identity and the **principal** hierarchy used everywhere:

- **organization** — an enterprise umbrella (bespoke; optional);
- **team** — the **signup / billing unit and the tenant boundary** (isolation lives here);
- **user** — a person; may belong to **many teams**, with a **role per team**.

Because the SSO is shared, deep.agent hands every product the **same** principals, the **same** memory namespacing, and the **same** data separation — no per-product identity or tenancy work.

## The two AIs (the gate)

- **On-device = the gate.** A local redaction / trust-gate + **audit** decides what may leave a user's private world (email / Slack / docs / calendar), redacts before transmit, and logs every passage. It is **not** the memory.
- **Agent + memory = the reusable core.** Memory is local JSON for current builds and remains fed **only** through the gate; the hosted remember.ninja backend is the later swappable store.

## The classification wall (identical across products)

Every stored fact carries a **classification**, assigned at ingestion from its origin:

| Level | Origin | Who may read it |
|-------|--------|-----------------|
| **PUBLIC** | a public source | any agent, any tenant (the shared world layer) |
| **LICENSED** | a paid feed | internal only; redistribution-limited |
| **TENANT** | a team's own data | only that team's principals |
| **RESTRICTED** | connector / email-derived | only the **user** it came from; gated, MNPI-quarantined, never shared / cross-tenant / cross-product |

Two invariants make it un-bypassable:

- **One-way membrane** — data flows only toward *more* restriction; never auto-loosened. To share something gated it must be **independently re-derived from a public source** (a new row), never "declassified".
- **Taint propagation** — any derived artifact (embedding, summary, skill) inherits the **most restrictive** classification of its inputs.

Enforcement: every row carries `classification / origin / principal / provenance`; reads are scoped by `(allowed classifications ∩ principal)`; per-agent **capability scopes** mean a public sub-agent can only write PUBLIC and the **gate is the only writer of RESTRICTED**. (DeepFinance's MNPI / insider-trading posture is a product application of this wall.)
