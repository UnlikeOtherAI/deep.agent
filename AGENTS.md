# deep.agent — Agent Guide

The reusable agentic core for UnlikeOtherAI products: bounded agent helpers,
shared-SSO **data separation**, and **tool** orchestration. Products adopt only
the seams they need; remember.ninja remains a planned server-side memory backend,
not a required dependency for every consumer.

## Source of Truth

- Brief: [docs/brief.md](docs/brief.md) — what / why / how, and the reusable-vs-product boundary.
- Architecture: [docs/architecture.md](docs/architecture.md) — runtime, packages, the integration contract, stack.
- Self-improving: [docs/self-improving.md](docs/self-improving.md) — the experience + skills loops.
- Memory: [docs/memory.md](docs/memory.md) — remember.ninja, per-principal namespacing.
- Identity & data separation: [docs/identity-and-data-separation.md](docs/identity-and-data-separation.md) — SSO principals + the gate + the classification wall.
- Tools & orchestration: [docs/tools.md](docs/tools.md) — sub-agents as tools + governance (propose → approve → act).
- Usage: [docs/usage.md](docs/usage.md) — import & integrate. **Actual consumers today:** DeepTest (vendored), DeepSignal (filesystem link), and Nessie's narrow context-compaction seam. Nessie has not adopted the agent runner, remember.ninja memory, or the new learning helpers; see the adoption table in [README.md](README.md).
- Implementation blueprint: [docs/implementation.md](docs/implementation.md) — what we **port from Nessie** + **patterns from Hermes** (third-party, MIT).
- Model fusion: [docs/fusion.md](docs/fusion.md) — panel-of-models + judge for high-stakes single-shot quality (the OpenRouter Fusion concept), and when *not* to use it.
- Context & caching plan: [docs/context-caching.md](docs/context-caching.md) — three-budget window arithmetic, the cache-stable prompt layout and marker placement, the generic decision helper, the sticky tool-set rules and the prune-then-note compaction engine; what changes for existing consumers.

**External services:** SSO — **Unlike Other Authenticator** (`authentication.unlikeotherai.com`). The planned memory backend is the **remember.ninja API** (`UnlikeOtherAI/remember.ninja`, hosted; **not** the CLI); do not introduce it merely to adopt a standalone helper.

## Code Rules

- **pnpm** monorepo, **TypeScript** (strict ESLint flat, `--max-warnings=0`), Node **>=22**, ESM. MCP via `@modelcontextprotocol/sdk`.
- **Code ≤ 500 lines/file, docs ≤ 1000.** Split along cohesive seams.
- **Reusable-first.** Nothing product-specific belongs here. The product's **domain** (its tools, data, objectives, surfaces) lives in the consuming product, supplied through the integration contract.
- No premature abstraction, minimum complexity, no fallbacks unless required by functionality; diagnose root causes.
- **Packaging.** Consumers install these packages as pinned git dependencies (`…#<sha>&path:packages/<name>`), so every shipping package keeps two hooks: `prepare` builds it (`dist/` is not committed) and `prepack` runs [scripts/pin-workspace-deps.mjs](scripts/pin-workspace-deps.mjs), which pins internal `workspace:*` deps to the commit being packed — they resolve to nothing outside this workspace. Manifests keep `workspace:*`; only the packed artifact differs. → [docs/usage.md](docs/usage.md#install)

## Verification

- `pnpm lint` + `pnpm build` + tests (node:test) must pass before commit.

## Commits

- Small, focused commits; push promptly. End commit messages with the family Co-Authored-By trailer.
