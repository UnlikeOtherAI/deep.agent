# deep.agent — Tools & Orchestration

The agent is **one orchestrator + a toolbox**. Products supply domain tools;
Deep Agent includes [basic public web gathering](web-gathering.md) by default.
Set `web: false` to disable it. Search requires a host-supplied provider.

## Tools / sub-agents

A tool is a typed capability the orchestrator can invoke — `search` / `track` / `get` / `act`. A product registers its tools (DeepSignal's funding / commodity / regulation monitors; Doggen's build tools), each declaring a typed input/output contract. The orchestrator reasons over the available tools, picks and sequences them, and never hand-writes side effects it wasn't given a tool for.

- **Reusable domain monitors** (sub-agents) track structured data into the shared store; the orchestrator calls them as tools rather than re-gathering.
- **Registry-driven:** tool / capability definitions are **data** (a row, not a code change) — new coverage doesn't need a release.

## MCP surface

Tools and the agent's own capabilities are exposed via **MCP** (scoped + authed), so the user's *own* agents can reuse the colleague and its tools. A tool can be in-process or an out-of-proc MCP server behind the same interface.

## Governance — propose → approve → act

For an action that **commits the principal** (spends, sends, trades, files), the agent doesn't just act:

1. **Propose** — emit a proposal with a **summary + full drill-down**: the reasoning, options weighed, sources, and exactly how it reached the conclusion.
2. **Route** — to an approver, by **role / policy** or because the worker named them.
3. **Approve** — the approver verifies the whole chain or just says *"go for it"*; the **green-light authorises** the action.
4. **Audit** — every approval and action is logged.

Low-stakes actions skip approval; the product's **policy** decides what needs whom. This primitive is reusable: DeepSignal uses it for funding submissions and trades; any product uses it for anything that leaves the building.

## Reliability & safety

Governance is only as strong as the runtime behind it. The orchestrator + gate enforce:

- **Classify every tool by effect** — `read` / `draft` / `write` / `commit`, each tagged with reversibility + cost. The orchestrator uses it to decide what needs approval; the approval drill-down shows the **blast radius** of what is being authorised.
- **A structured judge, four outcomes.** Before a human is involved, the governance step runs a judge that can **allow / revise / block / escalate** — not a binary. *Revise* keeps the loop moving without risk; *escalate* routes to a human or higher-trust path. (For material decisions the judge can be a `fuse()` panel — [fusion.md](fusion.md).) Keep approvals **rare and meaningful** — over-prompting trains the approver to rubber-stamp.
- **Scoped run credentials.** A run is issued a token **narrower than the principal's** — only the data sources and the specific job it declared. A run never inherits the full reach of the human who started it.
- **Tool metadata is untrusted input.** A tool's name / description / schema can carry a prompt-injection payload; inspect and sanitise tool metadata before it reaches the orchestrator. (The gate guards data egress; this guards the tool surface.)
- **A real kill switch spans layers.** Stopping a run must work at the **runtime** (halt the loop), **identity** (revoke the run token) and **tool** (refuse queued calls) layers — "tell the model to stop" is not a kill switch. Per-run revocation freezes queued actions and is audited.
