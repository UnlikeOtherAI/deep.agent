# deep.agent — Tools & Orchestration

The agent is **one orchestrator + a toolbox** — not a swarm of autonomous agents. Tools are **product-supplied**; deep.agent sequences and calls them.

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
