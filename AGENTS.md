# deep.agent — Agent Guide

The reusable agentic core for UnlikeOtherAI products: bounded agent helpers,
shared-SSO **data separation**, and **tool** orchestration. Products adopt only
the seams they need; remember.ninja provides the canonical optional learning client,
not a required dependency for every consumer.

## Source of Truth

- Brief: [docs/brief.md](docs/brief.md) — what / why / how, and the reusable-vs-product boundary.
- Architecture: [docs/architecture.md](docs/architecture.md) — runtime, packages, the integration contract, stack.
- Self-improving: [docs/self-improving.md](docs/self-improving.md) — the experience + skills loops.
- Memory: [docs/memory.md](docs/memory.md) — remember.ninja, per-principal namespacing.
- Identity & data separation: [docs/identity-and-data-separation.md](docs/identity-and-data-separation.md) — SSO principals + the gate + the classification wall.
- Tools & orchestration: [docs/tools.md](docs/tools.md) — sub-agents as tools + governance (propose → approve → act).
- Default public web gathering, structural `web: false` disable, optional search and run-owned evidence: [docs/web-gathering.md](docs/web-gathering.md).
- Usage: [docs/usage.md](docs/usage.md) — import & integrate. **Actual consumers today:** DeepTest (vendored), DeepSignal (filesystem link), and Nessie's standalone context and learning seams. Nessie retains its own agent runner and product authority; see the adoption table in [README.md](README.md).
- Implementation blueprint: [docs/implementation.md](docs/implementation.md) — what we **port from Nessie** + **patterns from Hermes** (third-party, MIT).
- Model fusion: [docs/fusion.md](docs/fusion.md) — panel-of-models + judge for high-stakes single-shot quality (the OpenRouter Fusion concept), and when *not* to use it.
- Context & caching plan: [docs/context-caching.md](docs/context-caching.md) — three-budget window arithmetic, the cache-stable prompt layout and marker placement, the generic decision helper, the sticky tool-set rules and the prune-then-note compaction engine; what changes for existing consumers.
- Admitted assignments and managed working views: [docs/context-manifest.md](docs/context-manifest.md) — immutable protected bytes, source lineage, atomic edits and product-owned durability/access.

**External services:** SSO — **Unlike Other Authenticator** (`authentication.unlikeotherai.com`). The planned memory backend is the **remember.ninja API** (`UnlikeOtherAI/remember.ninja`, hosted; **not** the CLI); do not introduce it merely to adopt a standalone helper.

## Code Rules

- **pnpm** monorepo, **TypeScript** (strict ESLint flat, `--max-warnings=0`), Node **>=22**, ESM. MCP via `@modelcontextprotocol/sdk`.
- **Code ≤ 500 lines/file, docs ≤ 1000.** Split along cohesive seams.
- **Reusable-first.** Nothing product-specific belongs here. The product's **domain** (its tools, data, objectives, surfaces) lives in the consuming product, supplied through the integration contract.
- No premature abstraction, minimum complexity, no fallbacks unless required by functionality; diagnose root causes.
- **Packaging.** Git consumers resolve manifests before pack hooks. Shipping manifests must pin internal dependencies to immutable, already pushed Git package revisions; never `workspace:*` or a dynamically discovered current SHA. Root-only local overrides link workspace packages for development. `prepare` builds dist. Verify a clean external consumer install against the pushed exact revision; see [docs/usage.md](docs/usage.md#install).

## Verification

- `pnpm lint` + `pnpm build` + tests (node:test) must pass before commit.

## Commits

- Small, focused commits; push promptly. End commit messages with the family Co-Authored-By trailer.
